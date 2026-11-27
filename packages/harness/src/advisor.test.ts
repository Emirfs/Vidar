import { expect, test } from "bun:test";
import type { AssistantMessage, CallRequest, Llm, Message } from "@cockpit/llm";
import { eventsFor, scriptedAnswer, toolCallBlock } from "@cockpit/llm/testing";
import { ADVISOR_SYSTEM_PROMPT, advise } from "./advisor.ts";

/** An `Llm` whose one call answers `answer` (or throws it), recording the request. */
function fakeLlm(answer: AssistantMessage | Error) {
  const requests: CallRequest[] = [];
  const unsupported = (): never => {
    throw new Error("not used by the advisor");
  };
  const llm: Llm = {
    providers: () => [],
    accounts: () => [],
    models: async () => [],
    addApiKey: unsupported,
    addLocal: unsupported,
    login: unsupported,
    remove: unsupported,
    reorder: unsupported,
    rename: unsupported,
    setRotation: unsupported,
    rotation: () => "failover",
    setFallbackModel: unsupported,
    fallbackModel: () => undefined,
    price: () => undefined,
    call(request) {
      requests.push(request);
      if (answer instanceof Error) throw answer;
      return {
        events: (async function* () {
          yield* eventsFor(answer);
        })(),
        result: async () => answer,
        account: () => undefined,
      };
    },
  };
  return { llm, requests };
}

const write = toolCallBlock("write", { path: "notes.txt", content: "hello" }, { id: "w1" });
const messages: Message[] = [
  { role: "user", content: "Add a notes file.", timestamp: 1 },
  scriptedAnswer([write]),
];

const run = (llm: Llm) =>
  advise({
    llm,
    model: "faux/advisor-1",
    sessionId: "run-1",
    messages,
    calls: [write],
    signal: new AbortController().signal,
  });

test("reads fenced JSON and sends one tool-less call to the advisor model", async () => {
  const { llm, requests } = fakeLlm(
    scriptedAnswer(
      'Here you go:\n```json\n{"advice": [{"level": "blocker", "text": "Overwrites notes.", "callId": "w1"}]}\n```',
    ),
  );
  expect(await run(llm)).toEqual({
    advice: [{ level: "blocker", text: "Overwrites notes.", callId: "w1" }],
  });
  expect(requests).toHaveLength(1);
  const [request] = requests as [CallRequest];
  expect(request.model).toBe("faux/advisor-1");
  expect(request.sessionId).toBe("run-1");
  expect(request.context.tools).toBeUndefined();
  expect(request.context.systemPrompt).toBe(ADVISOR_SYSTEM_PROMPT);
  const brief = request.context.messages[0]?.content;
  expect(brief).toContain("Add a notes file.");
  expect(brief).toContain("id w1: write");
});

test("drops invalid entries and callIds of calls that are not pending", async () => {
  const { llm } = fakeLlm(
    scriptedAnswer(
      JSON.stringify({
        advice: [
          { level: "panic", text: "Unknown level." },
          { level: "concern", text: "   " },
          "not an object",
          { level: "concern", text: "About another call.", callId: "x9" },
          { level: "nit", text: "x".repeat(800) },
        ],
      }),
    ),
  );
  const { advice, error } = await run(llm);
  expect(error).toBeUndefined();
  expect(advice.map((a) => a.level)).toEqual(["concern", "nit"]);
  expect(advice[0]).toEqual({ level: "concern", text: "About another call." });
  expect(advice[1]?.text.length).toBe(800);
});

test("a failed call, a throwing call or garbage text is no advice, with the reason", async () => {
  const failed = scriptedAnswer([], { stopReason: "error", errorMessage: "Overloaded." });
  expect(await run(fakeLlm(failed).llm)).toEqual({ advice: [], error: "Overloaded." });
  expect(await run(fakeLlm(new Error("network down")).llm)).toEqual({ advice: [], error: "network down" });
  expect(await run(fakeLlm(scriptedAnswer("Looks good to me {not json}")).llm)).toEqual({
    advice: [],
    error: "its answer was not the JSON asked for",
  });
  // "Nothing to say" is a valid answer, not a failure.
  expect(await run(fakeLlm(scriptedAnswer('{"advice": []}')).llm)).toEqual({ advice: [] });
});
