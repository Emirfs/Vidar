import { expect, test } from "bun:test";
import type { RunEvent } from "@vidar/protocol";
import { conversationChanges } from "./changes.ts";

const at = (minute: number) => `2026-12-15T10:${String(minute).padStart(2, "0")}:00.000Z`;

function edit(id: string, minute: number, input: Record<string, unknown>, ok = true) {
  return [
    { at: at(minute), event: { kind: "tool_call", callId: id, name: "edit", input } as RunEvent },
    { at: at(minute), event: { kind: "tool_result", callId: id, ok, output: "Edited" } as RunEvent },
  ];
}

const checkpoint = (id: string, files: Extract<RunEvent, { kind: "checkpoint" }>["files"]) => ({
  at: at(59),
  event: { kind: "checkpoint", checkpointId: id, turn: 1, files } as RunEvent,
});

test("an absolute edit path meets the checkpoint's relative one, and the checkpoint's counts win", () => {
  const files = conversationChanges(
    [
      ...edit("a", 1, { path: "C:\\work\\main\\link.c", old_text: "x\ny\nz", new_text: "x\nY\nz" }),
      checkpoint("c1", [{ path: "main/link.c", change: "modified", added: 9, removed: 3 }]),
    ],
    "C:\\work",
  );
  expect(files).toEqual([
    {
      path: "main/link.c",
      added: 9,
      removed: 3,
      hunks: [
        {
          at: at(1),
          lines: [
            { sign: " ", text: "x" },
            { sign: "-", text: "y" },
            { sign: "+", text: "Y" },
            { sign: " ", text: "z" },
          ],
        },
      ],
    },
  ]);
});

test("an undone turn's files leave the list; a failed edit never joins it", () => {
  const files = conversationChanges(
    [
      ...edit("a", 1, { path: "one.ts", old_text: "a", new_text: "b" }),
      checkpoint("c1", [{ path: "one.ts", change: "modified" }]),
      ...edit("b", 2, { path: "two.ts", old_text: "a", new_text: "b" }),
      ...edit("c", 3, { path: "three.ts", old_text: "a", new_text: "b" }, false),
      checkpoint("c2", [{ path: "two.ts", change: "modified" }]),
      { at: at(4), event: { kind: "checkpoint_undone", checkpointId: "c2" } as RunEvent },
    ],
    "/work",
  );
  expect(files.map((file) => [file.path, file.added, file.removed])).toEqual([["one.ts", 1, 1]]);
});

test("the turn in progress counts before its checkpoint, the last changed file first", () => {
  const files = conversationChanges(
    [
      ...edit("a", 1, { path: "old.ts", old_text: "a", new_text: "b" }),
      checkpoint("c1", [{ path: "old.ts", change: "modified", added: 1, removed: 1 }]),
      ...edit("b", 5, { file_path: "/work/new.ts", content: "one\ntwo\n" }),
    ],
    "/work",
  );
  expect(files.map((file) => [file.path, file.added, file.removed])).toEqual([
    ["new.ts", 2, 0],
    ["old.ts", 1, 1],
  ]);
});
