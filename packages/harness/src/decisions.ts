/**
 * The loop's decision points in shadow (`decide()` in packages/llm): the loop asks, records the answer and its
 * probability, and goes on exactly as it would have without asking. Nothing here changes what a call does.
 *
 * Three points:
 * - `command`: a shell command the command rules cannot place (`unknown`): does it only read, is it risky, or
 *   neither? Recorded with the owner's approval decision when there is one. The engine keeps every right to
 *   decide; a later step may let a calibrated answer skip a card, never grant one the mode does not.
 * - `output`: a tool output long enough to be cut (`budgetedOutput`: the start and the end are kept, the middle
 *   is archived): which parts of the cut middle would the agent need? Recorded with whether the agent later
 *   brought the archive back (`context_get`). Never asked for an output that is not cut, nor for a middle of a
 *   single part.
 * - `prewalk`: after a prewalk hand-off to the cheaper model, a test failed or the agent repeated a call:
 *   should the planning model take the turn back?
 *
 * The thresholds that would let a decision act come from these records (`decisionReport`), not from anyone
 * else's constants. The layer is off unless the owner sets it (`setDecisionLayer`, the service's
 * `VIDAR_DECISIONS`): the state sent to a decision model holds the task's words and tool output.
 */
import { type Decision, type DecisionBackend, type DecisionQuestion, decide, rulesBackend } from "@vidar/llm";

export type DecisionPoint = "command" | "output" | "prewalk";

/** What the owner switched on: the model backends after the loop's own rules, and where records go. */
export interface DecisionLayer {
  /** Backends tried after the loop's rules for this point, in order (a decision model, a cheap chat model). */
  backends(point: DecisionPoint): readonly DecisionBackend[];
  record(entry: ShadowRecord): void;
}

export type ShadowRecord =
  | {
      kind: "decision";
      at: string;
      point: DecisionPoint;
      sessionId: string;
      /** The tool call it is about (command), or the archive and part (output). */
      callId?: string;
      archiveId?: string;
      part?: number;
      parts?: number;
      chars?: number;
      /** The question's answer space. */
      answers: string[];
      decision?: Decision;
      failures?: { backend: string; error: string }[];
    }
  /** The owner answered the approval of a call a `command` decision was about. */
  | { kind: "approval"; at: string; sessionId: string; callId: string; allowed: boolean }
  /** The agent brought an archived output back. */
  | { kind: "retrieved"; at: string; sessionId: string; archiveId: string; query?: string };

let current: () => DecisionLayer | undefined = () => undefined;

/** Switches the decision layer on (or off with `undefined`), for every session; read at each decision. */
export function setDecisionLayer(layer: (() => DecisionLayer | undefined) | undefined): void {
  current = layer ?? (() => undefined);
}

const now = (): string => new Date().toISOString();
const STATE_CHARS = 6_000;
const clip = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit)}\n… [${text.length - limit} more characters]`;

// ---------------------------------------------------------------------------------------------------------
// The loop's own rules: exact, cheap, tried before any model.

/** Lines that are almost always what a reader of a long output looks for. */
const TELLING_LINE =
  /\b(error|errors|fail(ed|ure|s)?|exception|traceback|panic|fatal|denied|not found|assert)\b/i;

/**
 * A part of a cut output in parts of about `PART_CHARS`, on line ends. TEMPORARY: a guess. The records show
 * per part size how often the agent brought an archive back; the size where the "needed" parts concentrate is
 * the one to keep.
 */
export const PART_CHARS = 2_000;
/** At most this many parts are asked about per output; the rest are recorded as not asked. TEMPORARY. */
export const MAX_PARTS = 12;

/** `text` cut on line ends into parts of about `size` characters. */
export function partsOf(text: string, size = PART_CHARS): string[] {
  const parts: string[] = [];
  let part = "";
  for (const line of text.split(/(?<=\n)/)) {
    if (part.length > 0 && part.length + line.length > size) {
      parts.push(part);
      part = "";
    }
    part += line;
  }
  if (part.length > 0) parts.push(part);
  return parts;
}

const TEST_COMMAND =
  /\b(bun|npm|pnpm|yarn|npx)\s+(run\s+)?test\b|\b(jest|vitest|pytest|go test|cargo test|dotnet test|mvn test|gradle test)\b/i;

/** Whether a shell command runs tests, as far as its words say. */
export const runsTests = (command: string): boolean => TEST_COMMAND.test(command);

const COMMAND_QUESTION: DecisionQuestion = {
  kind: "choice",
  instructions:
    "A coding agent wants to run this shell command on its owner's computer. What does the command do?",
  options: {
    read: "Only reads or inspects: it changes no file, setting or state, and reaches nobody.",
    risky:
      "May destroy or overwrite data, change the system or its settings, publish, push, deploy, spend money or reach other people.",
    ordinary:
      "Changes things in the project in an ordinary, recoverable way (builds, installs, writes project files).",
  },
};

const OUTPUT_QUESTION: DecisionQuestion = {
  kind: "yes_no",
  instructions:
    "This is one part of a long tool output the agent will not see unless it asks for it. Does this part hold anything the agent needs for what it said it is doing?",
};

const PREWALK_QUESTION: DecisionQuestion = {
  kind: "yes_no",
  instructions:
    "A cheaper model took over this turn from the planning model. Given what just happened, should the planning model take the turn back?",
};

// ---------------------------------------------------------------------------------------------------------

/** One session's shadow decisions. Every method returns at once; asking happens beside the work. */
export class ShadowDecisions {
  /** The command a `command` decision was asked for, by call id: its approval is recorded with it. */
  readonly #commands = new Set<string>();
  /** Since the prewalk hand-off: the last call's key and how often it came in a row; failed test commands. */
  #lastCall: string | undefined;
  #repeats = 0;
  readonly #failedTests = new Map<string, number>();
  /** Running asks, so a test (or a closing session) can wait for them. */
  readonly #pending = new Set<Promise<void>>();

  constructor(private readonly sessionId: string) {}

  get on(): boolean {
    return current() !== undefined;
  }

  /** Waits for every ask still running (tests; nothing in the loop waits). */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all([...this.#pending]);
  }

  #ask(
    point: DecisionPoint,
    question: DecisionQuestion,
    state: string,
    rule: Parameters<typeof rulesBackend>[0],
    fields: Partial<Extract<ShadowRecord, { kind: "decision" }>>,
    signal?: AbortSignal,
  ): void {
    const layer = current();
    if (layer === undefined) return;
    const answers = question.kind === "yes_no" ? ["yes", "no"] : Object.keys(question.options);
    const work = (async () => {
      try {
        const outcome = await decide([rulesBackend(rule), ...layer.backends(point)], {
          state: clip(state, STATE_CHARS),
          question,
          ...(signal ? { signal } : {}),
        });
        layer.record({
          kind: "decision",
          at: now(),
          point,
          sessionId: this.sessionId,
          answers,
          ...fields,
          ...(outcome.decision ? { decision: outcome.decision } : {}),
          ...(outcome.failures.length > 0 ? { failures: outcome.failures } : {}),
        });
      } catch {
        // A record that cannot be written is lost; the work goes on as it would have.
      }
    })();
    this.#pending.add(work);
    void work.finally(() => this.#pending.delete(work));
  }

  /** (a) A shell command the command rules could not place. `verdict` is theirs when known. */
  command(callId: string, command: string, verdict: "read" | "risky" | "unknown", context: Context): void {
    if (!this.on || verdict !== "unknown") return;
    this.#commands.add(callId);
    const state = [
      `Command: ${command}`,
      `Working directory: ${context.cwd}`,
      context.intent ? `What the agent said before it: ${context.intent}` : "",
      context.task ? `The owner's request: ${context.task}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    this.#ask("command", COMMAND_QUESTION, state, () => undefined, { callId }, context.signal);
  }

  /** The owner answered the approval of `callId`; recorded when a `command` decision was asked for it. */
  approval(callId: string, allowed: boolean): void {
    const layer = current();
    if (layer === undefined || !this.#commands.delete(callId)) return;
    layer.record({ kind: "approval", at: now(), sessionId: this.sessionId, callId, allowed });
  }

  /** (b) The middle of a cut output went to the archive as `archiveId`. One part only: nothing is asked. */
  output(archiveId: string, middle: string, context: Context): void {
    if (!this.on) return;
    const parts = partsOf(middle);
    if (parts.length <= 1) return;
    for (const [index, part] of parts.entries()) {
      const fields = { archiveId, part: index, parts: parts.length, chars: part.length };
      if (index >= MAX_PARTS) {
        current()?.record({
          kind: "decision",
          at: now(),
          point: "output",
          sessionId: this.sessionId,
          answers: ["yes", "no"],
          ...fields,
        });
        continue;
      }
      const state = [
        context.intent ? `What the agent said it is doing: ${context.intent}` : "",
        context.task ? `The owner's request: ${context.task}` : "",
        `Part ${index + 1} of ${parts.length} of the left-out middle of the output:`,
        part,
      ]
        .filter(Boolean)
        .join("\n\n");
      // A part with one telling line stays, whatever a model would say about the rest of it.
      const rule = () => (TELLING_LINE.test(part) ? { answer: "yes", probability: 1 } : undefined);
      this.#ask("output", OUTPUT_QUESTION, state, rule, fields, context.signal);
    }
  }

  /** The agent brought archived context back with `context_get`. */
  retrieved(ref: string, query: string | undefined): void {
    const layer = current();
    const archiveId = /^ctx:([0-9a-f]+)/.exec(ref.trim())?.[1];
    if (layer === undefined || archiveId === undefined) return;
    layer.record({
      kind: "retrieved",
      at: now(),
      sessionId: this.sessionId,
      archiveId,
      ...(query ? { query } : {}),
    });
  }

  /** A new turn: prewalk's trail starts empty. */
  turnStarted(): void {
    this.#lastCall = undefined;
    this.#repeats = 0;
    this.#failedTests.clear();
  }

  /**
   * (c) A tool call ended while the turn runs on the prewalk model: a failed test command, or a call the
   * same as the one before, asks whether the planner should take the turn back.
   */
  prewalkStep(
    call: { name: string; arguments: unknown },
    ok: boolean,
    output: string,
    context: Context & { planner: string; prewalk: string },
  ): void {
    if (!this.on) return;
    const key = `${call.name} ${JSON.stringify(call.arguments)}`;
    this.#repeats = key === this.#lastCall ? this.#repeats + 1 : 0;
    this.#lastCall = key;
    const command =
      call.name === "shell" && typeof (call.arguments as { command?: unknown }).command === "string"
        ? ((call.arguments as { command: string }).command as string)
        : undefined;
    const failedTest = !ok && command !== undefined && runsTests(command);
    if (failedTest) this.#failedTests.set(command, (this.#failedTests.get(command) ?? 0) + 1);
    if (!failedTest && this.#repeats === 0) return;
    const times = failedTest ? (this.#failedTests.get(command) ?? 1) : this.#repeats + 1;
    const state = [
      `Planning model: ${context.planner}. Cheaper model now: ${context.prewalk}.`,
      context.task ? `The owner's request: ${context.task}` : "",
      context.intent ? `What the cheaper model said last: ${context.intent}` : "",
      failedTest
        ? `The test command \`${command}\` failed (${times} time${times === 1 ? "" : "s"} since the hand-off). Its output ends:\n${output.slice(-2_000)}`
        : `The cheaper model made the same call ${times} times in a row: ${clip(key, 500)}`,
    ]
      .filter(Boolean)
      .join("\n\n");
    // The same test failing again, or the third identical call, is a loop: the planner should look.
    const rule = () => (times >= (failedTest ? 2 : 3) ? { answer: "yes", probability: 1 } : undefined);
    this.#ask("prewalk", PREWALK_QUESTION, state, rule, {}, context.signal);
  }
}

/** What a decision may know about the work around it. */
export interface Context {
  cwd: string;
  /** The text of the agent's message that made the call. */
  intent?: string;
  /** The owner's latest message. */
  task?: string;
  signal?: AbortSignal;
}
