import { expect, test } from "bun:test";
import type { RunEvent } from "@vidar/protocol";
import { buildFlow, type FlowEntry } from "./WorkflowPanel.tsx";

test("a code-mode program's calls show in the Flow panel under the plan step, each with its result and approval", () => {
  const step = "Count the lines";
  const events: RunEvent[] = [
    { kind: "message", role: "user", text: "Count the lines" },
    { kind: "tool_call", callId: "r1", name: "run_code", input: { code: "…" }, step },
    { kind: "tool_call", callId: "r1.1", name: "read", input: { path: "a.txt" }, step },
    { kind: "tool_result", callId: "r1.1", ok: true, output: "alpha" },
    { kind: "tool_call", callId: "r1.2", name: "write", input: { path: "n.txt", content: "1" }, step },
    { kind: "approval", approvalId: "r1.2", tool: "write", summary: "write n.txt", input: {} },
    { kind: "approval_resolved", approvalId: "r1.2", allowed: false },
    { kind: "tool_result", callId: "r1.2", ok: false, output: "The user denied this action." },
    { kind: "tool_result", callId: "r1", ok: true, output: "lines 1" },
  ];
  const entries: FlowEntry[] = events.map((event, seq) => ({
    seq,
    at: `2026-12-18T10:00:0${seq}.000Z`,
    event,
  }));
  const flow = buildFlow(entries);
  expect(
    flow.calls.map((call) => [
      call.call.callId,
      call.call.name,
      call.step,
      call.result?.ok,
      call.approval?.resolved,
    ]),
  ).toEqual([
    ["r1", "run_code", step, true, undefined],
    ["r1.1", "read", step, true, undefined],
    ["r1.2", "write", step, false, true],
  ]);
});
