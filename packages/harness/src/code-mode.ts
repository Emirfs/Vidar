/**
 * Code mode (ADR 0058): one tool, `run_code`, with which the agent writes a short JavaScript program that calls
 * its own tools and prints what it wants to keep. The intermediate results stay in the program; only what it
 * prints (and what it returns) comes back as the tool's result. A loop over twenty files costs one result
 * instead of twenty.
 *
 * The program can do nothing by itself: it runs in a separate thread inside a `node:vm` context with no file
 * system, process, network, imports or timers (`code-worker.ts`). Every `tools.<name>(args)` comes back here
 * and goes through the session's one path for tool calls (`ScriptHost.call` → `runTool` in engine.ts):
 * argument checks, the read-first gate, plan mode, the advisor and the approvals, with `tool_call` and
 * `tool_result` events in the timeline like any call. Calls run one at a time, in the order the program
 * makes them.
 */

import type { LoopMessage, ScriptMessage } from "./code-worker.ts";
import { ToolError } from "./paths.ts";
import type { HarnessTool, ToolOutcome } from "./tools.ts";
import { commandSummary, stringArg } from "./tools.ts";

export const CODE_TOOL = "run_code";

/**
 * Tool calls one program may make. Hermes's `execute_code` allows 50 (its default); Vidar takes the same as a
 * provisional bound. Measure: count the calls of `run_code` results in the eval set and real sessions, and
 * raise it if programs often stop on it.
 */
export const SCRIPT_MAX_CALLS = 50;
/**
 * How long the program may run by itself, not counting the time its tool calls take (they have their own
 * limits, the approvals wait for the user). Provisional: Hermes gives a whole script 300 s, omp's `eval` 30 s
 * of active time. Measure with `tool_result.ms` of `run_code` minus its calls' `ms` once step timing is in.
 */
export const SCRIPT_OWN_MS = 60_000;
/**
 * What a program may print before it is stopped. What the model reads of the output is decided after, like
 * any result (`budgetedOutput`: the rest is archived word for word); this only keeps a runaway loop from
 * filling the service's memory. Hermes keeps 50 KB of stdout; Vidar keeps everything up to this.
 */
export const SCRIPT_MAX_OUTPUT_CHARS = 1_000_000;

/** Tools a program may not call: they start other agents, wait for the user, or reshape the conversation. */
export const NOT_FROM_SCRIPTS: ReadonlySet<string> = new Set([
  CODE_TOOL,
  "task",
  "ask",
  "handover",
  "rewind",
  "cd",
  "call_tool",
]);

export interface ScriptHost {
  /** Runs one call as the loop runs the model's calls; `id` is the call's id in the timeline. */
  call(id: string, name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
}

export interface ScriptOptions {
  host: ScriptHost;
  /** The `run_code` call's id: the program's calls are `<id>.1`, `<id>.2`… */
  callId: string;
  signal: AbortSignal;
  steered?: AbortSignal;
  maxCalls?: number;
  ownMs?: number;
  maxOutputChars?: number;
}

/** Runs a program to its end, its limit, or a stop; resolves with what it printed. */
export function runScript(code: string, options: ScriptOptions): Promise<ToolOutcome> {
  const maxCalls = options.maxCalls ?? SCRIPT_MAX_CALLS;
  const ownMs = options.ownMs ?? SCRIPT_OWN_MS;
  const maxOutput = options.maxOutputChars ?? SCRIPT_MAX_OUTPUT_CHARS;
  const worker = new Worker(new URL("./code-worker.ts", import.meta.url).href);
  const printed: string[] = [];
  let printedChars = 0;
  let calls = 0;
  /** Calls the loop is running for the program; its own clock stands still meanwhile. */
  let pending = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let used = 0;
  let runningSince = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { promise, resolve } = Promise.withResolvers<ToolOutcome>();
  let finished = false;

  const finish = (ok: boolean, note?: string) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    options.signal.removeEventListener("abort", onStop);
    options.steered?.removeEventListener("abort", onSteer);
    void worker.terminate();
    const parts = [...printed];
    if (note) parts.push(note);
    resolve({ ok, output: parts.join("\n") || (ok ? "(the program printed nothing)" : "") });
  };
  const clock = () => {
    clearTimeout(timer);
    if (pending > 0) return;
    timer = setTimeout(
      () => finish(false, `[Stopped: the program ran for ${ownMs / 1000} s of its own time]`),
      Math.max(0, ownMs - used),
    );
  };
  const pause = () => {
    if (pending++ === 0) {
      used += Date.now() - runningSince;
      clearTimeout(timer);
    }
  };
  const resume = () => {
    if (--pending === 0) {
      runningSince = Date.now();
      clock();
    }
  };
  const onStop = () => finish(false, "[Stopped by the user]");
  const onSteer = () =>
    finish(false, "[Stopped because the user sent a message; the output so far is above]");
  if (options.signal.aborted) {
    void worker.terminate();
    return Promise.resolve({ ok: false, output: "[Stopped by the user]" });
  }
  options.signal.addEventListener("abort", onStop, { once: true });
  options.steered?.addEventListener("abort", onSteer, { once: true });

  const answer = (n: number, ok: boolean, text: string) => {
    if (!finished) worker.postMessage({ type: "result", n, ok, text } satisfies LoopMessage);
  };

  const call = async (n: number, name: string, body: string): Promise<void> => {
    if (++calls > maxCalls) {
      answer(n, false, `The program used its ${maxCalls} tool calls; no more run.`);
      return;
    }
    if (NOT_FROM_SCRIPTS.has(name)) {
      answer(n, false, `${name} cannot be called from a program.`);
      return;
    }
    let args: unknown;
    try {
      args = JSON.parse(body);
    } catch {
      args = undefined;
    }
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      answer(n, false, `The arguments of ${name} must be an object.`);
      return;
    }
    pause();
    // One at a time, in the program's order: an approval card at a time, as in the conversation.
    const turn = queue.then(async () => {
      if (finished) return;
      const outcome = await options.host
        .call(`${options.callId}.${n}`, name, args as Record<string, unknown>)
        .catch((error: unknown) => ({
          ok: false,
          output: error instanceof Error ? error.message : String(error),
        }));
      const images =
        "images" in outcome && outcome.images?.length
          ? `\n[${outcome.images.length} picture(s) not shown to programs]`
          : "";
      answer(n, outcome.ok, outcome.output + images);
    });
    queue = turn;
    await turn;
    resume();
  };

  worker.onmessage = (event: MessageEvent) => {
    if (finished) return;
    const message = event.data as ScriptMessage;
    if (message.type === "print") {
      printedChars += message.text.length + 1;
      if (printedChars > maxOutput) {
        finish(false, `[Stopped: the program printed more than ${maxOutput} characters]`);
        return;
      }
      printed.push(message.text);
    } else if (message.type === "call") void call(message.n, message.name, message.args);
    else if (message.type === "done") {
      if (message.ok) {
        if (message.text) printed.push(message.text);
        finish(true);
      } else finish(false, `[The program failed: ${message.text}]`);
    }
  };
  worker.onerror = (event) => finish(false, `[The program failed: ${event.message}]`);
  worker.postMessage({ type: "run", code } satisfies LoopMessage);
  clock();
  return promise;
}

const DESCRIPTION = [
  "Run a short JavaScript program (an async function body: use await and return) that calls your tools, when a task takes many calls whose results you only need to filter, count or combine: only what the program prints or returns comes back to you, the intermediate results do not.",
  "Inside, `await tools.<name>({...})` runs any of your tools, a mounted group's tools included by their own names, with the arguments its schema asks for, and resolves to its text output; a failed or denied call throws an Error with the reason. `print(...)` and `console.log(...)` write the output.",
  "Every call goes through the same checks and approvals as when you call the tool yourself, one at a time, and shows in the user's timeline.",
  `The program has no file system, network, process, imports or timers: everything goes through tools. It cannot call ${[...NOT_FROM_SCRIPTS].join(", ")}.`,
  `Limits: ${SCRIPT_MAX_CALLS} tool calls, ${SCRIPT_OWN_MS / 1000} s of the program's own time (time spent in tool calls does not count). A user's message or Stop ends it; the output so far comes back.`,
].join(" ");

/** `run_code`: its tier is `read`, as it can do nothing alone; each call it makes carries its own tier. */
export function codeTool(host: ScriptHost): HarnessTool {
  return {
    definition: {
      name: CODE_TOOL,
      description: DESCRIPTION,
      parameters: {
        type: "object",
        properties: { code: { type: "string", description: "The program: the body of an async function." } },
        required: ["code"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args, context) {
      const code = stringArg(args, "code");
      if (code.trim() === "") throw new ToolError("code is empty.");
      return {
        summary: commandSummary(code),
        run: () =>
          runScript(code, {
            host,
            callId: context.callId ?? "run_code",
            signal: context.signal,
            ...(context.steered ? { steered: context.steered } : {}),
          }),
      };
    },
  };
}
