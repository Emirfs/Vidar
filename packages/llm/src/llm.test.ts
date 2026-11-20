import { afterEach, describe, expect, test } from "bun:test";
import {
  type AssistantMessage,
  type Context,
  type FauxProviderHandle,
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  type OAuthAuth,
  type OAuthCredential,
  type Provider,
} from "@earendil-works/pi-ai";
import { classifyFailure, DEFAULT_LIMIT_MS, OVERLOAD_LIMIT_MS } from "./failures.ts";
import { createLlm } from "./llm.ts";
import { memorySecretStore } from "./secrets.ts";
import type { Account, AccountMetaStore, Llm, LoginInteraction, RotationMode } from "./types.ts";

const MODEL = "faux/faux-1";
const RATE_LIMIT =
  '429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of requests exceeded"}}';

function memoryMeta(): AccountMetaStore {
  const accounts = new Map<string, Account>();
  const rotations = new Map<string, RotationMode>();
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
  };
}

/** The faux provider with key auth (answers echo the key, so a test sees which credential served it) and optional OAuth. */
function testProvider(faux: FauxProviderHandle, oauth?: OAuthAuth): Provider {
  const base = faux.provider;
  return {
    id: base.id,
    name: "Faux",
    auth: {
      apiKey: {
        name: "Faux API key",
        login: async () => ({ type: "api_key", key: "unused" }),
        resolve: async ({ credential }) =>
          credential?.key ? { auth: { apiKey: credential.key } } : undefined,
      },
      ...(oauth ? { oauth } : {}),
    },
    getModels: () => base.getModels(),
    stream: (model, context, options) => base.stream(model, context, options),
    streamSimple: (model, context, options) => base.streamSimple(model, context, options),
  };
}

const answerWithKey = (): FauxResponseFactory => (_context, options) =>
  fauxAssistantMessage(`key:${options?.apiKey}`);
const limitError = (text = RATE_LIMIT) =>
  fauxAssistantMessage([], { stopReason: "error", errorMessage: text });

function context(): Context {
  return { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] };
}

async function run(
  llm: Llm,
  extra: { accountId?: string; onSwitch?: (from: Account, to: Account) => void } = {},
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

function setup(oauth?: OAuthAuth) {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
  const meta = memoryMeta();
  const secrets = memorySecretStore();
  const llm = createLlm({ meta, secrets, providers: [() => testProvider(faux, oauth)] });
  return { faux, meta, secrets, llm };
}

describe("account rotation", () => {
  test("failover always uses the first account in the user's order", async () => {
    const { faux, llm } = setup();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    faux.setResponses([answerWithKey(), answerWithKey(), answerWithKey()]);
    for (let i = 0; i < 3; i++) {
      const { message, account } = await run(llm);
      expect(text(message)).toBe("key:key-a");
      expect(account?.id).toBe(a.id);
    }
  });

  test("reorder changes which account failover picks", async () => {
    const { faux, llm } = setup();
    await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    const b = await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    llm.reorder(b.id, 0);
    expect(llm.accounts().map((a) => a.label)).toEqual(["B", "A"]);
    faux.setResponses([answerWithKey()]);
    expect(text((await run(llm)).message)).toBe("key:key-b");
  });

  test("spread takes turns over the usable accounts", async () => {
    const { faux, llm } = setup();
    await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    expect(llm.rotation("faux")).toBe("failover");
    llm.setRotation("faux", "spread");
    faux.setResponses([answerWithKey(), answerWithKey(), answerWithKey()]);
    const served = [];
    for (let i = 0; i < 3; i++) served.push(text((await run(llm)).message));
    expect(served).toEqual(["key:key-a", "key:key-b", "key:key-a"]);
  });

  test("a limit error before any content switches account and skips the limited one until it frees up", async () => {
    const { faux, llm, meta } = setup();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    const b = await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    const switches: [string, string][] = [];
    faux.setResponses([limitError(), answerWithKey()]);

    const first = await run(llm, { onSwitch: (from, to) => switches.push([from.label, to.label]) });
    expect(text(first.message)).toBe("key:key-b");
    expect(first.account?.id).toBe(b.id);
    expect(switches).toEqual([["A", "B"]]);
    // The failed attempt is not replayed to the caller.
    expect(first.events.filter((e) => e === "error")).toHaveLength(0);
    const limited = llm.accounts().find((x) => x.id === a.id);
    const freesAt = Date.parse(limited?.limitedUntil ?? "");
    expect(freesAt - Date.now()).toBeGreaterThan(DEFAULT_LIMIT_MS - 5000);

    faux.setResponses([answerWithKey()]);
    expect((await run(llm)).account?.id).toBe(b.id);

    if (!limited) throw new Error("account A vanished");
    meta.upsert({ ...limited, limitedUntil: new Date(Date.now() - 1000).toISOString() });
    faux.setResponses([answerWithKey()]);
    const later = await run(llm);
    expect(later.account?.id).toBe(a.id);
    expect(llm.accounts().find((x) => x.id === a.id)?.limitedUntil).toBeUndefined();
  });

  test("an explicit account never switches", async () => {
    const { faux, llm } = setup();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    let switched = false;
    faux.setResponses([limitError(), answerWithKey()]);
    const { message, account } = await run(llm, { accountId: a.id, onSwitch: () => (switched = true) });
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toBe(RATE_LIMIT);
    expect(account?.id).toBe(a.id);
    expect(switched).toBe(false);
    expect(faux.state.callCount).toBe(1);
    expect(llm.accounts().find((x) => x.id === a.id)?.limitedUntil).toBeDefined();
  });

  test("a limit after content has streamed does not switch, but marks the account", async () => {
    const { faux, llm } = setup();
    const a = await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    faux.setResponses([
      fauxAssistantMessage([fauxText("partial")], { stopReason: "error", errorMessage: RATE_LIMIT }),
    ]);
    const { message, account, events } = await run(llm);
    expect(account?.id).toBe(a.id);
    expect(text(message)).toBe("partial");
    expect(events).toContain("text_delta");
    expect(faux.state.callCount).toBe(1);
    expect(llm.accounts().find((x) => x.id === a.id)?.limitedUntil).toBeDefined();
  });

  test("when every account is limited the error names them and the earliest free time", async () => {
    const { faux, llm } = setup();
    await llm.addApiKey({ provider: "faux", label: "A", key: "key-a" });
    await llm.addApiKey({ provider: "faux", label: "B", key: "key-b" });
    faux.setResponses([
      limitError("Server requested 120s retry delay (max: 10s). 429 rate_limit_error"),
      limitError(),
    ]);
    const { message } = await run(llm);
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain('"A"');
    expect(message.errorMessage).toContain('"B"');
    expect(message.errorMessage).toContain('earliest frees up: "A", free in ~2 min');

    const next = await run(llm);
    expect(next.message.errorMessage).toContain("No Faux account is usable right now");
    expect(faux.state.callCount).toBe(2);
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
    expect(faux.state.callCount).toBe(0);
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
  const oauth: OAuthAuth = {
    name: "Faux subscription",
    isSubscription: true,
    login: async () => nextLogin(),
    refresh: async () => {
      throw new Error("invalid_grant");
    },
    toAuth: async (credential) => ({ apiKey: credential.access }),
  };
  const interaction: LoginInteraction = {
    prompt: async () => "",
    notify: () => {},
    signal: new AbortController().signal,
  };
  afterEach(() => {
    nextLogin = expiredLogin;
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

  test("a failed refresh marks the account as needing login, moves on, and re-login clears it", async () => {
    const { faux, llm } = setup(oauth);
    const max = await llm.login({ provider: "faux", label: "Max" }, interaction);
    const key = await llm.addApiKey({ provider: "faux", label: "Key", key: "key-b" });
    faux.setResponses([answerWithKey()]);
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
    faux.setResponses([answerWithKey()]);
    const after = await run(llm);
    expect(after.account?.id).toBe(max.id);
    expect(text(after.message)).toBe("key:acc-new");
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

describe("limit classification", () => {
  const failed = (errorMessage: string) => fauxAssistantMessage([], { stopReason: "error", errorMessage });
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
    expect(hint("Server requested 300s retry delay (max: 10s). 429 Too Many Requests")).toBe(300_000);
    expect(hint("You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.")).toBe(
      42 * 60_000,
    );
    expect(hint("429 Rate limit reached for gpt-x. Please try again in 6m0s.")).toBe(360_000);
    expect(hint(`429 {"error":{"status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"34s"}]}}`)).toBe(
      34_000,
    );
  });

  test("overload is a short limit; auth failures and other errors are told apart", () => {
    const overload = classifyFailure(failed('529 {"type":"error","error":{"type":"overloaded_error"}}'), now);
    expect(overload).toMatchObject({ kind: "limit", retryAfterMs: OVERLOAD_LIMIT_MS });
    expect(classifyFailure(failed("OAuth refresh failed for anthropic"), now)?.kind).toBe("auth");
    expect(classifyFailure(failed('401 {"type":"authentication_error"}'), now)?.kind).toBe("auth");
    expect(classifyFailure(failed("400 prompt is too long"), now)).toBeUndefined();
    expect(classifyFailure(fauxAssistantMessage("fine"), now)).toBeUndefined();
  });
});
