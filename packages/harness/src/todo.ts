/**
 * The agent's plan: a short list of steps it keeps up to date with the `todo` tool. Every change goes
 * out as a `todo` run event carrying the whole list, which the run view pins above the timeline.
 */
import type { TodoItem } from "@vidar/protocol";
import { ToolError } from "./paths.ts";
import type { HarnessTool } from "./tools.ts";

const STATUSES = ["pending", "in_progress", "done", "dropped"] as const;
const MARK: Record<TodoItem["status"], string> = {
  pending: "[ ]",
  in_progress: "[~]",
  done: "[x]",
  dropped: "[-]",
};

/** The list as the model reads it back. */
export function renderTodo(items: readonly TodoItem[]): string {
  if (items.length === 0) return "The plan is empty.";
  return items.map((item, index) => `${index + 1}. ${MARK[item.status]} ${item.text}`).join("\n");
}

export interface Todo {
  tool: HarnessTool;
  items(): readonly TodoItem[];
  /** Empties the plan, e.g. when the user cleared the conversation. */
  clear(): void;
  /** Replaces the plan with the user's version (edited in the app). */
  set(items: readonly TodoItem[]): void;
}

/** A plan for one agent; `onChange` gets the whole list after each change. */
export function createTodo(onChange: (items: readonly TodoItem[]) => void): Todo {
  let items: readonly TodoItem[] = [];
  const tool: HarnessTool = {
    definition: {
      name: "todo",
      description:
        "Keep your plan for the current work. items replaces the whole list; mark changes the status of " +
        "items by number (1 is the first). dropped marks a step you will not do now: say why in your answer. " +
        "The user sees the plan. Returns the plan as it is now.",
      parameters: {
        type: "object",
        properties: {
          items: {
            type: "array",
            description: "The new plan, in order. Replaces the old one.",
            items: {
              type: "object",
              properties: {
                text: { type: "string", minLength: 1, description: "One step, in a few words." },
                status: { type: "string", enum: [...STATUSES], description: "Default: pending." },
              },
              required: ["text"],
              additionalProperties: false,
            },
          },
          mark: {
            type: "array",
            description: "Status changes, applied after items.",
            items: {
              type: "object",
              properties: {
                item: { type: "integer", minimum: 1, description: "Number of the step, 1 is the first." },
                status: { type: "string", enum: [...STATUSES] },
              },
              required: ["item", "status"],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      if (args.items === undefined && args.mark === undefined) {
        throw new ToolError("Give items to set the plan, mark to change steps, or both.");
      }
      // Validation already checked the shapes; work out the new list here so a bad mark changes nothing.
      let next: TodoItem[] = Array.isArray(args.items)
        ? (args.items as { text: string; status?: TodoItem["status"] }[]).map((item) => ({
            text: item.text.trim(),
            status: item.status ?? "pending",
          }))
        : [...items];
      for (const change of Array.isArray(args.mark)
        ? (args.mark as { item: number; status: TodoItem["status"] }[])
        : []) {
        const current = next[change.item - 1];
        if (current === undefined) {
          throw new ToolError(`There is no step ${change.item}; the plan has ${next.length}.`);
        }
        next = next.with(change.item - 1, { ...current, status: change.status });
      }
      return {
        summary: `plan with ${next.length} steps`,
        async run() {
          items = next;
          onChange(items);
          return { ok: true, output: renderTodo(items) };
        },
      };
    },
  };
  return {
    tool,
    items: () => items,
    clear() {
      if (items.length === 0) return;
      items = [];
      onChange(items);
    },
    set(next) {
      items = next.map((item) => ({ text: item.text.trim(), status: item.status }));
      onChange(items);
    },
  };
}
