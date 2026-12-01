import { expect, test } from "bun:test";
import type { Message } from "@cockpit/llm";
import { contextGetTool, memoryArchive, missingTerms, pruneToolResults, userWords } from "./archive.ts";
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

test("large old tool results are archived behind a stub that context_get resolves word for word", async () => {
  const archive = memoryArchive();
  const big = `first line\n${"x".repeat(3_000)}`;
  const messages: Message[] = [
    { role: "user", content: "read it", timestamp: 0 },
    result("read", big),
    result("grep", "small"),
    result("read", big),
  ];
  const pruned = pruneToolResults(messages, 3, archive, "s1");
  expect(pruned?.count).toBe(1);
  const stub = pruned?.messages[1];
  const stubText =
    stub?.role === "toolResult" && stub.content[0]?.type === "text" ? stub.content[0].text : "";
  expect(stubText).toContain("It began: first line");
  // The newest result, past the cut, stays.
  expect(pruned?.messages[3]).toEqual(messages[3] as Message);
  const ref = /ctx:[0-9a-f]+#0/.exec(stubText)?.[0] ?? "";
  const tool = contextGetTool(archive);
  const back = await (await tool.prepare({ ref }, context)).run();
  expect(back).toEqual({ ok: true, output: big });
});

test("terms the summary forgot and the user's own words are kept", () => {
  const older: Message[] = [
    { role: "user", content: "Fix packages/harness/src/engine.ts:872 for ABC-12", timestamp: 0 },
    result("read", "apps/other.ts is only in tool output"),
  ];
  expect(missingTerms(older, "Fixed ABC-12.")).toEqual(["packages/harness/src/engine.ts:872"]);
  expect(userWords(older)).toEqual(["Fix packages/harness/src/engine.ts:872 for ABC-12"]);
});
