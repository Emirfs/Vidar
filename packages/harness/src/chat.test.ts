import { expect, test } from "bun:test";
import type { Account, CallRequest, Llm, ModelCall } from "@cockpit/llm";
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  fauxAssistantMessage,
} from "@earendil-works/pi-ai";
import { chatTurn } from "./chat.ts";

const oauthAccount: Account = {
  id: "acc-1",
  provider: "faux",
  label: "Plan",
  kind: "oauth",
  order: 0,
  createdAt: "2026-11-20T00:00:00.000Z",
};

/** An `Llm` whose one call streams `deltas`, then resolves with `result` (or never, to test stop). */
function fakeLlm(deltas: string[], result: AssistantMessage | "never") {
  const requests: CallRequest[] = [];
  const unsupported = (): never => {
    throw new Error("not used by chats");
  };
  const llm: Llm = {
    providers: () => [],
    accounts: () => [oauthAccount],
    models: async () => [],
    addApiKey: unsupported,
    addLocal: unsupported,
    login: unsupported,
    remove: unsupported,
    reorder: unsupported,
    setRotation: unsupported,
    rotation: () => "failover",
    price: () => undefined,
    call(request): ModelCall {
      requests.push(request);
      const partial = fauxAssistantMessage("");
      const events = (async function* (): AsyncGenerator<AssistantMessageEvent> {
        for (const delta of deltas) yield { type: "text_delta", contentIndex: 0, delta, partial };
      })();
      return {
        events,
        result: () =>
          result === "never" ? new Promise<AssistantMessage>(() => {}) : Promise.resolve(result),
        account: () => oauthAccount,
      };
    },
  };
  return { llm, requests };
}

test("a turn sends the whole conversation, streams the answer and returns it for replay", async () => {
  const answer = fauxAssistantMessage("Hello there");
  answer.usage = { ...answer.usage, input: 12, output: 3, cost: { ...answer.usage.cost, total: 0.002 } };
  const { llm, requests } = fakeLlm(["Hello", " there"], answer);
  const earlier = fauxAssistantMessage("Earlier answer");
  const deltas: string[] = [];

  const result = await chatTurn({
    llm,
    model: "faux/model",
    history: [
      { role: "user", text: "first", at: "2026-11-20T10:00:00.000Z" },
      { role: "assistant", text: "Earlier answer", at: "2026-11-20T10:00:01.000Z", payload: earlier },
      { role: "assistant", text: "Stopped half", at: "2026-11-20T10:00:02.000Z" },
      { role: "user", text: "second", at: "2026-11-20T10:00:03.000Z" },
    ],
    sessionId: "chat-1",
    signal: new AbortController().signal,
    onDelta: (text) => deltas.push(text),
  });

  const messages = requests[0]?.context.messages ?? [];
  expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "assistant", "user"]);
  // A stored provider message goes back unchanged; a stopped answer goes back as plain text.
  expect(messages[2]).toMatchObject({
    content: [{ type: "text", text: "Stopped half" }],
    stopReason: "stop",
  });
  expect(messages[1]).toBe(earlier);
  expect(requests[0]?.context.tools).toBeUndefined();
  expect(deltas.join("")).toBe("Hello there");
  expect(result).toMatchObject({
    outcome: "ok",
    text: "Hello there",
    usage: { inputTokens: 12, outputTokens: 3, costUsd: 0.002, costIsEstimate: true },
  });
  expect(result.payload).toBe(answer);
});

test("stopping keeps the part already written", async () => {
  const { llm } = fakeLlm(["Half an ", "answer"], "never");
  const abort = new AbortController();
  let written = "";
  const turn = chatTurn({
    llm,
    model: "faux/model",
    history: [{ role: "user", text: "go", at: "2026-11-20T10:00:00.000Z" }],
    sessionId: "chat-1",
    signal: abort.signal,
    onDelta: (text) => {
      written += text;
      if (written === "Half an answer") abort.abort();
    },
  });
  expect(await turn).toEqual({ outcome: "aborted", text: "Half an answer", notes: [] });
});
