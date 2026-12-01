/**
 * Recorded flows (ADR 0026, beyond the phases): the way from a page to a state of it (a dialog open, a form
 * filled), recorded by the owner in the preview pane or saved by the agent from its own steps, kept per
 * conversation. Either plays one again: the owner after a reload put the page back at its start, the agent
 * to reach the state a pin is about before it checks its change.
 */
import type { Database } from "bun:sqlite";
import type { UiCall, UiFlow, UiFlowStep } from "@cockpit/protocol";
import { RequestError } from "./runs.ts";

export const UI_FLOWS_MIGRATION = `CREATE TABLE ui_flows (
     id TEXT PRIMARY KEY,
     conversation TEXT NOT NULL,
     name TEXT NOT NULL,
     flow TEXT NOT NULL,
     UNIQUE (conversation, name)
   ) WITHOUT ROWID;
   CREATE TRIGGER ui_flows_chat_gone AFTER DELETE ON chats BEGIN
     DELETE FROM ui_flows WHERE conversation = 'chat:' || old.id;
   END;
   CREATE TRIGGER ui_flows_run_gone AFTER DELETE ON runs BEGIN
     DELETE FROM ui_flows WHERE conversation = 'run:' || old.id;
   END;`;

export interface UiFlowStore {
  list(conversation: string): UiFlow[];
  get(flowId: string): UiFlow | undefined;
  put(flow: UiFlow): void;
  delete(flowId: string): boolean;
}

export function uiFlowStore(db: Database): UiFlowStore {
  const list = db.query<{ flow: string }, [string]>(
    "SELECT flow FROM ui_flows WHERE conversation = ? ORDER BY name COLLATE NOCASE",
  );
  const get = db.query<{ flow: string }, [string]>("SELECT flow FROM ui_flows WHERE id = ?");
  const put = db.query(
    `INSERT INTO ui_flows (id, conversation, name, flow) VALUES ($id, $conversation, $name, $flow)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, flow = excluded.flow`,
  );
  const remove = db.query("DELETE FROM ui_flows WHERE id = ?");
  return {
    list: (conversation) => list.all(conversation).map((row) => JSON.parse(row.flow) as UiFlow),
    get(flowId) {
      const row = get.get(flowId);
      return row ? (JSON.parse(row.flow) as UiFlow) : undefined;
    },
    put(flow) {
      put.run({
        $id: flow.id,
        $conversation: flow.conversation,
        $name: flow.name,
        $flow: JSON.stringify(flow),
      });
    },
    delete: (flowId) => remove.run(flowId).changes > 0,
  };
}

const quote = (text: string) => JSON.stringify(text.length > 80 ? `${text.slice(0, 79)}…` : text);

/** One step in a line, as the agent reads it. */
export function stepText(step: UiFlowStep): string {
  const where = step.selector
    ? `${step.selector}${step.text && step.op !== "type" ? ` (${quote(step.text)})` : step.field ? ` (${quote(step.field)})` : ""}`
    : step.field
      ? quote(step.field)
      : step.text
        ? quote(step.text)
        : "";
  switch (step.op) {
    case "navigate":
      return `go to ${step.url ?? ""}`;
    case "type":
      return `type ${quote(step.text ?? "")} into ${where || "the focused field"}`;
    case "press":
      return `press ${step.key ?? "Enter"}${step.selector ? ` in ${step.selector}` : ""}`;
    case "scroll":
      return where ? `scroll to ${where}` : `scroll by ${step.dy ?? 0} px`;
    case "wait":
      return `wait for ${where}`;
    default:
      return `${step.op} ${where}`;
  }
}

/** The flows as the agent reads them with `ui_flows list`. */
export function flowsText(flows: readonly UiFlow[]): string {
  if (flows.length === 0) return "No recorded flows in this conversation.";
  return flows
    .map((flow) =>
      [
        `Flow ${quote(flow.name)} (recorded by the ${flow.by === "owner" ? "user" : "agent"}), from ${flow.start}:`,
        ...flow.steps.map((step, index) => `   ${index + 1}. ${stepText(step)}`),
      ].join("\n"),
    )
    .join("\n");
}

/** How a flow's play ended: the steps done, and the one that failed. */
export interface FlowOutcome {
  done: number;
  failed?: { index: number; step: UiFlowStep; error: string };
}

/** How long a step waits for its element to appear (a dialog sliding in) before it is tried anyway. */
const STEP_WAIT_MS = 5_000;

/**
 * Plays a flow with `call` (the pane, or the headless browser): opens its start, then each step in turn.
 * A step whose selector no longer matches is tried again by its visible text or field label.
 */
export async function runFlow(
  flow: Pick<UiFlow, "name" | "start" | "steps">,
  call: (call: UiCall) => Promise<unknown>,
  signal?: AbortSignal,
): Promise<FlowOutcome> {
  const total = flow.steps.length;
  const label = (n: number) => `${flow.name} · ${n}/${total}`;
  // The start loaded anew, even when the page is there already: a flow begins from a fresh page.
  await call({ op: "navigate", url: flow.start, label: label(0), actor: "flow" }).catch(() =>
    call({ op: "open", url: flow.start, label: label(0), actor: "flow" }),
  );
  for (const [index, step] of flow.steps.entries()) {
    if (signal?.aborted) return { done: index, failed: { index, step, error: "Stopped." } };
    const base: UiCall = { ...step, label: label(index + 1), actor: "flow" };
    try {
      if (step.selector && step.op !== "navigate" && step.op !== "wait")
        // Not found in time is no failure here: the step itself says what is missing.
        await call({ op: "wait", selector: step.selector, timeoutMs: STEP_WAIT_MS }).catch(() => undefined);
      try {
        await call(base);
      } catch (error) {
        const byName = step.op === "type" ? step.field : step.op === "press" ? undefined : step.text;
        if (!step.selector || !byName) throw error;
        const { selector: _selector, ...rest } = base;
        await call(step.op === "type" ? { ...rest, field: byName } : { ...rest, text: byName });
      }
    } catch (error) {
      return {
        done: index,
        failed: { index, step, error: error instanceof Error ? error.message : String(error) },
      };
    }
  }
  return { done: total };
}

/** A flow's outcome in a line or two, for the agent or an error the owner reads. */
export function outcomeText(flow: Pick<UiFlow, "name" | "steps">, outcome: FlowOutcome): string {
  if (!outcome.failed) return `Played the flow ${quote(flow.name)}: all ${flow.steps.length} steps.`;
  const { index, step, error } = outcome.failed;
  return `The flow ${quote(flow.name)} stopped at step ${index + 1} of ${flow.steps.length} (${stepText(step)}): ${error}`;
}

/** A conversation's flows, kept by the service; `changed` tells the conversation's owner. */
export class UiFlows {
  readonly #store: UiFlowStore;
  readonly #changed: (conversation: string, flows: UiFlow[]) => void;

  constructor(store: UiFlowStore, changed: (conversation: string, flows: UiFlow[]) => void) {
    this.#store = store;
    this.#changed = changed;
  }

  list(conversation: string): UiFlow[] {
    return this.#store.list(conversation);
  }

  /** The flow of that name in the conversation, ignoring case. */
  named(conversation: string, name: string): UiFlow | undefined {
    const wanted = name.trim().toLowerCase();
    return this.list(conversation).find((flow) => flow.name.toLowerCase() === wanted);
  }

  /** Saves a flow under its name, replacing one of the same name; returns its id. */
  save(
    conversation: string,
    input: { name: string; start: string; steps: UiFlowStep[]; by: UiFlow["by"] },
  ): string {
    const at = new Date().toISOString();
    const same = this.named(conversation, input.name);
    const flow: UiFlow = {
      id: same?.id ?? crypto.randomUUID(),
      conversation,
      name: input.name.trim(),
      start: input.start,
      steps: input.steps,
      by: input.by,
      createdAt: same?.createdAt ?? at,
      updatedAt: at,
    };
    this.#store.put(flow);
    this.#tell(conversation);
    return flow.id;
  }

  /** A flow of one of `may`'s conversations; others are refused as if missing. */
  get(flowId: string, may: (conversation: string) => boolean): UiFlow {
    const flow = this.#store.get(flowId);
    if (!flow || !may(flow.conversation)) throw new RequestError("This flow no longer exists.");
    return flow;
  }

  delete(flowId: string, may: (conversation: string) => boolean): void {
    const flow = this.get(flowId, may);
    this.#store.delete(flow.id);
    this.#tell(flow.conversation);
  }

  #tell(conversation: string): void {
    this.#changed(conversation, this.list(conversation));
  }
}
