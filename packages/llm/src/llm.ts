import { costOf, type ModelSpec } from "./catalog.ts";
import { type Credential, CredentialVault } from "./credentials.ts";
import type { DecisionsResult } from "./decide.ts";
import { discoveredSpecs, openRouterIndex } from "./discover.ts";
import { type AccountFailure, classifyFailure } from "./failures.ts";
import { type AssistantMessage, type AssistantMessageEvent, emptyUsage } from "./messages.ts";
import {
  builtinProviders,
  LOCAL_PROVIDER,
  LOCAL_PROVIDER_INFO,
  listLocalModelIds,
  localProvider,
  normalizeBaseUrl,
  type Provider,
  providerInfo,
} from "./providers.ts";
import { keepModelWindows, planQuota } from "./quota.ts";
import { EventChannel, finalMessage } from "./stream.ts";
import { takesEffortChanges, thinkingLevels } from "./thinking.ts";
import type {
  Account,
  AccountMetaStore,
  CallRequest,
  Llm,
  ModelCall,
  ModelInfo,
  ModelRefresh,
  ProviderInfo,
  SecretStore,
} from "./types.ts";
import { readPlanUsage, USAGE_URL } from "./usage.ts";
import { BURST_WAIT_MS } from "./wire/http.ts";

export interface LlmDeps {
  meta: AccountMetaStore;
  secrets: SecretStore;
  /** Providers offered besides `local`; defaults to the built-in set. Tests pass scripted providers here. */
  providers?: readonly Provider[];
  /** Reads plan usage endpoints (`usage.ts`) and model lists (`discover.ts`); tests pass recorded answers. */
  fetch?: typeof fetch;
  /**
   * Keeps the models `refreshModels` found, so they stay callable after a restart before the next refresh.
   * Without it they live until the process ends.
   */
  modelCache?: { read(): unknown; write(value: Record<string, readonly ModelSpec[]>): void };
}

/** A stored discovery as `refreshModels` wrote it; anything else reads as nothing found. */
function readModelCache(value: unknown): Map<string, readonly ModelSpec[]> {
  const found = new Map<string, readonly ModelSpec[]>();
  if (typeof value !== "object" || value === null) return found;
  for (const [provider, models] of Object.entries(value)) {
    if (Array.isArray(models) && models.every((m) => typeof m?.id === "string" && typeof m?.api === "string"))
      found.set(provider, models as ModelSpec[]);
  }
  return found;
}

/**
 * When another account can take over, a long server-requested wait fails fast instead, so the call switches
 * rather than stalling. With no account to switch to, waits up to a minute are sat out.
 */
const SWITCH_MAX_RETRY_DELAY_MS = 10_000;
const ALONE_MAX_RETRY_DELAY_MS = 60_000;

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

/**
 * Calls one subscription login takes at once before rotation prefers another usable account. Several bots
 * calling on one login together draw short-term 429s even while its plan windows have room.
 */
export const PARALLEL_PER_ACCOUNT = 3;

/** A plan report younger than this still says whether the account's windows have room. */
const FRESH_QUOTA_MS = 15 * 60_000;

/**
 * The account's latest plan report, fresh and with every window below 100 %: a limit it hits now is a
 * short-term request limit, not a spent plan.
 */
export function planHasRoom(account: Account, now: number): boolean {
  const quota = account.quota;
  if (!quota || quota.windows.length === 0 || now - Date.parse(quota.observedAt) > FRESH_QUOTA_MS)
    return false;
  return quota.windows.every((w) => w.usedPercent < 100);
}

/**
 * A limit failure whose account still has room in its plan, and which the provider did not call a spent plan,
 * locks the account only for a burst wait and says so.
 */
export function shortTermLimit(
  failure: AccountFailure,
  account: Account,
  text: string,
  now: number,
): AccountFailure {
  if (failure.kind !== "limit" || /plan limit reached/i.test(text) || !planHasRoom(account, now))
    return failure;
  if (!/(?<![a-z0-9])429(?![a-z0-9])|rate.?limit|too many requests/i.test(text)) return failure;
  return {
    kind: "limit",
    reason: "hit a short-term request limit (its plan still has room)",
    retryAfterMs: Math.min(failure.retryAfterMs, BURST_WAIT_MS),
  };
}

function isLimited(account: Account, now: number): boolean {
  return account.limitedUntil !== undefined && Date.parse(account.limitedUntil) > now;
}

/**
 * Locks outlive a restart because a spent plan stays spent. One whose account's last plan report shows room in
 * every window cannot be a spent plan: a short-term 429 set it (before `wire/http.ts` told them apart, such a
 * lock ran until the plan window reset). Starting lifts those; a real limit comes back with the next call.
 */
export function liftContradictedLocks(meta: AccountMetaStore, now: number): void {
  for (const account of meta.list()) {
    const windows = account.quota?.windows ?? [];
    if (!isLimited(account, now) || windows.length === 0) continue;
    if (windows.every((w) => w.usedPercent < 100)) meta.upsert({ ...account, limitedUntil: undefined });
  }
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
    usage: emptyUsage(),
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
  const vault = new CredentialVault(secrets);
  const catalog = new Map<string, Provider>();
  for (const provider of deps.providers ?? builtinProviders()) catalog.set(provider.id, provider);
  /** Each local account's server, as last listed. */
  const locals = new Map<string, Provider>();
  const loginRevision = new Map<string, number>();
  const spreadNext = new Map<string, number>();
  /** Calls each account is serving right now. */
  const inFlight = new Map<string, number>();
  liftContradictedLocks(meta, Date.now());
  /** Models providers listed that the catalog lacks (`discover.ts`), by provider. */
  let discovered = readModelCache(deps.modelCache?.read());
  /** Each provider's catalog models followed by its discovered ones; rebuilt when a refresh finds others. */
  let offered = new Map<string, readonly ModelSpec[]>();
  const rebuildOffered = () => {
    offered = new Map();
    for (const [id, provider] of catalog) {
      const extra = discovered.get(id);
      offered.set(id, extra?.length ? [...provider.models(), ...extra] : provider.models());
    }
  };
  rebuildOffered();
  const modelsOf = (provider: Provider) => offered.get(provider.id) ?? provider.models();
  let refreshing: Promise<ModelRefresh> | undefined;

  /**
   * Asks each provider with a usable account for its models and keeps those the catalog lacks. A provider
   * that does not answer keeps what it listed last time; OpenRouter not answering changes nothing.
   */
  async function refreshModels(signal: AbortSignal): Promise<ModelRefresh> {
    const fetchFn = deps.fetch ?? fetch;
    const listers = new Map<Provider, Account>();
    for (const account of accounts()) {
      const provider = catalog.get(account.provider);
      if (provider?.listModels && !account.needsLogin && !listers.has(provider))
        listers.set(provider, account);
    }
    if (listers.size === 0) return { changed: false, failed: [] };
    const index = await openRouterIndex(fetchFn, signal);
    const next = new Map(discovered);
    const failed: string[] = [];
    await Promise.all(
      [...listers].map(async ([provider, account]) => {
        try {
          const credential = await vault.usable(account.id, provider.oauth?.refresh, provider.name, signal);
          const listed = await provider.listModels?.(credential, fetchFn, signal, index);
          const known = new Set(provider.models().map((m) => m.id));
          next.set(provider.id, discoveredSpecs(provider.id, listed ?? [], index, known));
        } catch (error) {
          if (signal.aborted) throw error;
          failed.push(`${provider.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }),
    );
    const before = JSON.stringify(Object.fromEntries(discovered));
    const after = Object.fromEntries(next);
    if (JSON.stringify(after) === before) return { changed: false, failed };
    discovered = next;
    rebuildOffered();
    deps.modelCache?.write(after);
    return { changed: true, failed };
  }

  const accounts = () =>
    [...meta.list()].sort((a, b) => a.provider.localeCompare(b.provider) || a.order - b.order);
  const providerAccounts = (provider: string) => accounts().filter((a) => a.provider === provider);
  const find = (id: string) => meta.list().find((a) => a.id === id);
  const providerName = (id: string) =>
    id === LOCAL_PROVIDER ? LOCAL_PROVIDER_INFO.name : (catalog.get(id)?.name ?? id);

  function requireProvider(provider: string): Provider {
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

  /** Lists a local server's models and keeps its provider so `call()` can reach them. */
  async function localModelIds(account: Account): Promise<string[]> {
    if (!account.baseUrl) return [];
    const ids = await listLocalModelIds(account.baseUrl);
    locals.set(account.id, localProvider(account.label, account.baseUrl, ids));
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
    out: EventChannel,
    canSwitch: boolean,
  ): Promise<Attempt> {
    const provider =
      account.provider === LOCAL_PROVIDER ? locals.get(account.id) : catalog.get(account.provider);
    const model = provider && modelsOf(provider).find((m) => m.id === modelId);
    if (!provider || !model) {
      const message = errorMessage(
        account.provider,
        modelId,
        `${providerName(account.provider)} has no model "${modelId}"`,
      );
      return { committed: false, message, held: [{ type: "error", reason: "error", error: message }] };
    }
    const identity = loginRevision.get(account.id);
    let credential: Credential | undefined;
    if (account.provider !== LOCAL_PROVIDER) {
      try {
        credential = await vault.usable(account.id, provider.oauth?.refresh, provider.name, request.signal);
      } catch (error) {
        // A missing credential or failed refresh reads as an auth failure (`failures.ts`), so rotation moves on.
        const reason = request.signal.aborted ? "aborted" : "error";
        const text =
          reason === "aborted"
            ? "The request was aborted."
            : error instanceof Error
              ? error.message
              : String(error);
        const message: AssistantMessage = {
          ...errorMessage(account.provider, modelId, text, model.api),
          stopReason: reason,
        };
        return { committed: false, message, held: [{ type: "error", reason, error: message }] };
      }
    }
    const stream = provider.stream({
      model,
      context: request.context,
      credential,
      signal: request.signal,
      sessionId: request.sessionId,
      maxRetryDelayMs: canSwitch ? SWITCH_MAX_RETRY_DELAY_MS : ALONE_MAX_RETRY_DELAY_MS,
      observeHeaders:
        account.kind === "oauth" && meta.recordQuota
          ? (headers) => {
              if (loginRevision.get(account.id) !== identity) return;
              const at = new Date();
              const snapshot = planQuota(account.provider, headers, at);
              if (snapshot)
                meta.recordQuota?.(
                  account.id,
                  keepModelWindows(snapshot, find(account.id)?.quota, at.getTime()),
                );
            }
          : undefined,
    });
    const held: AssistantMessageEvent[] = [];
    let committed = false;
    let final: AssistantMessage | undefined;
    for await (const event of stream) {
      const last = finalMessage(event);
      if (last) {
        final = last;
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
    if (!final) {
      final = errorMessage(
        account.provider,
        modelId,
        "The provider stream ended without an answer.",
        model.api,
      );
      held.push({ type: "error", reason: "error", error: final });
    }
    return { committed, message: final, held };
  }

  /** Why a provider could not serve a call: every account it could use is limited, signed out or missing. */
  interface Spent {
    provider: string;
    modelId: string;
    text: string;
    api?: string;
  }

  /**
   * Serves the call on `model`'s provider. Ends `out` (answered, or failed for a reason switching cannot fix)
   * and returns undefined, or returns why the provider's accounts are spent without touching `out`.
   * `canFallBack` says whether a fallback model would take over after the last account.
   */
  async function serve(
    request: CallRequest,
    model: string,
    accountId: string | undefined,
    canFallBack: boolean,
    out: EventChannel,
    setUsed: (a: Account) => void,
  ): Promise<Spent | undefined> {
    const fail = (provider: string, modelId: string, text: string, api?: string) => {
      const message = errorMessage(provider, modelId, text, api);
      out.push({ type: "error", reason: "error", error: message });
      out.end(message);
      return undefined;
    };
    const slash = model.indexOf("/");
    if (slash <= 0 || slash === model.length - 1) {
      return fail("unknown", model, `"${model}" is not a model reference; use provider/model`);
    }
    const provider = model.slice(0, slash);
    const modelId = model.slice(slash + 1);
    if (provider !== LOCAL_PROVIDER) {
      const entry = catalog.get(provider);
      if (!entry) return fail(provider, modelId, `Unknown provider "${provider}"`);
      if (!modelsOf(entry).some((m) => m.id === modelId)) {
        return fail(provider, modelId, `${entry.name} has no model "${modelId}"`);
      }
    }

    let candidates = rotationOrder(provider, Date.now()).filter((a) => !request.skipAccounts?.has(a.id));
    // A login already serving its share of calls goes after the others: the plan is spread before one login
    // draws short-term 429s. The order among the idle and among the busy stays the rotation's.
    const busy = (a: Account) => (inFlight.get(a.id) ?? 0) >= PARALLEL_PER_ACCOUNT;
    candidates = [...candidates.filter((a) => !busy(a)), ...candidates.filter(busy)];
    if (accountId !== undefined) {
      const pinned = find(accountId);
      if (!pinned || pinned.provider !== provider) {
        return fail(provider, modelId, `Account ${accountId} is not a ${providerName(provider)} account`);
      }
      candidates = candidates.filter((a) => a.id !== pinned.id);
      const now = Date.now();
      if (request.onlyAccount) candidates = pinned.needsLogin ? [] : [pinned];
      // A pinned account is a preference: tried first while usable, otherwise rotation picks as if unpinned.
      else if (!pinned.needsLogin && !isLimited(pinned, now)) candidates.unshift(pinned);
      else if (candidates[0]) {
        const reason = pinned.needsLogin
          ? `"${pinned.label}" needs a new login`
          : `"${pinned.label}" is limited, ${pinned.limitedUntil ? freesIn(pinned.limitedUntil, now) : "retry later"}`;
        request.onSwitch?.(pinned, candidates[0], reason);
      }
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
    if (candidates.length === 0) return { provider, modelId, text: exhaustedText(provider, [], Date.now()) };

    const tried: string[] = [];
    for (const [i, candidate] of candidates.entries()) {
      const account = find(candidate.id) ?? candidate;
      const next = candidates[i + 1];
      // Set before streaming: forwarding the final event resolves `result()`, and `account()` must be known by then.
      setUsed(account);
      inFlight.set(account.id, (inFlight.get(account.id) ?? 0) + 1);
      let result: Attempt;
      try {
        result = await attempt(account, modelId, request, out, next !== undefined || canFallBack);
      } finally {
        const left = (inFlight.get(account.id) ?? 1) - 1;
        if (left > 0) inFlight.set(account.id, left);
        else inFlight.delete(account.id);
      }
      const now = Date.now();
      const classified = classifyFailure(result.message, now);
      // The attempt recorded the account's plan report from the response, the refusal's included.
      const failure = classified
        ? shortTermLimit(classified, find(account.id) ?? account, result.message.errorMessage ?? "", now)
        : undefined;
      const updated = failure ? recordFailure(account, failure, now) : account;
      if (!failure && result.message.stopReason !== "error" && account.limitedUntil) {
        meta.upsert({ ...account, limitedUntil: undefined });
      }
      if (result.committed || !failure || request.signal.aborted) {
        for (const event of result.held) out.push(event);
        out.end(result.message);
        return undefined;
      }
      const reason = describeFailure(updated, failure, now);
      tried.push(reason);
      if (next) {
        request.onSwitch?.(updated, next, reason);
        continue;
      }
      const text = `${exhaustedText(provider, tried, now)}\nLast error: ${result.message.errorMessage ?? "unknown"}`;
      return { provider, modelId, text, api: result.message.api };
    }
  }

  /** The provider of a `provider/modelId` reference, or undefined when it is not one. */
  const providerOf = (ref: string): string | undefined => {
    const slash = ref.indexOf("/");
    return slash > 0 && slash < ref.length - 1 ? ref.slice(0, slash) : undefined;
  };

  /**
   * Serves the call on its model, then on each spent provider's fallback model in turn. The chain stops at a
   * provider it already visited, so fallbacks that point back at each other end with the error.
   */
  async function drive(request: CallRequest, out: EventChannel, setUsed: (a: Account) => void) {
    const visited = new Set<string>();
    const spentTexts: string[] = [];
    let model = request.model;
    let accountId = request.accountId;
    for (;;) {
      const provider = providerOf(model);
      if (provider) visited.add(provider);
      const fallback = provider ? meta.fallbackModel(provider) : undefined;
      const fallbackProvider = fallback ? providerOf(fallback) : undefined;
      const canFallBack =
        !request.onlyAccount && fallbackProvider !== undefined && !visited.has(fallbackProvider);
      const spent = await serve(request, model, accountId, canFallBack, out, setUsed);
      if (!spent) return;
      spentTexts.push(spent.text);
      if (!canFallBack || !fallback || request.signal.aborted) {
        const message = errorMessage(spent.provider, spent.modelId, spentTexts.join("\n"), spent.api);
        out.push({ type: "error", reason: "error", error: message });
        out.end(message);
        return;
      }
      request.onFallback?.(
        model,
        fallback,
        `All "${providerName(spent.provider)}" accounts hit their limits; switched to ${fallback}.`,
      );
      model = fallback;
      accountId = undefined;
    }
  }

  return {
    providers(): ProviderInfo[] {
      return [...[...catalog.values()].map(providerInfo), LOCAL_PROVIDER_INFO];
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
      for (const [id, provider] of catalog) {
        if (!providers.has(id)) continue;
        for (const m of modelsOf(provider)) {
          add({
            ref: `${id}/${m.id}`,
            provider: id,
            id: m.id,
            name: m.name,
            contextWindow: m.contextWindow,
            reasoning: m.reasoning,
            thinkingLevels: thinkingLevels(id, m),
            effortChanges: takesEffortChanges(id, m),
          });
        }
      }
      const localAccounts = usable.filter((a) => a.provider === LOCAL_PROVIDER);
      for (const ids of await Promise.all(localAccounts.map(localModelIds))) {
        for (const id of ids) add({ ref: `${LOCAL_PROVIDER}/${id}`, provider: LOCAL_PROVIDER, id, name: id });
      }
      return out;
    },

    async addApiKey({ provider, label, key }) {
      const entry = requireProvider(provider);
      const keyName = entry.apiKeyName;
      if (!keyName) throw new Error(`${entry.name} does not take API keys; sign in instead.`);
      const trimmed = key.trim();
      if (trimmed.length === 0) throw new Error(`The ${keyName} is empty; paste the key.`);
      if (/\s/.test(trimmed))
        throw new Error(`The ${keyName} contains spaces or line breaks; paste only the key.`);
      const account: Account = {
        id: crypto.randomUUID(),
        provider,
        label: label.trim() || entry.name,
        kind: "api_key",
        order: nextOrder(provider),
        createdAt: new Date().toISOString(),
      };
      // The key is not checked against the provider here; a wrong key surfaces on the first call.
      await vault.save(account.id, { type: "api_key", key: trimmed });
      meta.upsert(account);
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
      const entry = requireProvider(provider);
      const oauth = entry.oauth;
      if (!oauth) throw new Error(`${entry.name} has no sign-in; add an API key instead.`);
      interaction.signal.throwIfAborted();
      // OpenRouter's sign-in mints a billed API key; only subscription logins have estimated cost.
      const kind = oauth.subscription ? "oauth" : "api_key";
      const id = existing?.id ?? crypto.randomUUID();
      const credential = await oauth.login(interaction, id);
      interaction.signal.throwIfAborted();
      await vault.save(id, credential);
      if (existing) {
        loginRevision.set(id, (loginRevision.get(id) ?? 0) + 1);
        meta.recordQuota?.(id, null);
      }
      const saved: Account = existing
        ? {
            ...(find(existing.id) ?? existing),
            kind,
            needsLogin: undefined,
            limitedUntil: undefined,
            quota: undefined,
          }
        : {
            id,
            provider,
            label: label.trim() || entry.name,
            kind,
            order: nextOrder(provider),
            createdAt: new Date().toISOString(),
          };
      meta.upsert(saved);
      return saved;
    },

    async remove(accountId) {
      await vault.delete(accountId);
      locals.delete(accountId);
      loginRevision.delete(accountId);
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

    rename(accountId, label) {
      const account = find(accountId);
      if (!account) throw new Error(`No account ${accountId}; it may have been removed.`);
      const name = label.trim();
      if (name === "") throw new Error("An account needs a name.");
      if (name !== account.label) meta.upsert({ ...account, label: name });
    },

    setRotation: (provider, mode) => meta.setRotation(provider, mode),
    rotation: (provider) => meta.rotation(provider),

    setFallbackModel(provider, model) {
      if (model === undefined) return meta.setFallbackModel(provider, undefined);
      const target = providerOf(model);
      if (!target) throw new Error(`"${model}" is not a model reference; use provider/model`);
      if (target === provider) throw new Error("A fallback model must belong to another provider.");
      if (target !== LOCAL_PROVIDER) {
        const entry = requireProvider(target);
        const modelId = model.slice(target.length + 1);
        if (!modelsOf(entry).some((m) => m.id === modelId))
          throw new Error(`${entry.name} has no model "${modelId}"`);
      }
      meta.setFallbackModel(provider, model);
    },
    fallbackModel: (provider) => meta.fallbackModel(provider),

    refreshModels(signal = new AbortController().signal) {
      refreshing ??= refreshModels(signal).finally(() => {
        refreshing = undefined;
      });
      return refreshing;
    },

    async refreshQuota(accountId, signal) {
      const account = find(accountId);
      const entry = account && catalog.get(account.provider);
      if (!account || !entry || account.kind !== "oauth" || account.needsLogin || !meta.recordQuota) return;
      if (USAGE_URL[account.provider] === undefined) return;
      const identity = loginRevision.get(accountId);
      const credential = await vault.usable(accountId, entry.oauth?.refresh, entry.name, signal);
      if (credential.type !== "oauth") return;
      const quota = await readPlanUsage(account.provider, credential, deps.fetch ?? fetch, signal);
      // A new login while the read was out makes its answer another login's.
      if (!quota || loginRevision.get(accountId) !== identity) return;
      meta.recordQuota(accountId, quota);
      return quota;
    },

    remoteCompaction(ref) {
      const provider = catalog.get(providerOf(ref) ?? "");
      const id = ref.slice(ref.indexOf("/") + 1);
      const spec = provider && modelsOf(provider).find((m) => m.id === id);
      return spec !== undefined && provider?.remoteCompaction?.(spec) === true;
    },

    call(request): ModelCall {
      const out = new EventChannel();
      let used: Account | undefined;
      drive(request, out, (account) => {
        used = account;
      }).catch((error: unknown) => {
        const text = `The model call failed inside Vidar: ${error instanceof Error ? error.message : String(error)}`;
        const message = errorMessage("unknown", request.model, text);
        out.push({ type: "error", reason: "error", error: message });
        out.end(message);
      });
      return { events: out, result: () => out.result(), account: () => used };
    },

    async decisions({ model, state, questions, signal }) {
      const entry = catalog.get("openrouter");
      const account = meta.list().find((a) => a.provider === "openrouter" && !a.needsLogin);
      if (!entry || !account) throw new Error("Decisions need an OpenRouter account.");
      const credential = await vault.usable(
        account.id,
        entry.oauth?.refresh,
        entry.name,
        signal ?? new AbortController().signal,
      );
      const key = credential.type === "api_key" ? credential.key : credential.access;
      const response = await (deps.fetch ?? fetch)("https://openrouter.ai/api/v1/decisions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, state, questions }),
        ...(signal ? { signal } : {}),
      });
      if (!response.ok)
        throw new Error(
          `Decisions request failed (${response.status}): ${(await response.text()).slice(0, 300)}`,
        );
      const body = (await response.json()) as {
        answers?: DecisionsResult["answers"];
        usage?: { cost?: number };
      };
      if (body.answers === undefined) throw new Error("Decisions answer without answers.");
      return {
        answers: body.answers,
        ...(typeof body.usage?.cost === "number" ? { costUsd: body.usage.cost } : {}),
      };
    },

    price(provider, modelId, tokens) {
      const entry = catalog.get(provider);
      const model: ModelSpec | undefined = entry && modelsOf(entry).find((m) => m.id === modelId);
      return model ? costOf(model.prices, tokens).total : undefined;
    },
  };
}
