/**
 * The `task` tool: the agent hands independent pieces of work to helper agents. Each helper is a fresh
 * loop with its own messages (the engine runs it); up to `MAX_PARALLEL_HELPERS` run at the same time, and
 * the tool returns every helper's final answer.
 */
import type { HarnessTool } from "./tools.ts";

export const MAX_PARALLEL_HELPERS = 4;
const MAX_TASKS = 8;

export interface HelperTask {
  name: string;
  prompt: string;
}

/** Runs one helper to its end and returns its final answer. */
export type RunHelper = (task: HelperTask, write: boolean) => Promise<string>;

/** `work` for every item, at most `limit` at a time; results keep the items' order. */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function taskTool(runHelper: RunHelper): HarnessTool {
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
    async prepare(args) {
      const write = args.write === true;
      const taken = new Set<string>();
      // Names tag the helpers' events, so each must be unique within the call.
      const tasks = (args.tasks as HelperTask[]).map((task) => {
        const base = task.name.trim().replace(/\s+/g, "-") || "helper";
        let name = base;
        for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
        taken.add(name);
        return { name, prompt: task.prompt };
      });
      return {
        summary: `${tasks.length} helper(s)${write ? " that may change files" : ""}: ${tasks.map((t) => t.name).join(", ")}`,
        async run() {
          const answers = await mapLimited(tasks, MAX_PARALLEL_HELPERS, (task) =>
            runHelper(task, write).catch(
              (error: unknown) =>
                `The helper failed: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
          return {
            ok: true,
            output: tasks.map((task, index) => `## ${task.name}\n${answers[index]}`).join("\n\n"),
          };
        },
      };
    },
  };
}
