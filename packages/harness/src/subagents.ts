/**
 * The `task` tool: the agent hands independent pieces of work to helper agents. Each helper is a fresh
 * loop with its own messages (the engine runs it); up to `MAX_PARALLEL_HELPERS` run at the same time, and
 * the tool returns every helper's final answer.
 */
import type { RunEvent } from "@cockpit/protocol";
import { ToolError } from "./paths.ts";
import type { HarnessTool, ToolOutcome } from "./tools.ts";

export const MAX_PARALLEL_HELPERS = 4;
const MAX_TASKS = 8;

export interface HelperTask {
  name: string;
  prompt: string;
  tools?: string[];
}

/** Runs one helper to its end and returns its final answer. */
export type RunHelper = (task: HelperTask, write: boolean, batchId: string) => Promise<string>;

interface Assignment extends HelperTask {
  dependsOn: number[];
}

async function runBatch(
  tasks: Assignment[],
  write: boolean,
  runHelper: RunHelper,
  signal: AbortSignal,
  emit?: (event: RunEvent) => void,
): Promise<ToolOutcome> {
  const batchId = crypto.randomUUID();
  emit?.({
    kind: "helper_batch",
    batchId,
    assignments: tasks.map(({ name, dependsOn }) => ({
      name,
      dependsOn: dependsOn.map((i) => (tasks[i] as Assignment).name),
    })),
  });
  const results = new Map<number, ToolOutcome>();
  const running = new Map<number, Promise<void>>();
  const execute = async (task: Assignment, index: number): Promise<void> => {
    const state = (value: Extract<RunEvent, { kind: "helper_state" }>["state"]) =>
      emit?.({ kind: "helper_state", batchId, name: task.name, state: value });
    try {
      const blocked = task.dependsOn.find((dep) => !results.get(dep)?.ok);
      if (blocked !== undefined) {
        results.set(index, { ok: false, output: `Blocked by ${tasks[blocked]?.name}.` });
        state("blocked");
        return;
      }
      signal.throwIfAborted();
      state("working");
      const context = task.dependsOn.map((dep) => `${tasks[dep]?.name}: ${results.get(dep)?.output}`);
      const prompt = context.length
        ? `${task.prompt}\n\nPrerequisite results:\n${context.join("\n\n")}`
        : task.prompt;
      results.set(index, { ok: true, output: await runHelper({ ...task, prompt }, write, batchId) });
      state("done");
    } catch (error) {
      results.set(index, { ok: false, output: error instanceof Error ? error.message : String(error) });
      state("failed");
    }
  };
  while (results.size < tasks.length) {
    for (const [index, task] of tasks.entries()) {
      if (running.size >= MAX_PARALLEL_HELPERS) break;
      if (running.has(index) || results.has(index) || !task.dependsOn.every((dep) => results.has(dep)))
        continue;
      running.set(
        index,
        execute(task, index).finally(() => running.delete(index)),
      );
    }
    await Promise.race(running.values());
  }
  return {
    ok: [...results.values()].every((result) => result.ok),
    output: tasks.map((task, i) => `## ${task.name}\n${results.get(i)?.output}`).join("\n\n"),
  };
}

export function taskTool(runHelper: RunHelper, emit?: (event: RunEvent) => void): HarnessTool {
  return {
    definition: {
      name: "task",
      description:
        `Start helper agents for independent work; up to ${MAX_PARALLEL_HELPERS} run at the same time. ` +
        "Each starts with an empty context: its prompt must say everything it needs (goal, paths, what to " +
        "report). Helpers read and search only, unless write is true; then their changes need the user's " +
        "approval like yours. Returns each helper's final answer.",
      parameters: {
        type: "object",
        properties: {
          tasks: {
            type: "array",
            minItems: 1,
            maxItems: MAX_TASKS,
            items: {
              type: "object",
              properties: {
                name: { type: "string", minLength: 1, description: "A short name, e.g. find-config." },
                prompt: { type: "string", minLength: 1, description: "The complete task for this helper." },
                tools: {
                  type: "array",
                  items: { type: "string", minLength: 1 },
                  description:
                    "Send only these tool schemas to this helper. Use [] for reasoning without tools. Never grants permissions.",
                },
                dependsOn: {
                  type: "array",
                  items: { type: "string", minLength: 1 },
                  description:
                    "Names of earlier helpers whose final results this helper needs. Omit for independent work.",
                },
              },
              required: ["name", "prompt"],
              additionalProperties: false,
            },
          },
          write: { type: "boolean", description: "Let the helpers change files. Default: false." },
        },
        required: ["tasks"],
        additionalProperties: false,
      },
    },
    // Starting a helper changes nothing; each of its own calls is approved by its tier.
    tier: "read",
    async prepare(args, context) {
      const write = args.write === true;
      const names = new Map<string, number>();
      const tasks = (args.tasks as (HelperTask & { dependsOn?: string[] })[]).map((task, index) => {
        const name = task.name.trim();
        if (!name || names.has(name)) throw new ToolError("Each helper needs a distinct nonempty name.");
        const dependsOn = Array.from(new Set(task.dependsOn), (dep) => {
          const found = names.get(dep.trim());
          if (found === undefined) throw new ToolError(`${name}: "${dep}" must name an earlier helper.`);
          return found;
        });
        names.set(name, index);
        return { ...task, name, dependsOn };
      });
      return {
        summary: `${tasks.length} helper(s)${write ? " that may change files" : ""}: ${tasks.map((t) => t.name).join(", ")}`,
        run: () => runBatch(tasks, write, runHelper, context.signal, emit),
      };
    },
  };
}
