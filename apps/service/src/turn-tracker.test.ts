import { expect, test } from "bun:test";
import { answerLine, TurnTracker } from "./turn-tracker.ts";

test("an answer's line drops markdown and cuts long text at 140 characters", () => {
  expect(answerLine("- **One** `two`\n- [three](https://x)\n\n```ts\ncode\n```")).toBe("One two three code");
  const long = answerLine("word ".repeat(60));
  expect(long).toHaveLength(140);
  expect(long.endsWith("…")).toBe(true);
  expect(answerLine("  \n ")).toBe("");
});

test("a last answer from before the start is read once; a new answer replaces it", () => {
  const turns = new TurnTracker();
  let reads = 0;
  const stored = () => {
    reads++;
    return { text: "Old answer", at: "2026-01-01T00:00:00.000Z" };
  };
  expect(turns.lastAnswer("c", stored)?.text).toBe("Old answer");
  expect(turns.lastAnswer("c", stored)?.text).toBe("Old answer");
  expect(reads).toBe(1);
  expect(turns.answer("c", "", "2026-01-01T00:01:00.000Z")).toBe(false);
  expect(turns.answer("c", "New", "2026-01-01T00:01:00.000Z")).toBe(true);
  expect(turns.lastAnswer("c", stored)).toEqual({ text: "New", at: "2026-01-01T00:01:00.000Z" });
});

test("a turn starts with the first busy status, keeps its start while waiting, and ends at rest", () => {
  const turns = new TurnTracker();
  expect(
    turns.event("c", { kind: "tool_call", callId: "1", name: "bash", input: {} }, "2026-01-01T00:00:00.000Z"),
  ).toBe(false);
  expect(turns.status("c", "working", "2026-01-01T00:00:00.000Z")).toBe(true);
  expect(turns.status("c", "waiting", "2026-01-01T00:00:05.000Z")).toBe(false);
  expect(turns.turn("c")?.startedAt).toBe("2026-01-01T00:00:00.000Z");
  turns.event(
    "c",
    { kind: "tool_call", callId: "1", name: "bash", input: { command: "ls" } },
    "2026-01-01T00:00:06.000Z",
  );
  turns.event("c", { kind: "tool_result", callId: "1", ok: true, output: "" }, "2026-01-01T00:00:08.500Z");
  expect(turns.turn("c")?.steps).toEqual([
    { name: "bash", input: "ls", at: "2026-01-01T00:00:06.000Z", ok: true, ms: 2500 },
  ]);
  expect(turns.status("c", "idle", "2026-01-01T00:00:09.000Z")).toBe(true);
  expect(turns.turn("c")).toBeUndefined();
});
