/**
 * Where a conversation's time went, read from its events alone: the model calls (`usage` events with `ms`
 * and `firstMs`) and the tool calls (`tool_result` events with `ms`, named by their `tool_call`). Events
 * from before step timing, and other engines' events, carry no times and count as calls without one.
 *
 * It answers "what is slow here": waiting for the model to start, the model writing, or tools running.
 * The eval runner and anyone reading a stored timeline use the same numbers.
 */
import type { RunEvent } from "@vidar/protocol";

/** Times of one kind of step, in milliseconds. `calls` counts every step, `timed` those that carry a time. */
export interface StepTimes {
  calls: number;
  timed: number;
  totalMs: number;
  medianMs: number;
  /** The slowest tenth starts here (the largest time when fewer than ten are timed). */
  p90Ms: number;
  maxMs: number;
}

export interface Timing {
  /** Whole model calls, keep-warm refreshes left out. */
  model: StepTimes;
  /** From sending a call to the first piece of its answer. */
  firstToken: StepTimes;
  /** Every tool call together, then each tool by name, slowest total first. */
  tools: StepTimes;
  byTool: { name: string; times: StepTimes }[];
  /** Model calls by model id, slowest total first. */
  byModel: { model: string; times: StepTimes }[];
}

const times = (calls: number, values: readonly number[]): StepTimes => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (share: number): number =>
    sorted.length === 0 ? 0 : (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0);
  return {
    calls,
    timed: sorted.length,
    totalMs: sorted.reduce((sum, value) => sum + value, 0),
    medianMs: at(0.5),
    p90Ms: at(0.9),
    maxMs: sorted.at(-1) ?? 0,
  };
};

class Group {
  calls = 0;
  readonly values: number[] = [];
  add(ms: number | undefined): void {
    this.calls++;
    if (ms !== undefined) this.values.push(ms);
  }
  times(): StepTimes {
    return times(this.calls, this.values);
  }
}

/** Each group's times with its name, slowest total first. */
const ranked = (groups: Map<string, Group>): [string, StepTimes][] =>
  [...groups]
    .map(([name, group]): [string, StepTimes] => [name, group.times()])
    .sort(([, a], [, b]) => b.totalMs - a.totalMs || b.calls - a.calls);

/** The step times of a conversation's events, in the order they were stored. */
export function timingOf(events: readonly RunEvent[]): Timing {
  const model = new Group();
  const first = new Group();
  const tools = new Group();
  const byTool = new Map<string, Group>();
  const byModel = new Map<string, Group>();
  const names = new Map<string, string>();
  const group = (map: Map<string, Group>, name: string): Group => {
    let found = map.get(name);
    if (!found) {
      found = new Group();
      map.set(name, found);
    }
    return found;
  };
  for (const event of events) {
    if (event.kind === "tool_call") names.set(event.callId, event.name);
    else if (event.kind === "tool_result") {
      tools.add(event.ms);
      group(byTool, names.get(event.callId) ?? "unknown").add(event.ms);
    } else if (event.kind === "usage" && event.cacheWarm !== true) {
      model.add(event.ms);
      first.add(event.firstMs);
      group(byModel, event.model).add(event.ms);
    }
  }
  return {
    model: model.times(),
    firstToken: first.times(),
    tools: tools.times(),
    byTool: ranked(byTool).map(([name, t]) => ({ name, times: t })),
    byModel: ranked(byModel).map(([id, t]) => ({ model: id, times: t })),
  };
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

const line = (label: string, t: StepTimes): string =>
  t.timed === 0
    ? `${label}: ${t.calls} calls, none timed`
    : `${label}: ${t.calls} calls, ${seconds(t.totalMs)} in all, median ${seconds(t.medianMs)}, p90 ${seconds(t.p90Ms)}, slowest ${seconds(t.maxMs)}${t.timed < t.calls ? ` (${t.calls - t.timed} without a time)` : ""}`;

/** The timing as a few plain lines, for a log or a report. */
export function describeTiming(timing: Timing): string {
  return [
    line("Model calls", timing.model),
    line("First piece of an answer", timing.firstToken),
    ...timing.byModel.map(({ model, times: t }) => line(`  ${model}`, t)),
    line("Tool calls", timing.tools),
    ...timing.byTool.map(({ name, times: t }) => line(`  ${name}`, t)),
  ].join("\n");
}
