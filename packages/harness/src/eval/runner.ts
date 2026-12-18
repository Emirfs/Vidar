/**
 * Runs the eval set (`tasks.ts`) on Vidar's own loop without a window: each task in a fresh folder, the agent
 * in YOLO with nobody watching, then the task's check. One result per task, variant and attempt, with what
 * the run cost and where its time went (`timingOf`). `evalTable` puts two or more variants side by side.
 *
 * A variant is a model plus whatever a change under test switches (a profile, gate settings, any session
 * setting), so "no loss" claims of a loop change can be shown on the same tasks with the same model.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { estimateContextTokens, type Llm, refusedCall } from "@vidar/llm";
import type { RunEvent, ThinkingEffort } from "@vidar/protocol";
import { type AgentStart, startAgent } from "../engine.ts";
import { DEFAULT_GATES, type GateSettings } from "../gates.ts";
import { type Timing, timingOf } from "../timing.ts";
import type { AgentProfile } from "../turn.ts";
import type { EvalTask } from "./tasks.ts";

export interface EvalVariant {
  /** Its column in the table, e.g. "A". */
  name: string;
  /** `provider/modelId`. */
  model: string;
  accountId?: string;
  profile?: AgentProfile;
  thinking?: ThinkingEffort;
  /** `DEFAULT_GATES` when not given, as the owner's own runs have them. */
  gates?: GateSettings;
  /** Further session settings a change under test switches. */
  session?: Partial<AgentStart>;
}

export interface EvalTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface EvalResult {
  task: string;
  kind: string;
  variant: string;
  attempt: number;
  pass: boolean;
  /** How the agent's turn ended: `idle` (answered), `failed`, or `timeout`. */
  ended: "idle" | "failed" | "timeout";
  /** The end of the check's output, or why the run failed. */
  detail: string;
  /** Model calls, keep-warm refreshes left out; helpers' calls included. */
  modelCalls: number;
  toolCalls: number;
  errors: number;
  tokens: EvalTokens;
  costUsd: number;
  /** Some calls went to a subscription login: their cost is an API-price estimate. */
  costIsEstimate: boolean;
  /** From the start of the run to the end of its turn, without the check. */
  wallMs: number;
  timing: Timing;
}

export interface EvalOptions {
  /** Where task folders are made; the system's temporary folder when not given. */
  root?: string;
  /** A turn still working after this long is stopped and counts as a failure. Default 15 minutes. */
  timeoutMs?: number;
  /** Keeps each task's folder for a look afterwards. */
  keep?: boolean;
  /** Called with each result as it is ready. */
  onResult?: (result: EvalResult) => void;
}

const DEFAULT_TIMEOUT_MS = 15 * 60_000;
const CHECK_TIMEOUT_MS = 120_000;
const DETAIL_CHARS = 600;
/** What an `ask` gets: nobody is watching an eval run. */
export const EVAL_NO_ANSWER = "Nobody is watching this run: decide yourself and go on.";

/** Writes a task's project into a new folder under `root` and returns the folder. */
export async function prepareTask(task: EvalTask, root = tmpdir()): Promise<string> {
  await mkdir(root, { recursive: true });
  const dir = await realpath(await mkdtemp(join(root, `vidar-eval-${task.id}-`)));
  await writeFiles(dir, task.files);
  return dir;
}

async function writeFiles(dir: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const file = join(dir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}

/** Writes the hidden files and runs the check in `dir`. */
export async function checkTask(task: EvalTask, dir: string): Promise<{ pass: boolean; detail: string }> {
  await writeFiles(dir, task.hidden);
  const [command = "", ...args] = task.check;
  const child = Bun.spawn([command === "bun" ? process.execPath : command, ...args], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  const timer = setTimeout(() => child.kill(), CHECK_TIMEOUT_MS);
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  clearTimeout(timer);
  const output = `${out}${err}`.trim();
  return { pass: code === 0, detail: output.slice(-DETAIL_CHARS) };
}

/** Runs one task once on one variant. Never throws for the agent's sake: a failure is a failed result. */
export async function runEvalTask(
  llm: Llm,
  task: EvalTask,
  variant: EvalVariant,
  attempt = 1,
  options: EvalOptions = {},
): Promise<EvalResult> {
  const dir = await prepareTask(task, options.root);
  const events: RunEvent[] = [];
  const started = Date.now();
  let ended: EvalResult["ended"] = "failed";
  let failure = "";
  try {
    const { promise: done, resolve } = Promise.withResolvers<"idle" | "failed">();
    let working = false;
    // The handle exists only once startAgent returns; events it sends before that are answered after.
    let answer: ((event: RunEvent) => void) | undefined;
    const early: RunEvent[] = [];
    const handle = startAgent(
      llm,
      {
        sessionId: `eval-${task.id}-${variant.name}-${attempt}-${started.toString(36)}`,
        cwd: dir,
        model: variant.model,
        ...(variant.accountId === undefined ? {} : { accountId: variant.accountId }),
        mode: "run",
        prompt: task.prompt,
        // A run's tools: the core set, every group mounted behind load_tools (ADR 0028).
        toolGroups: [],
        unattended: true,
        gates: () => variant.gates ?? DEFAULT_GATES,
        controls: {
          approvals: "yolo",
          ...(variant.thinking === undefined ? {} : { thinking: variant.thinking }),
          ...(variant.profile === undefined ? {} : { profile: variant.profile }),
        },
        ...variant.session,
      },
      {
        emit(event) {
          events.push(event);
          if (event.kind === "status") {
            if (event.status === "working") working = true;
            else if (working && event.status === "idle") resolve("idle");
            else if (event.status === "failed") {
              failure = event.detail ?? "failed";
              resolve("failed");
            }
          }
          if (event.kind === "approval" || event.kind === "question") {
            if (answer === undefined) early.push(event);
            else answer(event);
          }
        },
        raw() {},
      },
    );
    answer = (event) => {
      if (event.kind === "approval") handle.answer(event.approvalId, { allow: true });
      else if (event.kind === "question") handle.reply(event.questionId, EVAL_NO_ANSWER);
    };
    for (const event of early.splice(0)) answer(event);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolveTimeout) => {
      timer = setTimeout(() => resolveTimeout("timeout"), timeoutMs);
    });
    ended = await Promise.race([done, timedOut]);
    clearTimeout(timer);
    await handle.stop();
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  const wallMs = Date.now() - started;
  const check = ended === "idle" ? await checkTask(task, dir) : { pass: false, detail: failure || ended };
  if (!options.keep) await rm(dir, { recursive: true, force: true }).catch(() => {});
  const result: EvalResult = {
    task: task.id,
    kind: task.kind,
    variant: variant.name,
    attempt,
    pass: check.pass,
    ended,
    detail: check.detail,
    ...measure(events),
    wallMs,
  };
  options.onResult?.(result);
  return result;
}

/** What a run's events say it cost. */
export function measure(
  events: readonly RunEvent[],
): Pick<
  EvalResult,
  "modelCalls" | "toolCalls" | "errors" | "tokens" | "costUsd" | "costIsEstimate" | "timing"
> {
  const tokens: EvalTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let modelCalls = 0;
  let toolCalls = 0;
  let errors = 0;
  let costUsd = 0;
  let costIsEstimate = false;
  for (const event of events) {
    if (event.kind === "usage") {
      // A keep-warm refresh costs money but is no step of the work; it still counts in tokens and cost.
      if (event.cacheWarm !== true) modelCalls++;
      tokens.input += event.inputTokens;
      tokens.output += event.outputTokens;
      tokens.cacheRead += event.cacheReadTokens;
      tokens.cacheWrite += event.cacheWriteTokens;
      costUsd += event.costUsd ?? 0;
      costIsEstimate ||= event.costIsEstimate;
    } else if (event.kind === "tool_call") toolCalls++;
    else if (event.kind === "error") errors++;
  }
  return { modelCalls, toolCalls, errors, tokens, costUsd, costIsEstimate, timing: timingOf(events) };
}

/** Every task on every variant, `repeat` times, one after another (variants interleaved per task). */
export async function runEval(
  llm: Llm,
  tasks: readonly EvalTask[],
  variants: readonly EvalVariant[],
  options: EvalOptions & { repeat?: number } = {},
): Promise<EvalResult[]> {
  const results: EvalResult[] = [];
  for (let attempt = 1; attempt <= (options.repeat ?? 1); attempt++) {
    for (const task of tasks) {
      for (const variant of variants) results.push(await runEvalTask(llm, task, variant, attempt, options));
    }
  }
  return results;
}

// ---------------------------------------------------------------------------------------------------------
// The report.

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : (sorted[Math.floor((sorted.length - 1) / 2)] ?? 0);
};
const tokensOf = (result: EvalResult): number =>
  result.tokens.input + result.tokens.output + result.tokens.cacheRead + result.tokens.cacheWrite;
const kilo = (value: number): string => (value >= 10_000 ? `${Math.round(value / 1000)}k` : String(value));
const dollars = (value: number): string => `$${value.toFixed(value < 1 ? 3 : 2)}`;
const secs = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;
const percent = (part: number, whole: number): string =>
  whole === 0 ? "-" : `${Math.round((part / whole) * 100)}%`;

/** One variant's results on one task: passes of attempts, and medians of the rest. */
function cell(results: readonly EvalResult[]): string {
  if (results.length === 0) return "-";
  const passes = results.filter((result) => result.pass).length;
  const mark = results.length === 1 ? (passes === 1 ? "pass" : "FAIL") : `${passes}/${results.length}`;
  return [
    mark,
    `${median(results.map((r) => r.modelCalls))} calls`,
    kilo(median(results.map(tokensOf))),
    dollars(median(results.map((r) => r.costUsd))),
    secs(median(results.map((r) => r.wallMs))),
  ].join(" · ");
}

export interface VariantTotals {
  variant: string;
  runs: number;
  passes: number;
  modelCalls: number;
  tokens: number;
  costUsd: number;
  costIsEstimate: boolean;
  wallMs: number;
  modelMs: number;
  firstPieceMedianMs: number;
  toolMs: number;
}

export function totalsOf(results: readonly EvalResult[], variant: string): VariantTotals {
  const mine = results.filter((result) => result.variant === variant);
  return {
    variant,
    runs: mine.length,
    passes: mine.filter((result) => result.pass).length,
    modelCalls: sum(mine.map((r) => r.modelCalls)),
    tokens: sum(mine.map(tokensOf)),
    costUsd: sum(mine.map((r) => r.costUsd)),
    costIsEstimate: mine.some((r) => r.costIsEstimate),
    wallMs: sum(mine.map((r) => r.wallMs)),
    modelMs: sum(mine.map((r) => r.timing.model.totalMs)),
    firstPieceMedianMs: median(
      mine.filter((r) => r.timing.firstToken.timed > 0).map((r) => r.timing.firstToken.medianMs),
    ),
    toolMs: sum(mine.map((r) => r.timing.tools.totalMs)),
  };
}

/**
 * The results as a Markdown table: one row per task, one column per variant (pass, calls, tokens, cost,
 * time; medians over attempts), then each variant's totals and, with two or more, each one against the first.
 */
export function evalTable(results: readonly EvalResult[]): string {
  const variants = [...new Set(results.map((result) => result.variant))];
  const tasks = [...new Set(results.map((result) => result.task))];
  const lines = [
    `| Task | ${variants.join(" | ")} |`,
    `| --- | ${variants.map(() => "---").join(" | ")} |`,
    ...tasks.map((task) => {
      const kind = results.find((result) => result.task === task)?.kind ?? "";
      const cells = variants.map((variant) =>
        cell(results.filter((result) => result.task === task && result.variant === variant)),
      );
      return `| ${task} (${kind}) | ${cells.join(" | ")} |`;
    }),
    "",
    "| Variant | Passed | Model calls | Tokens | Cost | Wall time | Model time | First piece (median) | Tool time |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  const totals = variants.map((variant) => totalsOf(results, variant));
  for (const total of totals) {
    lines.push(
      `| ${total.variant} | ${total.passes}/${total.runs} (${percent(total.passes, total.runs)}) | ${total.modelCalls} | ${kilo(total.tokens)} | ${dollars(total.costUsd)}${total.costIsEstimate ? " (estimate)" : ""} | ${secs(total.wallMs)} | ${secs(total.modelMs)} | ${secs(total.firstPieceMedianMs)} | ${secs(total.toolMs)} |`,
    );
  }
  const [base, ...others] = totals;
  if (base !== undefined && others.length > 0) {
    lines.push("");
    const change = (now: number, before: number): string =>
      before === 0 ? "-" : `${now >= before ? "+" : ""}${Math.round(((now - before) / before) * 100)}%`;
    for (const other of others) {
      lines.push(
        `${other.variant} against ${base.variant}: passed ${other.passes - base.passes >= 0 ? "+" : ""}${other.passes - base.passes}, calls ${change(other.modelCalls, base.modelCalls)}, tokens ${change(other.tokens, base.tokens)}, cost ${change(other.costUsd, base.costUsd)}, wall time ${change(other.wallMs, base.wallMs)}`,
      );
    }
  }
  const failed = results.filter((result) => !result.pass);
  if (failed.length > 0) {
    lines.push("", "Failures:");
    for (const result of failed) {
      const detail = result.detail.split(/\r?\n/).filter(Boolean).at(-1) ?? result.ended;
      lines.push(
        `- ${result.task} · ${result.variant} #${result.attempt} (${result.ended}): ${detail.slice(0, 200)}`,
      );
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------------------
// What a real run would cost, before it is started.

/** The tokens of a variant's first request (system prompt, tool list, the task), without calling a model. */
export async function firstRequestTokens(llm: Llm, task: EvalTask, variant: EvalVariant): Promise<number> {
  let tokens = 0;
  const capture: Llm = Object.create(llm);
  capture.call = (request) => {
    tokens = estimateContextTokens(request.context);
    // Only the request's size is wanted: the call ends at once, the turn with it.
    return refusedCall(request.model, "Estimate only: no model is called.");
  };
  const dir = await prepareTask(task);
  try {
    const { promise, resolve } = Promise.withResolvers<void>();
    const handle = startAgent(
      capture,
      {
        sessionId: "eval-estimate",
        cwd: dir,
        model: variant.model,
        mode: "run",
        prompt: task.prompt,
        toolGroups: [],
        unattended: true,
        gates: () => variant.gates ?? DEFAULT_GATES,
        controls: {
          approvals: "yolo",
          ...(variant.profile === undefined ? {} : { profile: variant.profile }),
        },
        ...variant.session,
      },
      {
        emit(event) {
          if (event.kind === "status" && (event.status === "idle" || event.status === "failed")) resolve();
        },
        raw() {},
      },
    );
    await promise;
    await handle.stop();
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return tokens;
}

/**
 * Assumptions of the estimate, until real runs replace them: calls per task, tokens each call adds to the
 * conversation, tokens each answer writes. TEMPORARY: guesses, not measured; after the first real run take
 * the medians from its table (calls) and its `usage` events (growth, output).
 */
export const ESTIMATE = { callsPerTask: 12, growthPerCall: 2_500, outputPerCall: 400 } as const;

/** A rough price of running `tasks` × `variants` × `repeat` with prompt caching, from the catalog's prices. */
export function estimateCost(
  llm: Llm,
  model: string,
  firstTokens: number,
  runs: number,
): { perRun: number; total: number } | undefined {
  const slash = model.indexOf("/");
  const { callsPerTask: calls, growthPerCall: growth, outputPerCall: output } = ESTIMATE;
  let cacheRead = 0;
  for (let call = 1; call < calls; call++) cacheRead += firstTokens + call * growth;
  const perRun = llm.price(model.slice(0, slash), model.slice(slash + 1), {
    input: calls * 200,
    output: calls * output,
    cacheRead,
    cacheWrite: firstTokens + calls * growth,
  });
  return perRun === undefined ? undefined : { perRun, total: perRun * runs };
}
