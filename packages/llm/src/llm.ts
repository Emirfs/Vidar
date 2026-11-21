import {
  type ApiKeyCredential,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type AuthContext,
  type CredentialStore,
  calculateCost,
  createAssistantMessageEventStream,
  createModels,
  type MutableModels,
  type Provider,
} from "@earendil-works/pi-ai";
import { accountCredentialStore } from "./credentials.ts";
import { type AccountFailure, classifyFailure } from "./failures.ts";
import {
  BUILTIN_PROVIDERS,
  LOCAL_PROVIDER,
  LOCAL_PROVIDER_INFO,
  listLocalModelIds,
  localProvider,
  normalizeBaseUrl,
  type ProviderFactory,
  providerInfo,
} from "./providers.ts";
import type {
  Account,
  AccountMetaStore,
  CallRequest,
  Llm,
  ModelCall,
  ModelInfo,
  ProviderInfo,
  SecretStore,
} from "./types.ts";

export interface LlmDeps {
  meta: AccountMetaStore;
  secrets: SecretStore;
  /** pi-ai providers offered besides `local`; defaults to the built-in set. Tests pass faux providers here. */
  providers?: readonly ProviderFactory[];
}

/**
 * Accounts are explicit: a removed or broken credential must never fall back to an API key that happens to be
 * in the service's environment, which would bill a different account than the one shown.
 */
const NO_AMBIENT_AUTH: AuthContext = { env: async () => undefined, fileExists: async () => false };

/**
 * When another account can take over, a long server-requested wait fails fast instead (pi-ai reports it as
 * "Server requested Ns retry delay"), so the call switches rather than stalling.
 */
const SWITCH_MAX_RETRY_DELAY_MS = 10_000;

interface CatalogEntry {
  create: ProviderFactory;
  provider: Provider;
}

interface Attempt {
  /** Content reached the caller, so this attempt is final whatever happens next. */
  committed: boolean;
  message: AssistantMessage;
  /**
   * Events not yet given to the caller: everything while a switch is still possible, and always the terminal
   * event, so account state is recorded before `result()` resolves.
   */
  held: AssistantMessageEvent[];
}

function isLimited(account: Account, now: number): boolean {
  return account.limitedUntil !== undefined && Date.parse(account.limitedUntil) > now;
}

function freesIn(until: string, now: number): string {
  const minutes = Math.max(1, Math.ceil((Date.parse(until) - now) / 60_000));
  return `free in ~${minutes} min (${until})`;
}

function errorMessage(provider: string, model: string, text: string, api = "unknown"): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api,
    provider,
    model,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage: text,
    timestamp: Date.now(),
  };
}

/** A call refused before any account was tried, e.g. by a budget: it ends at once with `text` as its error. */
export function refusedCall(model: string, text: string): ModelCall {
  const slash = model.indexOf("/");
  const message = errorMessage(slash > 0 ? model.slice(0, slash) : "unknown", model.slice(slash + 1), text);
  return {
    events: (async function* (): AsyncGenerator<AssistantMessageEvent> {
      yield { type: "error", reason: "error", error: message };
    })(),
    result: async () => message,
    account: () => undefined,
  };
}

export function createLlm(deps: LlmDeps): Llm {
  const { meta, secrets } = deps;
  const catalog = new Map<string, CatalogEntry>();
  for (const create of deps.providers ?? BUILTIN_PROVIDERS) {
    const provider = create();
    catalog.set(provider.id, { create, provider });
  }
  // One credential store per account, shared by every collection of that account so its writes stay serialized.
  const stores = new Map<string, CredentialStore>();
  const collections = new Map<string, MutableModels>();
  const spreadNext = new Map<string, number>();

  const accounts = () =>
    [...meta.list()].sort((a, b) => a.provider.localeCompare(b.provider) || a.order - b.order);
  const providerAccounts = (provider: string) => accounts().filter((a) => a.provider === provider);
  const find = (id: string) => meta.list().find((a) => a.id === id);
  const providerName = (id: string) =>
    id === LOCAL_PROVIDER ? LOCAL_PROVIDER_INFO.name : (catalog.get(id)?.provider.name ?? id);

  function requireCatalog(provider: string): CatalogEntry {
    const entry = catalog.get(provider);
    if (!entry) {
      throw new Error(
        `Unknown provider "${provider}". Known: ${[...catalog.keys(), LOCAL_PROVIDER].join(", ")}`,
      );
    }
    return entry;
  }

  function nextOrder(provider: string): number {
    return providerAccounts(provider).reduce((max, a) => Math.max(max, a.order + 1), 0);
  }

  function newCollection(account: Account): MutableModels {
    let credentials = stores.get(account.id);
    if (!credentials) {
      credentials = accountCredentialStore(account.id, account.provider, secrets);
      stores.set(account.id, credentials);
    }
    const models = createModels({ credentials, authContext: NO_AMBIENT_AUTH });
    if (account.provider !== LOCAL_PROVIDER) models.setProvider(requireCatalog(account.provider).create());
    return models;
  }

  function collectionFor(account: Account): MutableModels {
    let models = collections.get(account.id);
    if (!models) {
      models = newCollection(account);
      collections.set(account.id, models);
    }
    return models;
  }

  function forget(accountId: string): void {
    collections.delete(accountId);
    stores.delete(accountId);
  }

  /** Lists a local server's models and registers them in its account's collection so `call()` can reach them. */
  async function localModelIds(account: Account): Promise<string[]> {
    const ids = account.baseUrl ? await listLocalModelIds(account.baseUrl) : [];
    if (account.baseUrl)
      collectionFor(account).setProvider(localProvider(account.label, account.baseUrl, ids));
    return ids;
  }

  function rotationOrder(provider: string, now: number): Account[] {
    const usable = providerAccounts(provider).filter((a) => !a.needsLogin && !isLimited(a, now));
    if (meta.rotation(provider) !== "spread" || usable.length < 2) return usable;
    const turn = spreadNext.get(provider) ?? 0;
    spreadNext.set(provider, turn + 1);
    const start = turn % usable.length;
    return [...usable.slice(start), ...usable.slice(0, start)];
  }

  function recordFailure(account: Account, failure: AccountFailure, now: number): Account {
    const current = find(account.id);
    if (!current) return account;
    const updated: Account =
      failure.kind === "auth"
        ? { ...current, needsLogin: true }
        : { ...current, limitedUntil: new Date(now + failure.retryAfterMs).toISOString() };
    meta.upsert(updated);
    return updated;
  }

  function describeFailure(account: Account, failure: AccountFailure, now: number): string {
    if (failure.kind === "auth") return `"${account.label}": ${failure.reason}; sign in again`;
    return `"${account.label}" ${failure.reason}, ${account.limitedUntil ? freesIn(account.limitedUntil, now) : "retry later"}`;
  }

  /** Why nothing is left to try: each account's state and when the earliest one frees up. */
  function exhaustedText(provider: string, tried: readonly string[], now: number): string {
    const all = providerAccounts(provider);
    const name = providerName(provider);
    if (all.length === 0) return `No ${name} account is set up. Add one before using ${provider} models.`;
    const states = all.map((a) => {
      if (a.needsLogin) return `"${a.label}" needs a new login`;
      if (a.limitedUntil && isLimited(a, now))
        return `"${a.label}" is limited, ${freesIn(a.limitedUntil, now)}`;
      return `"${a.label}" is available`;
    });
    const earliest = all
      .filter((a) => !a.needsLogin && a.limitedUntil && isLimited(a, now))
      .sort((a, b) => Date.parse(a.limitedUntil ?? "") - Date.parse(b.limitedUntil ?? ""))[0];
    const head =
      tried.length > 0
        ? `No ${name} account could take this request. Tried: ${tried.join("; ")}.`
        : `No ${name} account is usable right now.`;
    const tail = earliest?.limitedUntil
      ? ` The earliest frees up: "${earliest.label}", ${freesIn(earliest.limitedUntil, now)}.`
      : "";
    return `${head} Accounts: ${states.join("; ")}.${tail}`;
  }

  async function attempt(
    account: Account,
    modelId: string,
    request: CallRequest,
    out: AssistantMessageEventStream,
    canSwitch: boolean,
  ): Promise<Attempt> {
    const models = collectionFor(account);
    const model = models.getModel(account.provider, modelId);
    if (!model) {
      const message = errorMessage(
        account.provider,
        modelId,
        `${providerName(account.provider)} has no model "${modelId}"`,
      );
      return { committed: false, message, held: [{ type: "error", reason: "error", error: message }] };
    }
    const stream = models.streamSimple(model, request.context, {
      signal: request.signal,
      sessionId: request.sessionId,
      ...(canSwitch ? { maxRetryDelayMs: SWITCH_MAX_RETRY_DELAY_MS } : {}),
    });
    const held: AssistantMessageEvent[] = [];
    let committed = false;
    for await (const event of stream) {
      if (event.type === "done" || event.type === "error") {
        held.push(event);
      } else if (committed) {
        out.push(event);
      } else if (event.type === "start") {
        held.push(event);
      } else {
        committed = true;
        for (const earlier of held) out.push(earlier);
        held.length = 0;
        out.push(event);
      }
    }
    return { committed, message: await stream.result(), held };
  }

  async function drive(
    request: CallRequest,
    out: AssistantMessageEventStream,
    setUsed: (a: Account) => void,
  ) {
    const fail = (provider: string, model: string, text: string, api?: string) => {
      out.push({ type: "error", reason: "error", error: errorMessage(provider, model, text, api) });
    };
    const slash = request.model.indexOf("/");
    if (slash <= 0 || slash === request.model.length - 1) {
      return fail(
        "unknown",
        request.model,
        `"${request.model}" is not a model reference; use provider/model`,
      );
    }
    const provider = request.model.slice(0, slash);
    const modelId = request.model.slice(slash + 1);
    if (provider !== LOCAL_PROVIDER) {
      const entry = catalog.get(provider);
      if (!entry) return fail(provider, modelId, `Unknown provider "${provider}"`);
      if (!entry.provider.getModels().some((m) => m.id === modelId)) {
        return fail(provider, modelId, `${entry.provider.name} has no model "${modelId}"`);
      }
    }

    const explicit = request.accountId !== undefined;
    let candidates: Account[];
    if (request.accountId !== undefined) {
      const account = find(request.accountId);
      if (!account || account.provider !== provider) {
        return fail(
          provider,
          modelId,
          `Account ${request.accountId} is not a ${providerName(provider)} account`,
        );
      }
      if (account.needsLogin) {
        return fail(provider, modelId, `"${account.label}" needs a new login before it can be used`);
      }
      candidates = [account];
    } else {
      candidates = rotationOrder(provider, Date.now()).filter((a) => !request.skipAccounts?.has(a.id));
    }
    if (provider === LOCAL_PROVIDER) {
      const served = await Promise.all(
        candidates.map(async (a) => (await localModelIds(a)).includes(modelId)),
      );
      const reachable = candidates.filter((_, i) => served[i]);
      if (reachable.length === 0 && candidates.length > 0) {
        return fail(
          provider,
          modelId,
          `No running local server serves "${modelId}". Start the server or pick another model.`,
        );
      }
      candidates = reachable;
    }
    if (candidates.length === 0) return fail(provider, modelId, exhaustedText(provider, [], Date.now()));

    const tried: string[] = [];
    for (const [i, candidate] of candidates.entries()) {
      const account = find(candidate.id) ?? candidate;
      const next = explicit ? undefined : candidates[i + 1];
      // Set before streaming: forwarding the final event resolves `result()`, and `account()` must be known by then.
      setUsed(account);
      const result = await attempt(account, modelId, request, out, next !== undefined);
      const now = Date.now();
      const failure = classifyFailure(result.message, now);
      const updated = failure ? recordFailure(account, failure, now) : account;
      if (!failure && result.message.stopReason !== "error" && account.limitedUntil) {
        meta.upsert({ ...account, limitedUntil: undefined });
      }
      if (result.committed || !failure || request.signal.aborted || explicit) {
        for (const event of result.held) out.push(event);
        out.end(result.message);
        return;
      }
      const reason = describeFailure(updated, failure, now);
      tried.push(reason);
      if (next) {
        request.onSwitch?.(updated, next, reason);
        continue;
      }
      const text = `${exhaustedText(provider, tried, now)}\nLast error: ${result.message.errorMessage ?? "unknown"}`;
      return fail(provider, modelId, text, result.message.api);
    }
  }

  return {
    providers(): ProviderInfo[] {
      return [...[...catalog.values()].map((e) => providerInfo(e.provider)), LOCAL_PROVIDER_INFO];
    },

    accounts,

    async models(): Promise<ModelInfo[]> {
      const usable = accounts().filter((a) => !a.needsLogin);
      const providers = new Set(usable.map((a) => a.provider));
      const seen = new Set<string>();
      const out: ModelInfo[] = [];
      const add = (info: ModelInfo) => {
        if (seen.has(info.ref)) return;
        seen.add(info.ref);
        out.push(info);
      };
      for (const [id, { provider }] of catalog) {
        if (!providers.has(id)) continue;
        for (const m of provider.getModels()) {
          add({
            ref: `${id}/${m.id}`,
            provider: id,
            id: m.id,
            name: m.name,
            contextWindow: m.contextWindow,
            reasoning: m.reasoning,
          });
        }
      }
      const locals = usable.filter((a) => a.provider === LOCAL_PROVIDER);
      for (const ids of await Promise.all(locals.map(localModelIds))) {
        for (const id of ids) add({ ref: `${LOCAL_PROVIDER}/${id}`, provider: LOCAL_PROVIDER, id, name: id });
      }
      return out;
    },

    async addApiKey({ provider, label, key }) {
      const entry = requireCatalog(provider);
      const apiKey = entry.provider.auth.apiKey;
      if (!apiKey?.login) throw new Error(`${entry.provider.name} does not take API keys; sign in instead.`);
      const trimmed = key.trim();
      if (trimmed.length === 0) throw new Error(`The ${apiKey.name} is empty; paste the key.`);
      if (/\s/.test(trimmed))
        throw new Error(`The ${apiKey.name} contains spaces or line breaks; paste only the key.`);
      const account: Account = {
        id: crypto.randomUUID(),
        provider,
        label: label.trim() || entry.provider.name,
        kind: "api_key",
        order: nextOrder(provider),
        createdAt: new Date().toISOString(),
      };
      const credential: ApiKeyCredential = { type: "api_key", key: trimmed };
      await secrets.set(account.id, JSON.stringify(credential));
      try {
        // pi-ai's check is local (it confirms the stored key resolves); a wrong key surfaces on the first call.
        const check = await newCollection(account).checkAuth(provider);
        if (!check)
          throw new Error(`${entry.provider.name} did not accept the stored ${apiKey.name}; add it again.`);
        meta.upsert(account);
      } catch (error) {
        await secrets.delete(account.id);
        forget(account.id);
        throw error;
      }
      return account;
    },

    async addLocal({ label, baseUrl }) {
      const account: Account = {
        id: crypto.randomUUID(),
        provider: LOCAL_PROVIDER,
        label: label.trim() || LOCAL_PROVIDER_INFO.name,
        kind: "local",
        order: nextOrder(LOCAL_PROVIDER),
        baseUrl: normalizeBaseUrl(baseUrl),
        createdAt: new Date().toISOString(),
      };
      meta.upsert(account);
      return account;
    },

    async login({ provider, label, accountId }, interaction) {
      const existing = accountId === undefined ? undefined : find(accountId);
      if (accountId !== undefined && !existing)
        throw new Error(`No account ${accountId}; it may have been removed.`);
      if (existing && existing.provider !== provider) {
        throw new Error(
          `"${existing.label}" is a ${providerName(existing.provider)} account, not ${providerName(provider)}.`,
        );
      }
      const entry = requireCatalog(provider);
      const oauth = entry.provider.auth.oauth;
      if (!oauth) throw new Error(`${entry.provider.name} has no sign-in; add an API key instead.`);
      // OpenRouter's OAuth mints a billed API key; only subscription logins have estimated cost.
      const kind = oauth.isSubscription ? "oauth" : "api_key";
      const account: Account = existing ?? {
        id: crypto.randomUUID(),
        provider,
        label: label.trim() || entry.provider.name,
        kind,
        order: nextOrder(provider),
        createdAt: new Date().toISOString(),
      };
      try {
        await newCollection(account).login(provider, "oauth", interaction);
      } catch (error) {
        if (!existing) {
          await secrets.delete(account.id);
          forget(account.id);
        }
        throw error;
      }
      collections.delete(account.id);
      const saved: Account = existing
        ? { ...(find(existing.id) ?? existing), kind, needsLogin: undefined }
        : account;
      meta.upsert(saved);
      return saved;
    },

    async remove(accountId) {
      await secrets.delete(accountId);
      forget(accountId);
      meta.remove(accountId);
    },

    reorder(accountId, position) {
      const account = find(accountId);
      if (!account) throw new Error(`No account ${accountId}; it may have been removed.`);
      const siblings = providerAccounts(account.provider).filter((a) => a.id !== accountId);
      siblings.splice(Math.max(0, Math.min(Math.trunc(position), siblings.length)), 0, account);
      for (const [order, a] of siblings.entries()) {
        if (a.order !== order) meta.upsert({ ...a, order });
      }
    },

    setRotation: (provider, mode) => meta.setRotation(provider, mode),
    rotation: (provider) => meta.rotation(provider),

    call(request): ModelCall {
      const out = createAssistantMessageEventStream();
      let used: Account | undefined;
      drive(request, out, (account) => {
        used = account;
      }).catch((error: unknown) => {
        const text = `The model call failed inside cockpit: ${error instanceof Error ? error.message : String(error)}`;
        out.push({ type: "error", reason: "error", error: errorMessage("unknown", request.model, text) });
      });
      return { events: out, result: () => out.result(), account: () => used };
    },

    price(provider, modelId, tokens) {
      const model = catalog
        .get(provider)
        ?.provider.getModels()
        .find((m) => m.id === modelId);
      if (!model) return undefined;
      const usage = {
        ...tokens,
        totalTokens: tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      };
      return calculateCost(model, usage).total;
    },
  };
}
