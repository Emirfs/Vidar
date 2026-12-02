import { expect, test } from "bun:test";
import type { Message } from "@vidar/llm";
import {
  contextGetTool,
  memoryArchive,
  missingTerms,
  PRUNE_MIN_SAVED_CHARS,
  PRUNE_PROTECT_CHARS,
  pruneToolResults,
  unsupportedTerms,
  userWords,
} from "./archive.ts";
import { compactedMessages } from "./compaction.ts";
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

test("paths and ids a summary names that the conversation never had are caught", () => {
  const source: Message[] = [
    { role: "user", content: "Fix packages/harness/src/engine.ts for ABC-12", timestamp: 0 },
    result("read", "apps/service/src/db.ts:40 is where it fails"),
  ];
  const summary =
    "Fixed packages/harness/src/engine.ts (ABC-12) and apps/service/src/db.ts:40; also changed apps/service/src/chats.ts for ABC-13.";
  expect(unsupportedTerms(source, summary)).toEqual(["apps/service/src/chats.ts", "ABC-13"]);
});

test("terms the summary forgot and the user's own words are kept", () => {
  const older: Message[] = [
    { role: "user", content: "Fix packages/harness/src/engine.ts:872 for ABC-12", timestamp: 0 },
    result("read", "apps/other.ts is only in tool output"),
  ];
  expect(missingTerms(older, "Fixed ABC-12.")).toEqual(["packages/harness/src/engine.ts:872"]);
  expect(userWords(older)).toEqual(["Fix packages/harness/src/engine.ts:872 for ABC-12"]);
});

test("a compacted conversation says which named terms may be wrong and how many user messages are archived only", () => {
  const older: Message[] = [
    { role: "user", content: "First ask.", timestamp: 0 },
    { role: "user", content: "x".repeat(7_000), timestamp: 0 },
    { role: "user", content: "Last ask.", timestamp: 0 },
  ];
  const [first] = compactedMessages("## Goal\nShip.", older, [], undefined, undefined, {
    archiveId: "abc",
    unsupported: ["apps/made/up.ts"],
    userWords: userWords(older),
  });
  const text = typeof first?.content === "string" ? first.content : "";
  expect(text).toContain("search the archive with context_get");
  expect(text).toContain(
    "found nowhere in the archived part, so possibly wrong (check before relying on them):\napps/made/up.ts",
  );
  expect(text).toContain(
    "The user's latest message in that part, word for word (2 earlier ones are only in the archive):",
  );
});
