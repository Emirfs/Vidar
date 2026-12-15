import { describe, expect, test } from "bun:test";
import type { RunEvent } from "@vidar/protocol";
import { editCounts, editDiff, foldTurn, type TurnItem, type TurnRow, toolResults } from "./turnFold.ts";

interface Row extends TurnRow {
  seq: number;
}

let seq = 0;
const at = (second: number) => new Date(Date.UTC(2026, 11, 15, 10, 0, second)).toISOString();
const user = (second: number, text: string): Row => ({ seq: ++seq, role: "user", at: at(second), text });
const answer = (second: number, text: string): Row => ({
  seq: ++seq,
  role: "assistant",
  at: at(second),
  text,
});
const event = (second: number, value: RunEvent): Row => ({
  seq: ++seq,
  role: "event",
  at: at(second),
  event: value,
});
const call = (second: number, callId: string, name = "read"): Row =>
  event(second, { kind: "tool_call", callId, name, input: { path: `${callId}.c` } });
const result = (second: number, callId: string, ok = true): Row =>
  event(second, { kind: "tool_result", callId, ok, output: ok ? "fine" : "Error: no such file" });

/** Folds rows as a thread does: results feed the steps' times but show no row of their own. */
function fold(rows: Row[], busy = false): TurnItem<Row>[] {
  const shown = rows.filter((row) => row.event?.kind !== "tool_result");
  return foldTurn(shown, (row) => row, toolResults(rows), busy);
}

const turnOf = (items: TurnItem<Row>[], position: number) => {
  const item = items[position];
  if (item?.kind !== "turn") throw new Error(`item ${position} is not a turn`);
  return item.turn;
};

describe("foldTurn", () => {
  test("thinking split across model calls makes one fold with the main agent's time summed", () => {
    const items = fold([
      user(0, "Fix the reconnect"),
      event(4, { kind: "thinking", text: "The client stops on disconnect.", ms: 4000 }),
      call(5, "a"),
      result(6, "a"),
      event(14, { kind: "thinking", text: "Restart it on got-ip.", ms: 8000 }),
      event(15, { kind: "thinking", text: "A helper's thought.", ms: 30_000, agent: "scout" }),
      answer(20, "Fixed."),
    ]);
    expect(items.map((item) => item.kind)).toEqual(["item", "turn"]);
    const turn = turnOf(items, 1);
    expect(turn.thoughts.map((thought) => thought.text)).toEqual([
      "The client stops on disconnect.",
      "Restart it on got-ip.",
      "A helper's thought.",
    ]);
    expect(turn.thinkingMs).toBe(12_000);
    expect(turn.rest.map((row) => row.text)).toEqual(["Fixed."]);
    expect(turn.ms).toBe(20_000);
  });

  test("tool calls gather in one fold with their times; text between calls goes in, the final answer stays out", () => {
    const items = fold([
      user(0, "Look"),
      answer(1, "Reading the file first."),
      call(2, "a"),
      result(3, "a"),
      call(4, "b", "grep"),
      result(10, "b"),
      answer(11, "Found it."),
      event(12, {
        kind: "checkpoint",
        checkpointId: "c1",
        turn: 1,
        files: [{ path: "main/mqtt_link.c", change: "modified", added: 9, removed: 3 }],
      }),
    ]);
    const turn = turnOf(items, 1);
    expect(turn.calls).toBe(2);
    expect(
      turn.steps.map((step) => (step.kind === "say" ? step.text : `${step.call.callId}:${step.ms}`)),
    ).toEqual(["Reading the file first.", "a:1000", "b:6000"]);
    expect(turn.toolsMs).toBe(8000);
    expect(turn.rest.map((row) => row.text)).toEqual(["Found it."]);
    expect(turn.checkpoints.map((checkpoint) => checkpoint.files)).toEqual([
      [{ path: "main/mqtt_link.c", change: "modified", added: 9, removed: 3 }],
    ]);
    expect(turn.failed).toBe(false);
  });

  test("a failed call or an error marks the turn failed so its folds open", () => {
    const failedCall = turnOf(
      fold([user(0, "Go"), call(1, "a"), result(2, "a", false), answer(3, "It failed.")]),
      1,
    );
    expect(failedCall.failed).toBe(true);
    const errored = turnOf(
      fold([user(0, "Go"), call(1, "a"), result(2, "a"), { seq: ++seq, role: "error", at: at(3) }]),
      1,
    );
    expect(errored.failed).toBe(true);
    expect(errored.rest.map((row) => row.role)).toEqual(["error"]);
  });

  test("only the last turn of a busy conversation is live, and only while nothing started a turn after it", () => {
    const rows = [user(0, "One"), answer(1, "Done."), user(2, "Two"), call(3, "a")];
    const items = fold(rows, true);
    expect(turnOf(items, 1).live).toBe(false);
    const last = turnOf(items, 3);
    expect(last.live).toBe(true);
    // Still running: no result, so no time for the step or the fold.
    expect(last.steps[0]).toMatchObject({ kind: "call" });
    expect(last.toolsMs).toBeUndefined();
    expect(turnOf(fold(rows, false), 3).live).toBe(false);
    expect(fold([...rows, user(4, "Three")], true).at(-1)?.kind).toBe("item");
  });

  test("a wake starts a turn like the user's message", () => {
    const items = fold([
      event(0, { kind: "wake", trigger: "event", text: "Board rebooted" }),
      answer(1, "Checked it."),
      event(2, { kind: "wake", trigger: "interval", text: "Periodic check" }),
      answer(3, "All fine."),
    ]);
    expect(items.map((item) => item.kind)).toEqual(["item", "turn", "item", "turn"]);
  });
});

describe("editDiff and editCounts", () => {
  test("an exact-text edit shows only the lines that changed", () => {
    const diff = editDiff({
      path: "main/mqtt_link.c",
      old_text: "void on_ip(void) {\n  esp_mqtt_client_reconnect(s_client);\n}\n",
      new_text: "void on_ip(void) {\n  if (s_mqtt_stopped) {\n    esp_mqtt_client_start(s_client);\n  }\n}\n",
    });
    expect(diff).toEqual([
      { sign: "-", text: "  esp_mqtt_client_reconnect(s_client);" },
      { sign: "+", text: "  if (s_mqtt_stopped) {" },
      { sign: "+", text: "    esp_mqtt_client_start(s_client);" },
      { sign: "+", text: "  }" },
    ]);
    expect(editCounts(undefined, diff)).toEqual({ added: 3, removed: 1 });
  });

  test("Claude Code's MultiEdit, anchored ops and a written file", () => {
    expect(editDiff({ file_path: "a.ts", edits: [{ old_string: "x", new_string: "y" }] })).toEqual([
      { sign: "-", text: "x" },
      { sign: "+", text: "y" },
    ]);
    expect(
      editDiff({ path: "a.ts", ops: [{ op: "replace", start: "1#abc", lines: ["one", "two"] }] }),
    ).toEqual([
      { sign: "+", text: "one" },
      { sign: "+", text: "two" },
    ]);
    expect(editDiff({ path: "new.md", content: "# Title\n" })).toEqual([{ sign: "+", text: "# Title" }]);
    expect(editDiff({ path: "a.ts" })).toBeUndefined();
  });

  test("the tool's own counts win over the diff's", () => {
    expect(editCounts("Edited main/mqtt_link.c (-3 +9 lines)\n12#ab| …", [{ sign: "+", text: "x" }])).toEqual(
      {
        added: 9,
        removed: 3,
      },
    );
  });
});
