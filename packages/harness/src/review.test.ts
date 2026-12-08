import { expect, test } from "bun:test";
import type { AssistantMessage, CallRequest, Llm } from "@vidar/llm";
import { scriptedAnswer } from "@vidar/llm/testing";
import { parseGaps, REVIEW_SYSTEM_PROMPT, reviewBrief, reviewCompletion } from "./review.ts";

function fakeLlm(answer: AssistantMessage | Error) {
  const requests: CallRequest[] = [];
  const llm = {
    call(request: CallRequest) {
      requests.push(request);
      const result = answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      return { events: (async function* () {})(), result: () => result, account: () => undefined };
    },
  } as unknown as Llm;
  return { llm, requests };
}

const plan = [
  { text: "Dialog fits the phone", status: "done" as const, surfaces: ["phone"], proof: "picture at 375 px" },
  { text: "Turkish text", status: "untried" as const, reason: "no window" },
];

test("the brief holds the owner's words, every step with its proof or reason, and the files", () => {
  const brief = reviewBrief({ asks: ["Fix it everywhere", "and on the phone"], plan, changed: ["a.tsx"] });
  expect(brief).toContain("### 1\nFix it everywhere");
  expect(brief).toContain("### 2\nand on the phone");
  expect(brief).toContain("1. [done] Dialog fits the phone\n   surfaces: phone\n   proof: picture at 375 px");
  expect(brief).toContain("2. [untried] Turkish text\n   reason: no window");
  expect(brief).toContain("- a.tsx");
});

test("gaps are read out of fences and prose; unknown kinds, empty text and unknown steps are dropped", () => {
  const text = [
    "Here you go:",
    "```json",
    JSON.stringify({
      gaps: [
        { kind: "missing", text: "Settings page too" },
        { kind: "place", text: " The board " },
        { kind: "unproven", step: 1, text: "Only a desktop picture" },
        { kind: "unproven", step: 9, text: "No such step" },
        { kind: "unproven", text: "No step at all" },
        { kind: "nice", text: "unknown" },
        { kind: "missing", text: "" },
      ],
    }),
    "```",
  ].join("\n");
  expect(parseGaps(text, 2)).toEqual([
    { kind: "missing", text: "Settings page too" },
    { kind: "place", text: "The board" },
    { kind: "unproven", step: 1, text: "Only a desktop picture" },
  ]);
  expect(parseGaps("No JSON here.", 2)).toBeUndefined();
  expect(parseGaps('{"gaps": []}', 2)).toEqual([]);
});

test("the review asks the model once with its own prompt and returns the gaps", async () => {
  const { llm, requests } = fakeLlm(scriptedAnswer('{"gaps": [{"kind": "missing", "text": "Board page"}]}'));
  const result = await reviewCompletion({
    llm,
    model: "faux/reviewer",
    sessionId: "chat-1",
    asks: ["Fix the dialog on every page"],
    plan,
    changed: [],
    signal: new AbortController().signal,
  });
  expect(result).toEqual({ gaps: [{ kind: "missing", text: "Board page" }] });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.model).toBe("faux/reviewer");
  expect(requests[0]?.context.systemPrompt).toBe(REVIEW_SYSTEM_PROMPT);
  expect(requests[0]?.context.tools).toBeUndefined();
});

test("a garbled answer or a failed call is no gaps with the reason, never a throw", async () => {
  const request = {
    model: "faux/r",
    sessionId: "s",
    asks: ["x"],
    plan,
    changed: [],
    signal: new AbortController().signal,
  };
  expect(
    await reviewCompletion({ ...request, llm: fakeLlm(scriptedAnswer("Looks good to me.")).llm }),
  ).toEqual({
    gaps: [],
    error: "its answer was not the JSON asked for",
  });
  expect(await reviewCompletion({ ...request, llm: fakeLlm(new Error("no account")).llm })).toEqual({
    gaps: [],
    error: "no account",
  });
});
