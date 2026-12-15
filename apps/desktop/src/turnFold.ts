/**
 * A thread read by turns: rendering only (ADR 0003), the service stores every event as it came. Between two
 * things that start a turn (the user's message, a wake) the agent's turn shows as one block: its thoughts in
 * one fold, its tool calls in another, then what it answered and its cards, then the files it changed.
 */
import type { RunEvent } from "@vidar/protocol";

type Of<K extends RunEvent["kind"]> = Extract<RunEvent, { kind: K }>;

/** What `foldTurn` reads of a thread row: a chat message's role or a run event mapped onto one. */
export interface TurnRow {
  /** `user` starts a turn; `assistant` is the agent's text; `error` fails it; anything else just shows. */
  role: string;
  at: string;
  text?: string | undefined;
  event?: RunEvent | undefined;
}

/** A tool's result and when it arrived. */
export interface TimedResult {
  result: Of<"tool_result">;
  at: string;
}

/** A row of the tool fold: a call with its result, or what the agent said between calls. */
export type TurnStep<T> =
  | { kind: "call"; item: T; call: Of<"tool_call">; result?: Of<"tool_result">; ms?: number }
  | { kind: "say"; item: T; text: string };

export interface Turn<T> {
  /** The turn's first row, for its key. */
  first: T;
  thoughts: Of<"thinking">[];
  /** The main agent's thinking time summed over its model calls; absent when no thought carried one. */
  thinkingMs?: number;
  steps: TurnStep<T>[];
  /** How many of the steps are calls. */
  calls: number;
  /** From the first call to the last result, once every call has its result. */
  toolsMs?: number;
  /** What shows as it is under the folds, in order: answers after the last call, cards, notes, errors. */
  rest: T[];
  /** The files the turn changed, as its checkpoints list them. */
  checkpoints: Of<"checkpoint">[];
  /** A call failed or the turn ended in an error: its folds open so the failure is never hidden. */
  failed: boolean;
  /** The agent is still on it: the conversation is busy and nothing started a turn since. */
  live: boolean;
  /** From what started the turn to its last row. */
  ms: number;
}

export type TurnItem<T> = { kind: "item"; item: T } | { kind: "turn"; turn: Turn<T> };

/** Every tool result by its call, with its time, so a step can say how long it took. */
export function toolResults(
  rows: Iterable<{ at: string; event?: RunEvent | undefined }>,
): Map<string, TimedResult> {
  const results = new Map<string, TimedResult>();
  for (const { at, event } of rows)
    if (event?.kind === "tool_result") results.set(event.callId, { result: event, at });
  return results;
}

const between = (from: string, to: string): number => Math.max(0, Date.parse(to) - Date.parse(from));

/**
 * The thread's rows with each agent turn folded into one item. `busy`: the agent works on the last turn now,
 * which marks that turn live. Rows that start a turn stay as they are.
 */
export function foldTurn<T>(
  items: readonly T[],
  read: (item: T) => TurnRow,
  results: ReadonlyMap<string, TimedResult>,
  busy: boolean,
): TurnItem<T>[] {
  const out: TurnItem<T>[] = [];
  let turn: Turn<T> | undefined;
  /** Rows since the turn's last call: what the agent said there moves into the fold when another call follows. */
  let pending: { item: T; row: TurnRow }[] = [];
  let startedAt: string | undefined;
  let lastAt = "";
  const close = () => {
    if (!turn) return;
    turn.rest.push(...pending.map(({ item }) => item));
    turn.ms = between(startedAt ?? lastAt, lastAt);
    const timed = turn.steps.flatMap((step) => (step.kind === "call" ? [step] : []));
    if (timed.length > 0 && timed.every((step) => step.ms !== undefined)) {
      const first = read(timed[0]?.item as T).at;
      const last = Math.max(...timed.map((step) => Date.parse(results.get(step.call.callId)?.at ?? first)));
      turn.toolsMs = Math.max(0, last - Date.parse(first));
    }
    out.push({ kind: "turn", turn });
    turn = undefined;
    pending = [];
  };
  for (const item of items) {
    const row = read(item);
    if (row.role === "user" || row.event?.kind === "wake") {
      close();
      out.push({ kind: "item", item });
      startedAt = row.at;
      continue;
    }
    turn ??= {
      first: item,
      thoughts: [],
      steps: [],
      calls: 0,
      rest: [],
      checkpoints: [],
      failed: false,
      live: false,
      ms: 0,
    };
    lastAt = row.at;
    const { event } = row;
    if (row.role === "error" || event?.kind === "error") turn.failed = true;
    if (event?.kind === "thinking") {
      turn.thoughts.push(event);
      if (event.ms !== undefined && event.agent === undefined)
        turn.thinkingMs = (turn.thinkingMs ?? 0) + event.ms;
    } else if (event?.kind === "checkpoint") turn.checkpoints.push(event);
    else if (event?.kind === "tool_call") {
      for (const { item: earlier, row: said } of pending) {
        if (said.role === "assistant" && said.text)
          turn.steps.push({ kind: "say", item: earlier, text: said.text });
        else turn.rest.push(earlier);
      }
      pending = [];
      const timed = results.get(event.callId);
      if (timed?.result.ok === false) turn.failed = true;
      turn.steps.push({
        kind: "call",
        item,
        call: event,
        ...(timed ? { result: timed.result, ms: between(row.at, timed.at) } : {}),
      });
      turn.calls++;
    } else pending.push({ item, row });
  }
  close();
  const last = out.at(-1);
  if (busy && last?.kind === "turn") last.turn.live = true;
  return out;
}

/** One line of an edit's short diff. */
export interface DiffLine {
  sign: "-" | "+";
  text: string;
}

const linesOf = (text: string): string[] => {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

/** An exact-text replacement as diff lines, without the lines both sides share at its ends. */
function replacement(before: string, after: string): DiffLine[] {
  const old = linesOf(before);
  const now = linesOf(after);
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start++;
  let oldEnd = old.length;
  let nowEnd = now.length;
  while (oldEnd > start && nowEnd > start && old[oldEnd - 1] === now[nowEnd - 1]) {
    oldEnd--;
    nowEnd--;
  }
  return [
    ...old.slice(start, oldEnd).map((text): DiffLine => ({ sign: "-", text })),
    ...now.slice(start, nowEnd).map((text): DiffLine => ({ sign: "+", text })),
  ];
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/**
 * The change an edit tool's input describes, as diff lines: exact-text replacements (Vidar's `old_text`,
 * Claude Code's `old_string`, a MultiEdit's list), anchored ops (their new lines only) or a whole file's
 * content. Undefined when the input describes none of these.
 */
export function editDiff(input: unknown): DiffLine[] | undefined {
  if (!input || typeof input !== "object") return undefined;
  const fields = input as Record<string, unknown>;
  const pairs: [string, string][] = [];
  const before = str(fields.old_text) ?? str(fields.old_string);
  const after = str(fields.new_text) ?? str(fields.new_string);
  if (before !== undefined || after !== undefined) pairs.push([before ?? "", after ?? ""]);
  if (Array.isArray(fields.edits))
    for (const edit of fields.edits as Record<string, unknown>[])
      pairs.push([
        str(edit?.old_string) ?? str(edit?.old_text) ?? "",
        str(edit?.new_string) ?? str(edit?.new_text) ?? "",
      ]);
  if (pairs.length > 0) return pairs.flatMap(([old, now]) => replacement(old, now));
  if (Array.isArray(fields.ops))
    return (fields.ops as Record<string, unknown>[]).flatMap((op) => {
      const lines = op?.lines;
      const added = Array.isArray(lines)
        ? lines.filter((line) => typeof line === "string")
        : str(lines)?.split("\n");
      return (added ?? []).map((text): DiffLine => ({ sign: "+", text }));
    });
  const content = str(fields.content);
  return content === undefined ? undefined : linesOf(content).map((text): DiffLine => ({ sign: "+", text }));
}

/**
 * Lines an edit added and removed: from its result's head where the tool says it (Vidar's "(-3 +9 lines)"),
 * else counted from its diff.
 */
export function editCounts(
  output: string | undefined,
  diff: readonly DiffLine[] | undefined,
): { added: number; removed: number } | undefined {
  const said = output === undefined ? null : /-(\d+) \+(\d+) lines\)/.exec(output.split("\n", 1)[0] ?? "");
  if (said) return { removed: Number(said[1]), added: Number(said[2]) };
  if (!diff || diff.length === 0) return undefined;
  const added = diff.filter((line) => line.sign === "+").length;
  return { added, removed: diff.length - added };
}

/** What a tool does, by its name, for the step's verb: Claude Code's names and Vidar's own alike. */
export type ToolKind = "shell" | "search" | "read" | "edit" | "other";

const TOOL_KINDS: Record<string, ToolKind> = {
  bash: "shell",
  shell: "shell",
  powershell: "shell",
  command: "shell",
  bashoutput: "shell",
  grep: "search",
  glob: "search",
  find: "search",
  search: "search",
  web_search: "search",
  websearch: "search",
  toolsearch: "search",
  lsp: "search",
  read: "read",
  read_file: "read",
  ls: "read",
  fetch: "read",
  webfetch: "read",
  notebookread: "read",
  edit: "edit",
  multiedit: "edit",
  write: "edit",
  notebookedit: "edit",
  apply_patch: "edit",
};

/** An MCP tool (`mcp__server__name`) counts by its own name. */
export const toolKind = (name: string): ToolKind =>
  TOOL_KINDS[name.toLowerCase().replace(/^mcp__.*__/, "")] ?? "other";
