import { expect, test } from "bun:test";
import type { Message } from "@vidar/llm";
import {
  contextGetTool,
  memoryArchive,
  missingTerms,
  PRUNE_MIN_SAVED_CHARS,
  PRUNE_PROTECT_CHARS,
  pruneToolResults,
  userWords,
} from "./archive.ts";
import type { ToolContext } from "./tools.ts";

const context = {
  root: "/",
  signal: new AbortController().signal,
  beforeWrite: async () => {},
} as ToolContext;
const result = (name: string, text: string): Message => ({
  role: "toolResult",
  toolCallId: name,
  toolName: name,
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 0,
});

const answer = (text: string): Message =>
  ({
    role: "assistant",
    content: [{ type: "text", text }],
    timestamp: 0,
  }) as unknown as Message;

test("large old tool results are archived behind a stub that context_get resolves word for word", async () => {
  const archive = memoryArchive();
  const big = `first line\n${"x".repeat(PRUNE_MIN_SAVED_CHARS)}`;
  const recent = "y".repeat(PRUNE_PROTECT_CHARS);
  const messages: Message[] = [
    { role: "user", content: "read it", timestamp: 0 },
    result("read", big),
    result("load_tools", big),
    result("grep", "small"),
    result("read", recent),
    answer("next"),
    result("read", big),
  ];
  const pruned = pruneToolResults(messages, archive, "s1");
  expect(pruned?.count).toBe(1);
  const stub = pruned?.messages[1];
  const stubText =
    stub?.role === "toolResult" && stub.content[0]?.type === "text" ? stub.content[0].text : "";
  expect(stubText).toContain("It began: first line");
  // Instructions, the newest output and the results the model has not read yet stay whole.
  for (const index of [2, 4, 6]) expect(pruned?.messages[index]).toEqual(messages[index] as Message);
  const ref = /ctx:[0-9a-f]+#0/.exec(stubText)?.[0] ?? "";
  const tool = contextGetTool(archive);
  const back = await (await tool.prepare({ ref }, context)).run();
  // context_get shows one page of a long part and says how to get the rest.
  expect(back.ok).toBe(true);
  expect(back.output.startsWith(big.slice(0, 20_000))).toBe(true);
});

test("archiving that frees too little leaves the conversation, and its prompt cache, alone", () => {
  const messages: Message[] = [
    { role: "user", content: "read it", timestamp: 0 },
    result("read", "x".repeat(PRUNE_MIN_SAVED_CHARS / 2)),
    result("read", "y".repeat(PRUNE_PROTECT_CHARS)),
    answer("next"),
  ];
  expect(pruneToolResults(messages, memoryArchive(), "s1")).toBeUndefined();
});

test("terms the summary forgot and the user's own words are kept", () => {
  const older: Message[] = [
    { role: "user", content: "Fix packages/harness/src/engine.ts:872 for ABC-12", timestamp: 0 },
    result("read", "apps/other.ts is only in tool output"),
  ];
  expect(missingTerms(older, "Fixed ABC-12.")).toEqual(["packages/harness/src/engine.ts:872"]);
  expect(userWords(older)).toEqual(["Fix packages/harness/src/engine.ts:872 for ABC-12"]);
});
