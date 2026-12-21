import { expect, test } from "bun:test";
import type { Message } from "@vidar/llm";
import {
  contextGetTool,
  memoryArchive,
  missingTerms,
  PRUNE_MIN_SAVED_CHARS,
  PRUNE_PROTECT_CHARS,
  pruneStaleResults,
  pruneToolResults,
  unsupportedTerms,
  userWords,
} from "./archive.ts";
import { compactedMessages, estimateConversationTokens } from "./compaction.ts";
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

const callOf = (name: string, args: Record<string, unknown>, id: string): Message =>
  ({
    role: "assistant",
    content: [{ type: "toolCall", id, name, arguments: args }],
    timestamp: 0,
  }) as unknown as Message;
const resultOf = (name: string, id: string, text: string): Message => ({
  role: "toolResult",
  toolCallId: id,
  toolName: name,
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 0,
});
const textAt = (messages: readonly Message[], index: number): string => {
  const message = messages[index];
  return message?.role === "toolResult" && message.content[0]?.type === "text" ? message.content[0].text : "";
};
/** read a.ts → edit → read a.ts again, with `between` after the edit: the first read is superseded. */
const rereadConversation = (between: Message[] = []): Message[] => [
  { role: "user", content: "fix a.ts", timestamp: 0 },
  callOf("read", { path: "a.ts" }, "r1"),
  resultOf("read", "r1", `[a.ts · 40 lines]\n${"old line\n".repeat(400)}`),
  callOf("edit", { path: "a.ts" }, "e1"),
  resultOf("edit", "e1", "Edited a.ts."),
  ...between,
  callOf("read", { path: "./a.ts" }, "r2"),
  resultOf("read", "r2", `[a.ts · 40 lines]\n${"new line\n".repeat(400)}`),
];

test("a read superseded by a newer read of the same file becomes a stub while the suffix is short", async () => {
  const archive = memoryArchive();
  const messages = rereadConversation();
  const pruned = pruneStaleResults(messages, archive, "s1", false);
  expect(pruned?.pruned.map(({ index }) => index)).toEqual([2]);
  const stub = textAt(pruned?.messages ?? [], 2);
  expect(stub).toStartWith("[Pruned: superseded by the later read result of call r2.");
  // Everything before the stub stays the very same, so the provider still reads that prefix from its cache.
  for (const index of [0, 1, 3, 4, 5, 6]) expect(pruned?.messages[index]).toBe(messages[index] as Message);
  const ref = /ctx:[0-9a-f]+#0/.exec(stub)?.[0] ?? "";
  const back = await (await contextGetTool(archive).prepare({ ref }, context)).run();
  expect(back.output).toBe(textAt(messages, 2));
  // A stub is never pruned again: the next call's request starts with the same bytes.
  expect(pruneStaleResults(pruned?.messages ?? [], archive, "s1", false)).toBeUndefined();
});

test("while the cache is warm a superseded read behind a long suffix stays, and an expired cache lets it go", () => {
  const long = [callOf("grep", { pattern: "x" }, "g1"), resultOf("grep", "g1", "match\n".repeat(6_000))];
  const messages = rereadConversation(long);
  expect(pruneStaleResults(messages, memoryArchive(), "s1", false)).toBeUndefined();
  expect(pruneStaleResults(messages, memoryArchive(), "s1", true)?.pruned.map(({ index }) => index)).toEqual([
    2,
  ]);
});

test("while the cache is warm a superseded read beyond the provider's lookback stays", () => {
  const steps = Array.from({ length: 8 }, (_, n) => [
    callOf("glob", { pattern: `*.${n}` }, `g${n}`),
    resultOf("glob", `g${n}`, "No files match."),
  ]).flat();
  const messages = rereadConversation(steps);
  expect(pruneStaleResults(messages, memoryArchive(), "s1", false)).toBeUndefined();
  expect(pruneStaleResults(messages, memoryArchive(), "s1", true)?.pruned).toHaveLength(1);
});

test("load_tools results are never pruned, even repeated and with the cache expired", () => {
  const tools = `Loaded the jira group:\n${"tool description\n".repeat(200)}`;
  const messages: Message[] = [
    ...rereadConversation(),
    callOf("load_tools", { group: "jira" }, "l1"),
    resultOf("load_tools", "l1", tools),
    callOf("load_tools", { group: "jira" }, "l2"),
    resultOf("load_tools", "l2", tools),
  ];
  const pruned = pruneStaleResults(messages, memoryArchive(), "s1", true);
  expect(pruned?.pruned.map(({ index }) => index)).toEqual([2]);
  for (const index of [8, 10]) expect(pruned?.messages[index]).toBe(messages[index] as Message);
});

test("a repeat the re-read guard missed points at the earlier copy, and the prompt estimate drops by what went", () => {
  const found = `src/a.ts:1: match\n${"src/b.ts:2: match\n".repeat(100)}`;
  const messages: Message[] = [
    { role: "user", content: "find it", timestamp: 0 },
    callOf("grep", { pattern: "match" }, "g1"),
    resultOf("grep", "g1", found),
    callOf("grep", { pattern: "match", path: "." }, "g2"),
    resultOf("grep", "g2", found),
  ];
  const pruned = pruneStaleResults(messages, memoryArchive(), "s1", false);
  expect(textAt(pruned?.messages ?? [], 4)).toStartWith(
    "[Pruned: the same text as the grep result of call g1, which is still in this conversation.",
  );
  expect(textAt(pruned?.messages ?? [], 2)).toBe(found);
  const freed = pruned?.pruned.reduce((sum, { tokens }) => sum + tokens, 0) ?? 0;
  expect(freed).toBeGreaterThan(found.length / 4 - 100);
  expect(estimateConversationTokens(pruned?.messages ?? [])).toBe(
    estimateConversationTokens(messages) - freed,
  );
});

test("an older screenshot of the same page goes for the newer one, its picture counted at its size", () => {
  // A PNG's signature and header for a 1280×800 picture: 1,366 tokens by area.
  const header = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 5, 0, 0, 0, 3,
    32,
  ]);
  const picture = Buffer.concat([header, Buffer.alloc(30_000)]).toString("base64");
  const shot = (id: string, page: string): Message => ({
    role: "toolResult",
    toolCallId: id,
    toolName: "ui_screenshot",
    content: [
      { type: "text", text: `Page: ${page} — App` },
      { type: "image", data: picture, mimeType: "image/png" },
    ],
    isError: false,
    timestamp: 0,
  });
  const messages: Message[] = [
    { role: "user", content: "fix the header", timestamp: 0 },
    callOf("ui_screenshot", {}, "s1"),
    shot("s1", "http://localhost:5173/"),
    callOf("ui_screenshot", {}, "s2"),
    shot("s2", "http://localhost:5173/settings"),
    callOf("ui_screenshot", {}, "s3"),
    shot("s3", "http://localhost:5173/"),
  ];
  const pruned = pruneStaleResults(messages, memoryArchive(), "s1", false);
  // The settings page is another target: its picture stays.
  expect(pruned?.pruned.map(({ index }) => index)).toEqual([2]);
  expect(textAt(pruned?.messages ?? [], 2)).toStartWith(
    "[Pruned: superseded by the later ui_screenshot result of call s3.",
  );
  // The picture by its area, less the stub's few words: not the seven characters of "[image]".
  expect(pruned?.pruned[0]?.tokens).toBeGreaterThan(1_300);
});
