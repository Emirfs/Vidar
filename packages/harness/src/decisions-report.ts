/**
 * Reads the shadow records (`decisions.ts`) and says what each threshold would have done, so a threshold
 * that lets a decision act is chosen from Vidar's own records. Nothing here acts.
 */
import type { ShadowRecord } from "./decisions.ts";

type DecisionRecord = Extract<ShadowRecord, { kind: "decision" }>;

/** The thresholds a report tries. */
export const THRESHOLDS = [0.5, 0.6, 0.7, 0.8, 0.9, 0.95] as const;

/** Records out of JSON lines; lines that are not a record are skipped. */
export function parseRecords(text: string): ShadowRecord[] {
  const records: ShadowRecord[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    try {
      const value = JSON.parse(line) as ShadowRecord;
      if (value && typeof value === "object" && typeof value.kind === "string") records.push(value);
    } catch {
      // A torn last line (the service was writing) is skipped.
    }
  }
  return records;
}

/** The probability that the answer is `yes` (yes/no questions). */
const yesOf = (record: DecisionRecord): number | undefined =>
  record.decision === undefined
    ? undefined
    : record.decision.answer === "yes"
      ? record.decision.probability
      : 1 - record.decision.probability;

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : (sorted[Math.floor((sorted.length - 1) / 2)] ?? 0);
};

function overview(point: string, records: DecisionRecord[]): string[] {
  const answered = records.filter((record) => record.decision !== undefined);
  const byBackend = new Map<string, number>();
  for (const record of answered) {
    const name = record.decision?.backend ?? "";
    byBackend.set(name, (byBackend.get(name) ?? 0) + 1);
  }
  const models = answered.filter((record) => record.decision?.backend !== "rules");
  const cost = answered.reduce((sum, record) => sum + (record.decision?.costUsd ?? 0), 0);
  const failures = records.reduce((sum, record) => sum + (record.failures?.length ?? 0), 0);
  return [
    `## ${point}`,
    `${records.length} asked, ${answered.length} answered (${[...byBackend].map(([name, n]) => `${name} ${n}`).join(", ") || "none"}), ${failures} backend failures, model answers median ${median(models.map((r) => r.decision?.ms ?? 0))} ms, $${cost.toFixed(4)} in all.`,
  ];
}

/**
 * The report: per point what was asked and answered, then what each threshold would have done against what
 * actually happened (the owner's approval for commands, a later `context_get` for cut outputs).
 */
export function decisionReport(records: readonly ShadowRecord[]): string {
  const decisions = records.filter((record): record is DecisionRecord => record.kind === "decision");
  const lines: string[] = [`# Shadow decisions: ${decisions.length} records`, ""];

  // (a) Commands, against the owner's approvals.
  const commands = decisions.filter((record) => record.point === "command");
  const approvals = new Map<string, boolean>();
  for (const record of records)
    if (record.kind === "approval") approvals.set(`${record.sessionId} ${record.callId}`, record.allowed);
  lines.push(...overview("command", commands), "");
  if (commands.length > 0) {
    lines.push(
      "| Threshold | read (owner denied) | risky (owner allowed) | ordinary | below threshold |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const t of THRESHOLDS) {
      const count = { read: 0, readDenied: 0, risky: 0, riskyAllowed: 0, ordinary: 0, below: 0 };
      for (const record of commands) {
        const decision = record.decision;
        if (decision === undefined || decision.probability < t) {
          count.below++;
          continue;
        }
        const allowed = approvals.get(`${record.sessionId} ${record.callId}`);
        if (decision.answer === "read") {
          count.read++;
          if (allowed === false) count.readDenied++;
        } else if (decision.answer === "risky") {
          count.risky++;
          if (allowed === true) count.riskyAllowed++;
        } else count.ordinary++;
      }
      lines.push(
        `| ${t} | ${count.read} (${count.readDenied}) | ${count.risky} (${count.riskyAllowed}) | ${count.ordinary} | ${count.below} |`,
      );
    }
    lines.push(
      "",
      "A command the owner denied but the decision called `read` would have run unasked: that column must stay 0 at the chosen threshold.",
      "",
    );
  }

  // (b) Cut outputs, against later retrievals.
  const parts = decisions.filter((record) => record.point === "output");
  const retrieved = new Set(
    records.flatMap((record) =>
      record.kind === "retrieved" ? [`${record.sessionId} ${record.archiveId}`] : [],
    ),
  );
  lines.push(...overview("output", parts), "");
  if (parts.length > 0) {
    const asked = parts.filter((record) => record.decision !== undefined);
    const archives = new Set(parts.map((record) => `${record.sessionId} ${record.archiveId}`));
    const needed = [...archives].filter((key) => retrieved.has(key)).length;
    lines.push(
      `${archives.size} cut outputs, ${needed} of them brought back later. A part counts as needed when its output was brought back (strict: every part of it).`,
      "",
      "| Threshold | parts left out | characters left out | needed parts left out |",
      "| --- | --- | --- | --- |",
    );
    for (const t of THRESHOLDS) {
      let out = 0;
      let chars = 0;
      let lost = 0;
      for (const record of asked) {
        // Sure enough of "no" (a hair of rounding allowed): this part would be left out.
        const no = 1 - (yesOf(record) ?? 1);
        if (no + 1e-9 < t) continue;
        out++;
        chars += record.chars ?? 0;
        if (retrieved.has(`${record.sessionId} ${record.archiveId}`)) lost++;
      }
      lines.push(`| ${t} | ${out} of ${asked.length} | ${chars} | ${lost} |`);
    }
    lines.push(
      "",
      "A part is left out at threshold t when the decision says no with probability t or more. The last column must stay 0 at the chosen threshold.",
      "",
    );
  }

  // (c) Prewalk's way back.
  const prewalk = decisions.filter((record) => record.point === "prewalk");
  lines.push(...overview("prewalk", prewalk), "");
  if (prewalk.length > 0) {
    lines.push("| Threshold | take back | stay |", "| --- | --- | --- |");
    for (const t of THRESHOLDS) {
      const back = prewalk.filter((record) => (yesOf(record) ?? 0) >= t).length;
      lines.push(`| ${t} | ${back} | ${prewalk.length - back} |`);
    }
  }
  return lines.join("\n").trimEnd();
}
