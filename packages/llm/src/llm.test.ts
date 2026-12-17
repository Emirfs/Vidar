import { afterEach, describe, expect, test } from "bun:test";
import type { OAuthCredential } from "./credentials.ts";
import { classifyFailure, DEFAULT_LIMIT_MS, isContextOverflow, OVERLOAD_LIMIT_MS } from "./failures.ts";
import { createLlm, PARALLEL_PER_ACCOUNT, shortTermLimit } from "./llm.ts";
import type { OAuthFlow } from "./logins/oauth.ts";
import type { AssistantMessage, Context } from "./messages.ts";
import type { Provider } from "./providers.ts";
import { memorySecretStore } from "./secrets.ts";
import { type ScriptedReply, scriptedAnswer, scriptedProvider, textBlock } from "./testing.ts";
import type { Account, AccountMetaStore, Llm, LoginInteraction, RotationMode } from "./types.ts";
import { BURST_WAIT_MS } from "./wire/http.ts";

const MODEL = "faux/faux-1";
const RATE_LIMIT =
  '429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of requests exceeded"}}';

function memoryMeta(): AccountMetaStore {
  const accounts = new Map<string, Account>();
  const rotations = new Map<string, RotationMode>();
  const fallbacks = new Map<string, string>();
  return {
    list: () => [...accounts.values()].map((a) => ({ ...a })),
    // A JSON round trip drops undefined fields, as the SQLite store does.
    upsert: (a) => {
      accounts.set(a.id, JSON.parse(JSON.stringify(a)));
    },
    remove: (id) => {
      accounts.delete(id);
    },
    rotation: (p) => rotations.get(p) ?? "failover",
    setRotation: (p, m) => {
      rotations.set(p, m);
    },
    fallbackModel: (p) => fallbacks.get(p),
    setFallbackModel: (p, m) => {
      if (m === undefined) fallbacks.delete(p);
      else fallbacks.set(p, m);
    },
  };
}

/** Answers echo the credential's secret, so a test sees which account served it. */
const answerWithKey = (): ScriptedReply => (call) => {
  const credential = call.credential;
  return scriptedAnswer(`key:${credential?.type === "api_key" ? credential.key : credential?.access}`);
};
const limitError = (text = RATE_LIMIT) => scriptedAnswer([], { stopReason: "error", errorMessage: text });

function context(): Context {
  return { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] };
}

async function run(
  llm: Llm,
  extra: {
    accountId?: string;
    onSwitch?: (from: Account, to: Account) => void;
    onFallback?: (from: string, to: string, reason: string) => void;
  } = {},
) {
  const call = llm.call({
    model: MODEL,
    context: context(),
    signal: new AbortController().signal,
    sessionId: "s1",
    ...extra,
  });
  const events: string[] = [];
  for await (const event of call.events) events.push(event.type);
  const message: AssistantMessage = await call.result();
  return { message, account: call.account(), events };
}

const text = (m: AssistantMessage) => m.content.map((c) => (c.type === "text" ? c.text : "")).join("");

function setup(oauth?: OAuthFlow) {
  const faux = scriptedProvider({
    id: "faux",
    name: "Faux",
    models: ["faux-1"],
    apiKeyName: "Faux API key",
    ...(oauth ? { oauth } : {}),
  });
  const meta = memoryMeta();
  const secrets = memorySecretStore();
  const llm = createLlm({ meta, secrets, providers: [faux] });
  return { faux, meta, secrets, llm };
}

/** Two providers, so a call can fall back from one to the other. */
function setupPair() {
  const faux = scriptedProvider({ id: "faux", name: "Faux", models: ["faux-1"], apiKeyName: "Faux API key" });
  const alt = scriptedProvider({ id: "alt", name: "Alt", models: ["alt-1"], apiKeyName: "Alt API key" });
  const llm = createLlm({ meta: memoryMeta(), secrets: memorySecretStore(), providers: [faux, alt] });
  return { faux, alt, llm };
}

describe("account rotation", () => {
  test("failover always uses the first account in the user's order", async () => {
    const { faux, llm } = setup();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    faux.setReplies([answerWithKey(), answerWithKey(), answerWithKey()]);
    for (let i = 0; i < 3; i++) {
      const { message, account } = await run(llm);
      expect(text(message)).toBe("key:key-a");
      expect(account?.id).toBe(a.id);
    }
  });

  test("rename gives an account a new name and keeps its key and place", async () => {
    const { faux, llm } = setup();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    llm.rename(a.id, "  Work account  ");
    expect(llm.accounts().map((x) => x.label)).toEqual(["Work account", "B"]);
    faux.setReplies([answerWithKey()]);
    expect(text((await run(llm)).message)).toBe("key:key-a");
    expect(() => llm.rename(a.id, "   ")).toThrow("needs a name");
    expect(() => llm.rename("nope", "X")).toThrow("No account");
  });

  test("reorder changes which account failover picks", async () => {
    const { faux, llm } = setup();
    await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    const b = await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    llm.reorder(b.id, 0);
    expect(llm.accounts().map((a) => a.label)).toEqual(["B", "A"]);
    faux.setReplies([answerWithKey()]);
    expect(text((await run(llm)).message)).toBe("key:key-b");
  });

  test("spread takes turns over the usable accounts", async () => {
    const { faux, llm } = setup();
    await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    expect(llm.rotation("faux")).toBe("failover");
    llm.setRotation("faux", "spread");
    faux.setReplies([answerWithKey(), answerWithKey(), answerWithKey()]);
    const served = [];
    for (let i = 0; i < 3; i++) served.push(text((await run(llm)).message));
    expect(served).toEqual(["key:key-a", "key:key-b", "key:key-a"]);
  });

  test("a limit error before any content switches account and skips the limited one until it frees up", async () => {
    const { faux, llm, meta } = setup();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    const b = await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    const switches: [string, string][] = [];
    faux.setReplies([limitError(), answerWithKey()]);

    const first = await run(llm, { onSwitch: (from, to) => switches.push([from.label, to.label]) });
    expect(text(first.message)).toBe("key:key-b");
    expect(first.account?.id).toBe(b.id);
    expect(switches).toEqual([["A", "B"]]);
    // The failed attempt is not replayed to the caller.
    expect(first.events.filter((e) => e === "error")).toHaveLength(0);
    const limited = llm.accounts().find((x) => x.id === a.id);
    const freesAt = Date.parse(limited?.limitedUntil ?? "");
    expect(freesAt - Date.now()).toBeGreaterThan(DEFAULT_LIMIT_MS - 5000);

    faux.setReplies([answerWithKey()]);
    expect((await run(llm)).account?.id).toBe(b.id);

    if (!limited) throw new Error("account A vanished");
    meta.upsert({ ...limited, limitedUntil: new Date(Date.now() - 1000).toISOString() });
    faux.setReplies([answerWithKey()]);
    const later = await run(llm);
    expect(later.account?.id).toBe(a.id);
    expect(llm.accounts().find((x) => x.id === a.id)?.limitedUntil).toBeUndefined();
  });

  test("a pinned account that hits a limit moves to a sibling, and is tried first again once free", async () => {
    const { faux, llm, meta } = setup();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    const b = await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    const switches: [string, string][] = [];
    faux.setReplies([limitError(), answerWithKey()]);
    const onSwitch = (from: Account, to: Account) => switches.push([from.label, to.label]);
    const first = await run(llm, { accountId: b.id, onSwitch });
    expect(text(first.message)).toBe("key:key-a");
    expect(first.account?.id).toBe(a.id);
    expect(switches).toEqual([["B", "A"]]);

    // Still limited: the next call goes straight to the sibling without asking the provider for B.
    faux.setReplies([answerWithKey()]);
    expect((await run(llm, { accountId: b.id })).account?.id).toBe(a.id);
    expect(faux.callCount).toBe(3);

    const limited = llm.accounts().find((x) => x.id === b.id);
    if (!limited) throw new Error("account B vanished");
    meta.upsert({ ...limited, limitedUntil: new Date(Date.now() - 1000).toISOString() });
    faux.setReplies([answerWithKey()]);
    expect((await run(llm, { accountId: b.id })).account?.id).toBe(b.id);
  });

  test("a call limited to its account never moves to another account or model", async () => {
    const { faux, alt, llm } = setupPair();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    await llm.addApiKey({ provider: "alt", label: "Alt", key: "key-alt" });
    llm.setFallbackModel("faux", "alt/alt-1");
    faux.setReplies([limitError(), answerWithKey()]);
    const call = llm.call({
      model: MODEL,
      accountId: a.id,
      onlyAccount: true,
      context: context(),
      signal: new AbortController().signal,
      sessionId: "s",
    });
    expect((await call.result()).stopReason).toBe("error");
    expect(call.account()?.id).toBe(a.id);
    expect(faux.callCount).toBe(1);
    expect(alt.callCount).toBe(0);
  });

  test("when every account is limited the call moves to the provider's fallback model", async () => {
    const { faux, alt, llm } = setupPair();
    await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    const other = await llm.addApiKey({ provider: "alt", label: "Alt", key: "key-alt" });
    llm.setFallbackModel("faux", "alt/alt-1");
    expect(llm.fallbackModel("faux")).toBe("alt/alt-1");
    faux.setReplies([limitError()]);
    alt.setReplies([answerWithKey()]);
    const fallbacks: string[] = [];
    const { message, account } = await run(llm, {
      onFallback: (_from, _to, reason) => fallbacks.push(reason),
    });
    expect(text(message)).toBe("key:key-alt");
    expect(message.provider).toBe("alt");
    expect(account?.id).toBe(other.id);
    expect(fallbacks).toEqual(['All "Faux" accounts hit their limits; switched to alt/alt-1.']);
  });

  test("fallbacks that point back at each other end with every provider's error", async () => {
    const { faux, alt, llm } = setupPair();
    await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "alt", label: "Alt", key: "key-alt" });
    llm.setFallbackModel("faux", "alt/alt-1");
    llm.setFallbackModel("alt", "faux/faux-1");
    faux.setReplies([limitError()]);
    alt.setReplies([limitError()]);
    const { message } = await run(llm);
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain("No Faux account could take this request");
    expect(message.errorMessage).toContain("No Alt account could take this request");
    expect(faux.callCount + alt.callCount).toBe(2);
  });

  test("a fallback model must be another provider's known model", () => {
    const { llm } = setupPair();
    expect(() => llm.setFallbackModel("faux", "faux/faux-1")).toThrow("another provider");
    expect(() => llm.setFallbackModel("faux", "alt/nope")).toThrow('no model "nope"');
    llm.setFallbackModel("faux", "alt/alt-1");
    llm.setFallbackModel("faux", undefined);
    expect(llm.fallbackModel("faux")).toBeUndefined();
  });

  test("a limit after content has streamed does not switch, but marks the account", async () => {
    const { faux, llm } = setup();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    faux.setReplies([
      scriptedAnswer([textBlock("partial")], { stopReason: "error", errorMessage: RATE_LIMIT }),
    ]);
    const { message, account, events } = await run(llm);
    expect(account?.id).toBe(a.id);
    expect(text(message)).toBe("partial");
    expect(events).toContain("text_delta");
    expect(faux.callCount).toBe(1);
    expect(llm.accounts().find((x) => x.id === a.id)?.limitedUntil).toBeDefined();
  });

  test("when every account is limited the error names them and the earliest free time", async () => {
    const { faux, llm } = setup();
    await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    faux.setReplies([limitError(`${RATE_LIMIT} [the server asked to wait 120s]`), limitError()]);
    const { message } = await run(llm);
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain('"A"');
    expect(message.errorMessage).toContain('"B"');
    expect(message.errorMessage).toContain('earliest frees up: "A", free in ~2 min');

    const next = await run(llm);
    expect(next.message.errorMessage).toContain("No Faux account is usable right now");
    expect(faux.callCount).toBe(2);
  });

  test("skipped accounts are not tried", async () => {
    const { faux, llm } = setup();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    const b = await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    faux.setReplies([answerWithKey()]);
    const call = llm.call({
      model: MODEL,
      context: context(),
      signal: new AbortController().signal,
      sessionId: "s",
      skipAccounts: new Set([a.id]),
    });
    expect(text(await call.result())).toBe("key:key-b");
    expect(call.account()?.id).toBe(b.id);
  });

  test("a model the provider does not have fails without trying accounts", async () => {
    const { faux, llm } = setup();
    await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    const call = llm.call({
      model: "faux/nope",
      context: context(),
      signal: new AbortController().signal,
      sessionId: "s",
    });
    expect((await call.result()).errorMessage).toContain('no model "nope"');
    expect(faux.callCount).toBe(0);
  });
});

describe("logins and secrets", () => {
  const expiredLogin = (): OAuthCredential => ({
    type: "oauth",
    access: "acc-old",
    refresh: "ref-old",
    expires: 0,
  });
  let nextLogin: () => OAuthCredential = expiredLogin;
  let refreshes = 0;
  let refreshTo: (() => OAuthCredential) | undefined;
  const oauth: OAuthFlow = {
    name: "Faux subscription",
    subscription: true,
    login: async () => nextLogin(),
    refresh: async () => {
      refreshes++;
      if (refreshTo) return refreshTo();
      throw new Error("invalid_grant");
    },
  };
  const interaction: LoginInteraction = {
    prompt: async () => "",
    notify: () => {},
    signal: new AbortController().signal,
  };
  afterEach(() => {
    nextLogin = expiredLogin;
    refreshTo = undefined;
    refreshes = 0;
  });

  test("secrets live in the secret store, never in account metadata", async () => {
    const { meta, secrets, llm } = setup(oauth);
    nextLogin = () => ({
      type: "oauth",
      access: "acc-secret-1",
      refresh: "ref-secret-1",
      expires: Date.now() + 3_600_000,
    });
    const keyAccount = await llm.addApiKey({ provider: "faux", label: "Key", key: "sk-very-secret-123" });
    const loginAccount = await llm.login({ provider: "faux", label: "Max" }, interaction);
    expect(loginAccount.kind).toBe("oauth");
    const stored = JSON.stringify(meta.list());
    for (const secret of ["sk-very-secret-123", "acc-secret-1", "ref-secret-1"])
      expect(stored).not.toContain(secret);
    expect(secrets.entries().get(keyAccount.id)).toContain("sk-very-secret-123");
    expect(secrets.entries().get(loginAccount.id)).toContain("ref-secret-1");

    await llm.remove(keyAccount.id);
    expect(secrets.entries().has(keyAccount.id)).toBe(false);
    expect(llm.accounts().map((a) => a.id)).toEqual([loginAccount.id]);
  });

  test("an empty key is refused with an actionable message and nothing is stored", async () => {
    const { secrets, llm } = setup();
    await expect(llm.addApiKey({ provider: "faux", label: "A", key: "   " })).rejects.toThrow("is empty");
    expect(secrets.entries().size).toBe(0);
    expect(llm.accounts()).toHaveLength(0);
  });

  test("an expired login is refreshed once, stored, and used", async () => {
    const { faux, llm, secrets } = setup(oauth);
    const max = await llm.login({ provider: "faux", label: "Max" }, interaction);
    refreshTo = () => ({
      type: "oauth",
      access: "acc-fresh",
      refresh: "ref-fresh",
      expires: Date.now() + 3_600_000,
    });
    faux.setReplies([answerWithKey(), answerWithKey()]);
    const [first, second] = await Promise.all([run(llm), run(llm)]);
    expect(text(first.message)).toBe("key:acc-fresh");
    expect(text(second.message)).toBe("key:acc-fresh");
    expect(refreshes).toBe(1);
    expect(secrets.entries().get(max.id)).toContain("ref-fresh");
  });

  test("a failed refresh marks the account as needing login, moves on, and re-login clears it", async () => {
    const { faux, llm } = setup(oauth);
    const max = await llm.login({ provider: "faux", label: "Max" }, interaction);
    const key = await llm.addApiKey({ provider: "faux", label: "Key", key: "key-b" });
    faux.setReplies([answerWithKey()]);
    const switches: string[] = [];
    const { message, account } = await run(llm, { onSwitch: (from) => switches.push(from.label) });
    expect(account?.id).toBe(key.id);
    expect(text(message)).toBe("key:key-b");
    expect(switches).toEqual(["Max"]);
    expect(llm.accounts().find((a) => a.id === max.id)?.needsLogin).toBe(true);
    expect((await llm.models()).length).toBeGreaterThan(0);

    nextLogin = () => ({
      type: "oauth",
      access: "acc-new",
      refresh: "ref-new",
      expires: Date.now() + 3_600_000,
    });
    const relogged = await llm.login({ provider: "faux", label: "ignored", accountId: max.id }, interaction);
    expect(relogged.id).toBe(max.id);
    expect(relogged.needsLogin).toBeUndefined();
    faux.setReplies([answerWithKey()]);
    const after = await run(llm);
    expect(after.account?.id).toBe(max.id);
    expect(text(after.message)).toBe("key:acc-new");
  });

  test("a sign-in that mints an API key is a billed account", async () => {
    const { llm } = setup({
      name: "Faux key sign-in",
      subscription: false,
      login: async () => ({ type: "api_key", key: "minted" }),
      refresh: async (c) => c,
    });
    const account = await llm.login({ provider: "faux", label: "" }, interaction);
    expect(account.kind).toBe("api_key");
    expect(account.label).toBe("Faux");
  });

  test("models lists only providers with a usable account", async () => {
    const { llm } = setup(oauth);
    expect(await llm.models()).toEqual([]);
    const max = await llm.login({ provider: "faux", label: "Max" }, interaction);
    expect((await llm.models()).map((m) => m.ref)).toEqual([MODEL]);
    await run(llm);
    expect(llm.accounts().find((a) => a.id === max.id)?.needsLogin).toBe(true);
    expect(await llm.models()).toEqual([]);
  });
});

describe("local servers", () => {
  test("a dead server lists no models instead of failing", async () => {
    const { llm } = setup();
    await llm.addLocal({ label: "Ollama", baseUrl: "http://127.0.0.1:9/v1/" });
    expect(llm.accounts()[0]?.baseUrl).toBe("http://127.0.0.1:9/v1");
    expect(await llm.models()).toEqual([]);
    const call = llm.call({
      model: "local/llama3",
      context: context(),
      signal: new AbortController().signal,
      sessionId: "s",
    });
    expect((await call.result()).errorMessage).toContain("No running local server");
  });

  test("a running OpenAI-compatible server's models are listed and callable", async () => {
    const chunk = (delta: object, finish: string | null) =>
      `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "llama3", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/v1/models")
          return Response.json({ object: "list", data: [{ id: "llama3", object: "model" }] });
        if (path === "/v1/chat/completions") {
          const body = `${chunk({ role: "assistant", content: "hello from local" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`;
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const { llm } = setup();
      await llm.addLocal({ label: "Dead", baseUrl: "http://127.0.0.1:9/v1" });
      const live = await llm.addLocal({ label: "LM Studio", baseUrl: `http://127.0.0.1:${server.port}/v1` });
      expect((await llm.models()).map((m) => m.ref)).toEqual(["local/llama3"]);
      const call = llm.call({
        model: "local/llama3",
        context: context(),
        signal: new AbortController().signal,
        sessionId: "s",
      });
      const message = await call.result();
      expect(message.errorMessage).toBeUndefined();
      expect(message.stopReason).toBe("stop");
      expect(text(message)).toBe("hello from local");
      expect(call.account()?.id).toBe(live.id);
    } finally {
      server.stop(true);
    }
  });

  test("a non-http base URL is refused", async () => {
    const { llm } = setup();
    await expect(llm.addLocal({ label: "x", baseUrl: "ftp://host/v1" })).rejects.toThrow("http://");
  });
});

describe("built-in providers and prices", () => {
  test("every provider keeps its id and ways to add an account", () => {
    const llm = createLlm({ meta: memoryMeta(), secrets: memorySecretStore() });
    expect(llm.providers().map((p) => `${p.id}:${p.methods.join("+")}`)).toEqual([
      "anthropic:api_key+oauth",
      "openai:api_key+oauth",
      "google:api_key",
      "openrouter:api_key+oauth",
      "github-copilot:api_key+oauth",
      "deepseek:api_key",
      "moonshotai:api_key",
      "kimi-coding:api_key+oauth",
      "local:local",
    ]);
  });

  test("price uses the catalog, with hour-long cache writes at twice the input price", () => {
    const llm = createLlm({ meta: memoryMeta(), secrets: memorySecretStore() });
    // claude-sonnet-4-5: $3 input, $15 output, $0.30 cache read, $3.75 cache write per million.
    const tokens = { input: 1_000_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 };
    expect(llm.price("anthropic", "claude-sonnet-4-5", tokens)).toBeCloseTo(3 + 1.5 + 0.3 + 3.75);
    expect(llm.price("anthropic", "claude-sonnet-4-5", { ...tokens, cacheWrite1h: 400_000 })).toBeCloseTo(
      3 + 1.5 + 0.3 + 3.75 * 0.6 + 6 * 0.4,
    );
    expect(llm.price("anthropic", "nope", tokens)).toBeUndefined();
    expect(llm.price("nope", "claude-sonnet-4-5", tokens)).toBeUndefined();
  });

  test("large prompts use the higher price tier", () => {
    const llm = createLlm({ meta: memoryMeta(), secrets: memorySecretStore() });
    // gpt-5.4: $2.50 input up to 272k prompt tokens, $5 above.
    const small = llm.price("openai", "gpt-5.4", { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0 });
    const large = llm.price("openai", "gpt-5.4", { input: 300_000, output: 0, cacheRead: 0, cacheWrite: 0 });
    expect(small).toBeCloseTo(0.25);
    expect(large).toBeCloseTo(1.5);
  });
});

describe("limit classification", () => {
  const failed = (errorMessage: string) => scriptedAnswer([], { stopReason: "error", errorMessage });
  const now = Date.now();

  test("rate limits without a retry hint wait 15 minutes", () => {
    expect(classifyFailure(failed(RATE_LIMIT), now)).toEqual({
      kind: "limit",
      reason: "hit its usage limit",
      retryAfterMs: DEFAULT_LIMIT_MS,
    });
  });

  test("server-requested delays and reset hints are honoured", () => {
    const hint = (m: string) => {
      const failure = classifyFailure(failed(m), now);
      return failure?.kind === "limit" ? failure.retryAfterMs : undefined;
    };
    expect(hint("429 Too Many Requests {} [the server asked to wait 300s]")).toBe(300_000);
    expect(hint("You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.")).toBe(
      42 * 60_000,
    );
    expect(hint("429 Rate limit reached for gpt-x. Please try again in 6m0s.")).toBe(360_000);
    expect(hint(`429 {"error":{"status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"34s"}]}}`)).toBe(
      34_000,
    );
    const resetsAt = Math.floor(now / 1000) + 600;
    expect(hint(`429 {"error":{"type":"usage_limit_reached","resets_at":${resetsAt}}}`)).toBeGreaterThan(
      590_000,
    );
  });

  test("overload is a short limit; auth failures and other errors are told apart", () => {
    const overload = classifyFailure(failed('529 {"type":"error","error":{"type":"overloaded_error"}}'), now);
    expect(overload).toMatchObject({ kind: "limit", retryAfterMs: OVERLOAD_LIMIT_MS });
    expect(classifyFailure(failed("OAuth refresh failed for anthropic"), now)?.kind).toBe("auth");
    expect(classifyFailure(failed("No stored credential for this Faux account"), now)?.kind).toBe("auth");
    expect(classifyFailure(failed('401 {"type":"authentication_error"}'), now)?.kind).toBe("auth");
    expect(classifyFailure(failed("400 prompt is too long"), now)).toBeUndefined();
    expect(classifyFailure(scriptedAnswer("fine"), now)).toBeUndefined();
  });

  test("a context overflow is told apart from a rate limit on tokens", () => {
    expect(
      isContextOverflow('400 {"error":{"message":"prompt is too long: 210000 tokens > 200000 maximum"}}'),
    ).toBe(true);
    expect(isContextOverflow("This model's maximum context length is 128000 tokens.")).toBe(true);
    expect(isContextOverflow('{"code":"context_length_exceeded"}')).toBe(true);
    expect(isContextOverflow("429 Too many tokens per minute; try again in 20s")).toBe(false);
    expect(isContextOverflow("500 internal error")).toBe(false);
  });
});

describe("locks kept across a restart", () => {
  const account = (id: string, usedPercent: number[], limited: boolean): Account => ({
    id,
    provider: "faux",
    label: id,
    kind: "oauth",
    order: 0,
    createdAt: new Date().toISOString(),
    ...(limited ? { limitedUntil: new Date(Date.now() + 3 * 3600_000).toISOString() } : {}),
    ...(usedPercent.length
      ? {
          quota: {
            observedAt: new Date().toISOString(),
            windows: usedPercent.map((used, i) => ({ minutes: i ? 10080 : 300, usedPercent: used })),
          },
        }
      : {}),
  });

  test("starting lifts a lock the last plan report contradicts and keeps a spent plan's", () => {
    const meta = memoryMeta();
    meta.upsert(account("room", [20, 40], true));
    meta.upsert(account("spent", [100, 40], true));
    meta.upsert(account("unknown", [], true));
    const llm = createLlm({ meta, secrets: memorySecretStore(), providers: [] });
    const until = (id: string) => llm.accounts().find((a) => a.id === id)?.limitedUntil;
    expect(until("room")).toBeUndefined();
    expect(until("spent")).toBeDefined();
    expect(until("unknown")).toBeDefined();
  });
});

describe("several bots on one login", () => {
  test("a login serving its share of calls lets the next call go to another account", async () => {
    const { faux, meta, secrets } = setup();
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    // Calls wait at the gate, so they are all in flight at once.
    const slow: Provider = {
      ...faux,
      models: faux.models,
      async *stream(call) {
        await gate;
        yield* faux.stream(call);
      },
    };
    const llm = createLlm({ meta, secrets, providers: [slow] });
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    const b = await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    faux.setReplies(Array.from({ length: PARALLEL_PER_ACCOUNT + 1 }, answerWithKey));
    const calls = Array.from({ length: PARALLEL_PER_ACCOUNT + 1 }, () => run(llm));
    open();
    const served = (await Promise.all(calls)).map((c) => c.account?.id);
    expect(served.filter((id) => id === a.id)).toHaveLength(PARALLEL_PER_ACCOUNT);
    expect(served.filter((id) => id === b.id)).toHaveLength(1);
    // Once they are done, failover goes back to the first account.
    faux.setReplies([answerWithKey()]);
    expect((await run(llm)).account?.id).toBe(a.id);
  });

  test("a 429 while the plan has room locks the account for a burst wait, not 15 minutes", () => {
    const now = Date.now();
    const withQuota = (used: number, observedAt = new Date(now).toISOString()): Account => ({
      id: "a",
      provider: "faux",
      label: "A",
      kind: "oauth",
      order: 0,
      createdAt: new Date(now).toISOString(),
      quota: {
        observedAt,
        windows: [
          { minutes: 300, usedPercent: used },
          { minutes: 10080, usedPercent: 30 },
        ],
      },
    });
    const failure = { kind: "limit" as const, reason: "hit its usage limit", retryAfterMs: DEFAULT_LIMIT_MS };
    const short = shortTermLimit(failure, withQuota(40), RATE_LIMIT, now);
    expect(short).toMatchObject({ kind: "limit", retryAfterMs: BURST_WAIT_MS });
    if (short.kind === "limit") expect(short.reason).toContain("short-term");
    // A spent plan, a stale report and the provider's own "plan limit reached" keep the long lock.
    expect(shortTermLimit(failure, withQuota(100), RATE_LIMIT, now)).toBe(failure);
    const stale = new Date(now - 3600_000).toISOString();
    expect(shortTermLimit(failure, withQuota(40, stale), RATE_LIMIT, now)).toBe(failure);
    expect(shortTermLimit(failure, withQuota(40), `${RATE_LIMIT} [plan limit reached: five_hour]`, now)).toBe(
      failure,
    );
  });
});
