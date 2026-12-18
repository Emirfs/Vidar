import { afterEach, describe, expect, test } from "bun:test";
import type { DecisionBackend, DecisionRequest } from "@vidar/llm";
import {
  type DecisionLayer,
  PART_CHARS,
  partsOf,
  ShadowDecisions,
  type ShadowRecord,
  setDecisionLayer,
} from "./decisions.ts";
import { decisionReport, parseRecords } from "./decisions-report.ts";

afterEach(() => setDecisionLayer(undefined));

/** A layer whose one model backend answers `answer` and remembers what it was asked. */
function layer(answer: (request: DecisionRequest) => { answer: string; probability: number } | undefined) {
  const records: ShadowRecord[] = [];
  const asked: DecisionRequest[] = [];
  const model: DecisionBackend = {
    name: "decisions:test",
    decide: async (request) => {
      asked.push(request);
      return answer(request);
    },
  };
  const on: DecisionLayer = { backends: () => [model], record: (entry) => records.push(entry) };
  setDecisionLayer(() => on);
  return { records, asked };
}

const decisions = (records: ShadowRecord[]) =>
  records.filter(
    (record): record is Extract<ShadowRecord, { kind: "decision" }> => record.kind === "decision",
  );
const context = { cwd: "/work", intent: "Run the tests.", task: "Fix the build" };

describe("shadow decisions", () => {
  test("off: nothing is asked and nothing recorded", async () => {
    const shadow = new ShadowDecisions("s1");
    expect(shadow.on).toBe(false);
    shadow.command("c1", "make", "unknown", context);
    shadow.output("a1", "x\n".repeat(5_000), context);
    await shadow.settled();
  });

  test("a command the rules cannot place is asked about, and the owner's approval is kept beside it", async () => {
    const { records, asked } = layer(() => ({ answer: "risky", probability: 0.9 }));
    const shadow = new ShadowDecisions("s1");
    shadow.command("c1", "make deploy", "unknown", context);
    shadow.command("c2", "git status", "read", context);
    await shadow.settled();
    shadow.approval("c1", false);
    shadow.approval("c2", true);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.state).toContain("Command: make deploy");
    expect(asked[0]?.state).toContain("The owner's request: Fix the build");
    expect(records).toMatchObject([
      { kind: "decision", point: "command", callId: "c1", decision: { answer: "risky", probability: 0.9 } },
      { kind: "approval", callId: "c1", allowed: false },
    ]);
  });

  test("a cut output's middle is asked part by part; a telling line is kept by the rule; one part is never asked", async () => {
    const { records, asked } = layer(() => ({ answer: "no", probability: 0.95 }));
    const shadow = new ShadowDecisions("s1");
    shadow.output("small", "only one part\n", context);
    const middle = `${"ok line\n".repeat(400)}FAILED: disk full\n${"ok line\n".repeat(400)}`;
    const parts = partsOf(middle);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every((part) => part.length <= PART_CHARS)).toBe(true);
    shadow.output("a1", middle, context);
    shadow.retrieved("ctx:a1#0", "disk");
    await shadow.settled();
    const outputs = decisions(records).filter((record) => record.point === "output");
    expect(outputs).toHaveLength(parts.length);
    expect(outputs.every((record) => record.archiveId === "a1")).toBe(true);
    const telling = outputs.find((record) => record.decision?.backend === "rules");
    expect(telling?.decision).toMatchObject({ answer: "yes", probability: 1 });
    expect(asked).toHaveLength(parts.length - 1);
    expect(records).toContainEqual(
      expect.objectContaining({ kind: "retrieved", archiveId: "a1", query: "disk" }),
    );
  });

  test("after a prewalk hand-off, a failing test asks, and the same failure again takes the rule's yes", async () => {
    const { records } = layer(() => ({ answer: "no", probability: 0.6 }));
    const shadow = new ShadowDecisions("s1");
    const step = { ...context, planner: "faux/big", prewalk: "faux/small" };
    const test = { name: "shell", arguments: { command: "bun test" } };
    shadow.prewalkStep({ name: "read", arguments: { path: "a" } }, true, "", step);
    shadow.prewalkStep(test, false, "1 fail", step);
    shadow.prewalkStep(test, false, "1 fail", step);
    await shadow.settled();
    const asked = decisions(records).filter((record) => record.point === "prewalk");
    // Asks run beside each other, so their records may come in either order.
    expect(asked.map((record) => record.decision?.backend).sort()).toEqual(["decisions:test", "rules"]);
    expect(asked.find((record) => record.decision?.backend === "rules")?.decision).toMatchObject({
      answer: "yes",
      probability: 1,
    });
  });

  test("a failing backend is recorded as such and the work goes on", async () => {
    const records: ShadowRecord[] = [];
    setDecisionLayer(() => ({
      backends: () => [{ name: "jev", decide: async () => Promise.reject(new Error("401")) }],
      record: (entry) => records.push(entry),
    }));
    const shadow = new ShadowDecisions("s1");
    shadow.command("c1", "make", "unknown", context);
    await shadow.settled();
    expect(records).toMatchObject([{ point: "command", failures: [{ backend: "jev", error: "401" }] }]);
    expect(decisions(records)[0]?.decision).toBeUndefined();
  });
});

describe("decision report", () => {
  test("says what each threshold would have left out against what was brought back", () => {
    const at = "2026-12-18T00:00:00.000Z";
    const part = (archiveId: string, index: number, answer: string, probability: number): ShadowRecord => ({
      kind: "decision",
      at,
      point: "output",
      sessionId: "s",
      archiveId,
      part: index,
      parts: 2,
      chars: 1_000,
      answers: ["yes", "no"],
      decision: { answer, probability, backend: "decisions:test", ms: 80 },
    });
    const records: ShadowRecord[] = [
      part("a1", 0, "no", 0.9),
      part("a1", 1, "no", 0.55),
      part("a2", 0, "no", 0.99),
      { kind: "retrieved", at, sessionId: "s", archiveId: "a2" },
      {
        kind: "decision",
        at,
        point: "command",
        sessionId: "s",
        callId: "c1",
        answers: ["read", "risky", "ordinary"],
        decision: { answer: "read", probability: 0.97, backend: "decisions:test", ms: 70 },
      },
      { kind: "approval", at, sessionId: "s", callId: "c1", allowed: false },
    ];
    const text = decisionReport(parseRecords(`${records.map((r) => JSON.stringify(r)).join("\n")}\n{torn`));
    // At 0.9, two parts go (0.9 and 0.99 sure of "no"), one of them from the output brought back.
    expect(text).toContain("| 0.9 | 2 of 3 | 2000 | 1 |");
    expect(text).toContain("| 0.5 | 3 of 3 | 3000 | 1 |");
    // A command called read that the owner denied shows in its column.
    expect(text).toContain("| 0.95 | 1 (1) | 0 (0) | 0 | 0 |");
    expect(text).toContain("2 cut outputs, 1 of them brought back later.");
  });
});
