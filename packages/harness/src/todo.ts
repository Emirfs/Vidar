/**
 * The agent's plan: a short list of steps it keeps up to date with the `todo` tool. Every change goes
 * out as a `todo` run event carrying the whole list, which the run view pins above the timeline.
 *
 * The gates (ADR 0041) hold the plan to what it claims: with `checks` every open step says how it will be
 * shown to work; with `proof` a step becomes done only with proof, and a desktop or phone step only after
 * the agent pictured the page at that width. A step that was built but could not be checked is `untried`,
 * with the reason.
 */
import type { TodoItem } from "@vidar/protocol";
import { DESKTOP_MIN_WIDTH, PHONE_MAX_WIDTH } from "./gates.ts";
import { ToolError } from "./paths.ts";
import type { HarnessTool } from "./tools.ts";

const STATUSES = ["pending", "in_progress", "done", "dropped", "untried"] as const;
const MARK: Record<TodoItem["status"], string> = {
  pending: "[ ]",
  in_progress: "[~]",
  done: "[x]",
  dropped: "[-]",
  untried: "[?]",
};

/** How much of a proof or reason the model reads back; the event keeps it whole. */
const RENDER_CHARS = 160;
const clip = (text: string): string =>
  text.length <= RENDER_CHARS ? text : `${text.slice(0, RENDER_CHARS)}…`;

/** The list as the model reads it back. */
export function renderTodo(items: readonly TodoItem[]): string {
  if (items.length === 0) return "The plan is empty.";
  return items
    .map((item, index) => {
      const parts = [`${index + 1}. ${MARK[item.status]} ${item.text}`];
      if (item.surfaces?.length) parts.push(`(${item.surfaces.join(", ")})`);
      if (item.check) parts.push(`— check: ${clip(item.check)}`);
      if (item.status === "done" && item.proof) parts.push(`— proof: ${clip(item.proof)}`);
      if ((item.status === "untried" || item.status === "dropped") && item.reason)
        parts.push(`— ${item.status === "untried" ? "not tried" : "dropped"}: ${clip(item.reason)}`);
      return parts.join(" ");
    })
    .join("\n");
}

/** What the gates ask of the plan; every answer is read at the moment of the change. */
export interface TodoGates {
  /** Every open step says how it will be checked. */
  checks(): boolean;
  /** Done needs proof, and a picture at the width for desktop and phone steps. */
  proof(): boolean;
  /** Widths (CSS px) of the pictures taken for the current message of the owner. */
  pictured(): readonly number[];
}

export interface Todo {
  tool: HarnessTool;
  items(): readonly TodoItem[];
  /** Empties the plan, e.g. when the user cleared the conversation. */
  clear(): void;
  /** Replaces the plan with the user's version (edited in the app) or the review's; no gate applies. */
  set(items: readonly TodoItem[]): void;
}

/** A step as the model writes it, before the gates. */
interface StepInput {
  text: string;
  status?: TodoItem["status"];
  surfaces?: string[];
  check?: string;
  proof?: string;
  reason?: string;
}

interface MarkInput {
  item: number;
  status: TodoItem["status"];
  proof?: string;
  reason?: string;
}

/** Only the fields that hold something: an empty check or proof is no check or proof. */
function tidy(step: StepInput): TodoItem {
  const surfaces = [
    ...new Set((step.surfaces ?? []).map((surface) => surface.trim().toLowerCase()).filter(Boolean)),
  ];
  const text = (value: string | undefined) => value?.trim() || undefined;
  const check = text(step.check);
  const proof = text(step.proof);
  const reason = text(step.reason);
  return {
    text: step.text.trim(),
    status: step.status ?? "pending",
    ...(surfaces.length > 0 ? { surfaces } : {}),
    ...(check ? { check } : {}),
    ...(proof ? { proof } : {}),
    ...(reason ? { reason } : {}),
  };
}

/** A user's or the review's version keeps what the steps carry. */
const copy = (item: TodoItem): TodoItem => tidy(item);

const isOpen = (item: TodoItem): boolean => item.status === "pending" || item.status === "in_progress";

/**
 * The gates' objections to `next`, one line per step; `before` is the plan it replaces, so a step that was
 * already done (proven in an earlier message) is not asked for its picture again.
 */
function objections(
  next: readonly TodoItem[],
  before: readonly TodoItem[],
  gates: TodoGates | undefined,
): string[] {
  const problems: string[] = [];
  const wasDone = (item: TodoItem, index: number): boolean => {
    const same = before[index]?.text === item.text ? before[index] : before.find((b) => b.text === item.text);
    return same?.status === "done";
  };
  const pictured = gates?.pictured() ?? [];
  for (const [index, item] of next.entries()) {
    const n = index + 1;
    if (item.text === "") problems.push(`Step ${n} has no text.`);
    if (gates?.checks() && isOpen(item) && !item.check)
      problems.push(
        `Step ${n} ("${item.text}") has no check: say how it will be shown to work (a test, a picture at a width, a command's output, a file).`,
      );
    if (item.status === "untried" && !item.reason)
      problems.push(`Step ${n} is untried without a reason: say why it could not be checked.`);
    if (item.status !== "done" || !gates?.proof() || wasDone(item, index)) continue;
    if (!item.proof) {
      problems.push(
        `Step ${n} ("${item.text}") is done without proof: give what shows it works (a test's result, a picture, a file and line, a tool result, the owner's words), or mark it untried with the reason.`,
      );
      continue;
    }
    const surfaces = item.surfaces ?? [];
    if (surfaces.includes("desktop") && !pictured.some((width) => width >= DESKTOP_MIN_WIDTH))
      problems.push(
        `Step ${n} ("${item.text}") shows on the desktop: take a picture of the page at ${DESKTOP_MIN_WIDTH} px or wider first (ui_responsive or ui_screenshot), or mark it untried with the reason.`,
      );
    if (surfaces.includes("phone") && !pictured.some((width) => width <= PHONE_MAX_WIDTH))
      problems.push(
        `Step ${n} ("${item.text}") shows on the phone: take a picture of the page at ${PHONE_MAX_WIDTH} px or narrower first (ui_responsive), or mark it untried with the reason.`,
      );
  }
  return problems;
}

const stepProperties = {
  text: { type: "string", minLength: 1, description: "One step, in a few words." },
  status: { type: "string", enum: [...STATUSES], description: "Default: pending." },
  surfaces: {
    type: "array",
    items: { type: "string" },
    description:
      "Where the step changes or shows up: desktop, phone, service, bot, device, text (the app's English and Turkish), docs, or another word.",
  },
  check: {
    type: "string",
    description:
      "How the step will be shown to work, e.g. `bun test apps/service/src/x.test.ts` or a picture at 375 px.",
  },
  proof: { type: "string", description: "With done: what showed it works." },
  reason: { type: "string", description: "With untried or dropped: why." },
} as const;

/** A plan for one agent; `onChange` gets the whole list after each change. */
export function createTodo(onChange: (items: readonly TodoItem[]) => void, gates?: TodoGates): Todo {
  let items: readonly TodoItem[] = [];
  const tool: HarnessTool = {
    definition: {
      name: "todo",
      description:
        "Keep your plan for the current work. items replaces the whole list; mark changes the status of " +
        "items by number (1 is the first). A step may name its surfaces and a check (how it will be shown to " +
        "work), and done may carry proof (what showed it works); when the owner's gates ask for them, a " +
        "refused change says what is missing. untried marks a step you built but could not check, with the " +
        "reason; dropped one you will not do now, with the reason. The user sees the plan. Returns the plan " +
        "as it is now.",
      parameters: {
        type: "object",
        properties: {
          items: {
            type: "array",
            description: "The new plan, in order. Replaces the old one.",
            items: {
              type: "object",
              properties: stepProperties,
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
                proof: stepProperties.proof,
                reason: stepProperties.reason,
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
      // Validation already checked the shapes; work out the new list here so a refused change changes nothing.
      let next: TodoItem[] = Array.isArray(args.items)
        ? (args.items as StepInput[]).map((step) => {
            const item = tidy(step);
            // A step sent again as done keeps the proof it was proven with.
            const earlier = items.find((old) => old.text === item.text && old.status === "done");
            return item.status === "done" && !item.proof && earlier?.proof
              ? { ...item, proof: earlier.proof }
              : item;
          })
        : [...items];
      for (const change of Array.isArray(args.mark) ? (args.mark as MarkInput[]) : []) {
        const current = next[change.item - 1];
        if (current === undefined) {
          throw new ToolError(`There is no step ${change.item}; the plan has ${next.length}.`);
        }
        const { proof: _proof, reason: _reason, ...rest } = current;
        next = next.with(
          change.item - 1,
          tidy({
            ...rest,
            status: change.status,
            ...(change.proof !== undefined
              ? { proof: change.proof }
              : current.proof
                ? { proof: current.proof }
                : {}),
            ...(change.reason !== undefined
              ? { reason: change.reason }
              : current.reason
                ? { reason: current.reason }
                : {}),
          }),
        );
      }
      const problems = objections(next, items, gates);
      if (problems.length > 0)
        throw new ToolError(["The plan was not changed:", ...problems.map((p) => `- ${p}`)].join("\n"));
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
      items = next.map(copy);
      onChange(items);
    },
  };
}
