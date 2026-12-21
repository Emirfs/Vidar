import { expect, test } from "bun:test";
import type { AssistantMessage, CallRequest, Context, Llm } from "@vidar/llm";
import { scriptedAnswer } from "@vidar/llm/testing";
import { parseGaps, REVIEW_INSTRUCTIONS, REVIEW_SIDE_TURN, reviewBrief, reviewCompletion } from "./review.ts";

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

/** The conversation the review is a side turn on. */
const chat: Context = {
  systemPrompt: "You are Vidar's assistant.",
  messages: [
    { role: "user", content: "Fix the dialog on every page", timestamp: 1 },
    scriptedAnswer("Done."),
  ],
  tools: [{ name: "read", description: "Read a file.", parameters: { type: "object", properties: {} } }],
  thinking: "medium",
};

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

test("the review is the conversation's own request with one more user message, and returns the gaps", async () => {
  const { llm, requests } = fakeLlm(scriptedAnswer('{"gaps": [{"kind": "missing", "text": "Board page"}]}'));
  const result = await reviewCompletion({
    llm,
    model: "faux/reviewer",
    sessionId: "chat-1",
    accountId: "acc-1",
    chat,
    asks: ["Fix the dialog on every page"],
    plan,
    changed: [],
    signal: new AbortController().signal,
  });
  expect(result).toEqual({ gaps: [{ kind: "missing", text: "Board page" }] });
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request?.model).toBe("faux/reviewer");
  expect(request?.accountId).toBe("acc-1");
  const { messages, ...head } = request?.context ?? { messages: [] };
  const { messages: before, ...chatHead } = chat;
  expect(head).toEqual(chatHead);
  expect(messages.slice(0, before.length)).toEqual(before);
  expect(messages).toHaveLength(before.length + 1);
  expect(String(messages.at(-1)?.content)).toStartWith(
    `${REVIEW_SIDE_TURN}\n${REVIEW_INSTRUCTIONS}\n\n## The owner's messages`,
  );
});

test("a reviewer on another model gets the brief alone, under the instructions, and writes no cache", async () => {
  const { llm, requests } = fakeLlm(scriptedAnswer('{"gaps": []}'));
  const result = await reviewCompletion({
    llm,
    model: "faux/other-reviewer",
    sessionId: "chat-1",
    asks: ["Fix the dialog on every page"],
    plan,
    changed: [],
    signal: new AbortController().signal,
  });
  expect(result).toEqual({ gaps: [] });
  const context = requests[0]?.context;
  expect(context?.systemPrompt).toBe(REVIEW_INSTRUCTIONS);
  expect(context?.tools).toBeUndefined();
  expect(context?.cacheLifetime).toBe("none");
  expect(context?.cacheKey).toBe("chat-1:review");
  expect(context?.messages).toHaveLength(1);
  expect(String(context?.messages[0]?.content)).toStartWith("## The owner's messages");
  expect(JSON.stringify(context)).not.toContain("Done.");
});

test("a garbled answer or a failed call is no gaps with the reason, never a throw", async () => {
  const request = {
    model: "faux/r",
    sessionId: "s",
    chat,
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
