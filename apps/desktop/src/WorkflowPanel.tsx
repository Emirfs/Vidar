/**
 * The Flow panel: what the agent is doing in a conversation, live. The plan's steps with the tool calls
 * made during each (a `tool_call`'s `step` names the plan item that was in progress), the helpers of the
 * current turn, and one line with what happens now, the model, tokens and cost. Built only from the
 * events the thread already has; opened per conversation from the pane header and remembered per device.
 */
import { type PaneView, type RunEvent, type RunStatus, type TodoItem, toolInputLine } from "@vidar/protocol";
import { type ReactNode, useMemo, useRef, useSyncExternalStore } from "react";
import { type HelperActivity, HelperGraph } from "./HelperGraph.tsx";
import { msg, t } from "./i18n.tsx";
import { IconButton } from "./keys.tsx";
import { useLeaving } from "./motion.ts";
import type { CardHost } from "./RunView.tsx";
import { formatCost, formatTokens, newTokens, StatusMark, useNow } from "./ui.tsx";

type Of<K extends RunEvent["kind"]> = Extract<RunEvent, { kind: K }>;

/** One event of a conversation's timeline with its place and time; a chat's user messages come as `message` events. */
export interface FlowEntry {
  seq: number;
  at: string;
  event: RunEvent;
}

// --- Open or closed, per conversation, in this device's localStorage -------------------------------

const FLOW_KEY = "vidar.flowOpen";
const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cachedOpen: ReadonlySet<string> = new Set();

function openSet(): ReadonlySet<string> {
  const raw = localStorage.getItem(FLOW_KEY);
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      cachedOpen = new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []);
    } catch {
      cachedOpen = new Set();
    }
  }
  return cachedOpen;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another window of the app on this device toggled it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === FLOW_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function setFlowOpen(key: string, open: boolean): void {
  const next = new Set(openSet());
  if (open) next.add(key);
  else next.delete(key);
  localStorage.setItem(FLOW_KEY, JSON.stringify([...next]));
  for (const listener of listeners) listener();
}

/** The conversation a pane shows, as the panel's storage key; other pages have no flow. */
function flowKey(view: PaneView): string | undefined {
  if (view.page === "chat") return `chat:${view.chatId}`;
  if (view.page === "run") return `run:${view.runId}`;
  return undefined;
}

export function useFlowOpen(key: string): [boolean, (open: boolean) => void] {
  const open = useSyncExternalStore(subscribe, openSet).has(key);
  return [open, (next) => setFlowOpen(key, next)];
}

const FlowIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="3.5" cy="3.5" r="1.5" />
    <circle cx="3.5" cy="12.5" r="1.5" />
    <path d="M3.5 5v6M7 3.5h6.5M7 8h6.5M9 12.5h4.5M3.5 8H5" />
  </svg>
);

/** The pane header's switch for a chat's or run's Flow panel. */
export function FlowButton({ view }: { view: PaneView }) {
  const key = flowKey(view);
  const [open, setOpen] = useFlowOpen(key ?? "");
  if (key === undefined) return null;
  return (
    <IconButton
      label={open ? t("Hide the agent's flow") : t("Show the agent's flow")}
      pressed={open}
      onClick={() => setOpen(!open)}
    >
      <FlowIcon />
    </IconButton>
  );
}

/**
 * A conversation with its Flow panel: beside the thread when the pane is wide, above it when narrow (the
 * `flow` container query). The thread stays mounted whether the panel is open or not.
 */
export function FlowLayout({
  panel,
  children,
  focus = false,
}: {
  panel: ReactNode;
  children: ReactNode;
  /** An artifact has the main stage: the thread is a narrow column beside it (ADR 0043). */
  focus?: boolean;
}) {
  // A panel that closes slides out before it goes (ADR 0043).
  const shown = useLeaving(panel);
  return (
    <div className="flow-host" data-focus={focus ? "true" : undefined}>
      <div className="flow-split">
        {shown}
        <div className="flow-main">{children}</div>
      </div>
    </div>
  );
}

// --- What the timeline says -------------------------------------------------------------------------

type CallState = "running" | "ok" | "failed" | "approval" | "stopped";

interface FlowCall {
  seq: number;
  at: string;
  call: Of<"tool_call">;
  step: string | undefined;
  result?: { at: string; ok: boolean } | undefined;
  approval?: { event: Of<"approval">; resolved: boolean } | undefined;
}

interface StepTime {
  since?: string;
  until?: string;
}

interface Flow {
  plan: readonly TodoItem[] | undefined;
  /** The first plan of this turn; calls without a step before it were made before the plan. */
  firstTodoSeq: number | undefined;
  stepTimes: ReadonlyMap<string, StepTime>;
  calls: readonly FlowCall[];
  batches: readonly Of<"helper_batch">[];
  activity: ReadonlyMap<string, ReadonlyMap<string, HelperActivity>>;
  model: string | undefined;
  /** When the latest event of the turn arrived: "thinking since". */
  lastAt: string | undefined;
}

function buildFlow(entries: readonly FlowEntry[]): Flow {
  let turnStart = 0;
  entries.forEach(({ event }, i) => {
    if (event.kind === "message" && event.role === "user") turnStart = i;
  });
  let plan: readonly TodoItem[] | undefined;
  let firstTodoSeq: number | undefined;
  let model: string | undefined;
  const stepTimes = new Map<string, StepTime>();
  let previous = new Map<string, TodoItem["status"]>();
  const calls: FlowCall[] = [];
  const byId = new Map<string, FlowCall>();
  const approvals = new Map<string, FlowCall["approval"]>();
  const batches: Of<"helper_batch">[] = [];
  const activity = new Map<string, Map<string, HelperActivity>>();
  entries.forEach(({ seq, at, event }, i) => {
    const inTurn = i >= turnStart;
    switch (event.kind) {
      case "todo": {
        // A step's time runs from the plan that set it in progress to the plan that marked it done.
        const next = new Map<string, TodoItem["status"]>();
        for (const item of event.items) {
          const was = previous.get(item.text);
          next.set(item.text, item.status);
          const time = stepTimes.get(item.text) ?? {};
          if (item.status === "in_progress" && was !== "in_progress") stepTimes.set(item.text, { since: at });
          else if (item.status === "done" && was !== "done") stepTimes.set(item.text, { ...time, until: at });
          else if (item.status === "pending") stepTimes.delete(item.text);
        }
        previous = next;
        plan = event.items;
        if (inTurn && firstTodoSeq === undefined) firstTodoSeq = seq;
        break;
      }
      case "model":
        model = event.model;
        break;
      case "usage":
        if (!event.helper) model = event.model;
        break;
      case "tool_call":
        if (inTurn) {
          // `step`: the plan item in progress when the call started (absent before a plan, or for engines without one).
          const step =
            "step" in event && typeof event.step === "string" && event.step !== "" ? event.step : undefined;
          const call: FlowCall = { seq, at, call: event, step };
          calls.push(call);
          byId.set(event.callId, call);
        }
        break;
      case "tool_result": {
        const call = byId.get(event.callId);
        if (call) call.result = { at, ok: event.ok };
        break;
      }
      case "approval": {
        // The Vidar engine asks with the call's id; other engines' approvals stay off the calls.
        const call = byId.get(event.approvalId);
        if (call) {
          call.approval = { event, resolved: false };
          approvals.set(event.approvalId, call.approval);
        }
        break;
      }
      case "approval_resolved": {
        const approval = approvals.get(event.approvalId);
        if (approval) approval.resolved = true;
        break;
      }
      case "helper_batch":
        if (inTurn) {
          batches.push(event);
          activity.set(event.batchId, new Map(event.assignments.map(({ name }) => [name, {}])));
        }
        break;
      case "helper_state": {
        const helper = activity.get(event.batchId)?.get(event.name);
        if (helper) helper.state = event.state;
        break;
      }
    }
    if (event.kind === "usage" && event.helper) {
      const helper = activity.get(event.helper.batchId)?.get(event.helper.name);
      if (helper)
        helper.tokens =
          (helper.tokens ?? 0) + event.inputTokens + event.outputTokens + event.cacheWriteTokens;
    }
  });
  return {
    plan,
    firstTodoSeq,
    stepTimes,
    calls,
    batches,
    activity,
    model,
    lastAt: entries.at(-1)?.at,
  };
}

function callState(call: FlowCall, atRest: boolean, pendingIds: ReadonlySet<string>): CallState {
  if (call.result) return call.result.ok ? "ok" : "failed";
  if (call.approval && !call.approval.resolved && (pendingIds.has(call.approval.event.approvalId) || !atRest))
    return "approval";
  return atRest ? "stopped" : "running";
}

const CALL_LABEL: Record<CallState, string> = {
  running: msg("Running"),
  ok: msg("Done"),
  failed: msg("Failed"),
  approval: msg("Waiting for approval"),
  stopped: msg("No result"),
};

const CALL_MARK: Record<CallState, RunStatus> = {
  running: "working",
  ok: "idle",
  failed: "failed",
  approval: "waiting",
  stopped: "cancelled",
};

/** "12 s", "3 min 4 s", "2 h 5 min": precise to the second while it is short. */
function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return t("{n} s", { n: seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t("{m} min {s} s", { m: minutes, s: seconds % 60 });
  return t("{h} h {m} min", { h: Math.floor(minutes / 60), m: minutes % 60 });
}

/** Time from `since` to now, ticking; only mounted while something runs. */
function Ticking({ since }: { since: string }) {
  const now = useNow(1000);
  return <>{formatElapsed(now - Date.parse(since))}</>;
}

function Duration({ since, until, live }: { since: string; until: string | undefined; live: boolean }) {
  return (
    <span className="flow-time">
      {until !== undefined ? (
        formatElapsed(Date.parse(until) - Date.parse(since))
      ) : live ? (
        <Ticking since={since} />
      ) : null}
    </span>
  );
}

const PLAN_MARK: Record<TodoItem["status"], string> = {
  pending: "○",
  in_progress: "◐",
  done: "●",
  dropped: "⊘",
  untried: "◌",
};
const PLAN_LABEL: Record<TodoItem["status"], string> = {
  pending: msg("Not started"),
  in_progress: msg("In progress"),
  done: msg("Done"),
  dropped: msg("Dropped"),
  untried: msg("Not tried"),
};

function CallRow({
  call,
  state,
  live,
  onJump,
}: {
  call: FlowCall;
  state: CallState;
  live: boolean;
  onJump: (seq: number) => void;
}) {
  const line = call.approval ? call.approval.event.summary.split("\n", 1)[0] : toolInputLine(call.call.input);
  return (
    <li>
      <button
        type="button"
        className="flow-call"
        data-state={state}
        title={`${t(CALL_LABEL[state])} · ${t("show it in the conversation")}`}
        onClick={() => onJump(call.seq)}
      >
        <StatusMark status={CALL_MARK[state]} />
        <span className="visually-hidden">{t(CALL_LABEL[state])}: </span>
        {call.call.agent && <span className="agent-tag">{call.call.agent}</span>}
        <span className="flow-call-name">{call.call.name}</span>
        <code className="flow-call-input">{line}</code>
        {state === "approval" ? (
          <span className="flow-call-wait">{t("Needs you")}</span>
        ) : (
          <Duration since={call.at} until={call.result?.at} live={live && state === "running"} />
        )}
      </button>
    </li>
  );
}

interface Group {
  key: string;
  label: string;
  item?: TodoItem;
  calls: FlowCall[];
}

/** Scrolls the thread to a card and marks it for a moment. */
function jumpTo(from: HTMLElement | null, seq: number): void {
  const card = from?.closest(".pane")?.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
  if (!card) return;
  card.scrollIntoView({ block: "center", behavior: "smooth" });
  card.removeAttribute("data-flash");
  void card.offsetWidth; // restart the animation when the same card is clicked again
  card.setAttribute("data-flash", "true");
  card.addEventListener("animationend", () => card.removeAttribute("data-flash"), { once: true });
}

/**
 * The panel itself. `entries` is the conversation's timeline (a run's events, a chat's event rows plus its
 * user messages); `host` gives its status, model, spend and helpers.
 */
export function WorkflowPanel({
  host,
  entries,
  onClose,
}: {
  host: CardHost;
  entries: readonly FlowEntry[];
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const flow = useMemo(() => buildFlow(entries), [entries]);
  const summary = host.kind === "run" ? host.run : host.chat;
  const status: RunStatus = host.kind === "run" ? host.run.status : host.chat.status;
  const live = status === "working" || status === "starting" || status === "waiting";
  const atRest = !live;
  const pendingIds = new Set(summary.pendingApprovals.map((a) => a.approvalId));
  const states = new Map(flow.calls.map((call) => [call, callState(call, atRest, pendingIds)]));
  const running = flow.calls.findLast((call) => states.get(call) === "running");
  const waitingOn = summary.pendingApprovals[0] ?? summary.pendingQuestions[0];

  const now =
    status === "waiting" ? (
      <>
        {t("Waiting for you")}
        {waitingOn && (
          <span className="flow-now-detail">
            {"tool" in waitingOn ? t("approve {tool}", { tool: waitingOn.tool }) : t("answer a question")}
          </span>
        )}
      </>
    ) : status === "starting" ? (
      t("Starting")
    ) : status === "working" ? (
      running ? (
        <>
          {t("Running")} <code>{running.call.name}</code>
          <span className="flow-now-detail">
            <Ticking since={running.at} />
          </span>
        </>
      ) : (
        <>
          {t("Thinking")}
          {flow.lastAt && (
            <span className="flow-now-detail">
              <Ticking since={flow.lastAt} />
            </span>
          )}
        </>
      )
    ) : status === "failed" ? (
      t("Failed")
    ) : status === "cancelled" ? (
      t("Stopped")
    ) : status === "interrupted" ? (
      t("Paused")
    ) : (
      t("Idle")
    );

  const groups: Group[] = [];
  const stepGroups = new Map<string, Group>();
  for (const item of flow.plan ?? []) {
    const group: Group = { key: `step:${item.text}`, label: item.text, item, calls: [] };
    groups.push(group);
    stepGroups.set(item.text, group);
  }
  const before: Group = {
    key: "before",
    label: flow.plan ? t("Before the plan") : t("Tool calls"),
    calls: [],
  };
  const other: Group = { key: "other", label: t("Other"), calls: [] };
  const earlier = new Map<string, Group>();
  for (const call of flow.calls) {
    if (call.step !== undefined) {
      const group = stepGroups.get(call.step) ?? earlier.get(call.step);
      if (group) group.calls.push(call);
      else earlier.set(call.step, { key: `earlier:${call.step}`, label: call.step, calls: [call] });
    } else if (!flow.plan || (flow.firstTodoSeq !== undefined && call.seq < flow.firstTodoSeq)) {
      before.calls.push(call);
    } else {
      other.calls.push(call);
    }
  }
  const done = flow.plan?.filter((item) => item.status === "done").length ?? 0;
  const model = summary.model ?? flow.model;
  const tokens = newTokens(summary);
  const batchNames = new Set(flow.batches.flatMap((batch) => batch.assignments.map((a) => a.name)));
  const loose = summary.helpers.filter((helper) => !batchNames.has(helper.name));

  const renderCalls = (calls: readonly FlowCall[]) =>
    calls.length > 0 && (
      <ol className="flow-calls">
        {calls.map((call) => (
          <CallRow
            key={call.seq}
            call={call}
            state={states.get(call) ?? "running"}
            live={live}
            onJump={(seq) => jumpTo(panel.current, seq)}
          />
        ))}
      </ol>
    );
  const looseGroup = (group: Group) =>
    group.calls.length > 0 && (
      <section className="flow-group" key={group.key}>
        <h3 className="flow-group-head">{group.label}</h3>
        {renderCalls(group.calls)}
      </section>
    );

  return (
    <aside ref={panel} className="flow-panel" aria-label={t("Agent flow")}>
      <header className="flow-head">
        <p className="flow-now" aria-live="polite">
          <StatusMark status={status} />
          <strong>{now}</strong>
        </p>
        <IconButton label={t("Hide the agent's flow")} onClick={onClose}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </IconButton>
        <p className="flow-meta">
          {model && <span className="flow-model">{model}</span>}
          <span>{t("{count} tokens", { count: formatTokens(tokens) })}</span>
          <span>{formatCost(summary)}</span>
        </p>
      </header>
      <div className="flow-body">
        {looseGroup(before)}
        {flow.plan && flow.plan.length > 0 ? (
          <section className="flow-group">
            <h3 className="flow-group-head">
              {t("Plan")}
              <span className="muted">{t("{done} of {total} done", { done, total: flow.plan.length })}</span>
            </h3>
            <ol className="flow-steps">
              {groups.map((group) => {
                const item = group.item;
                if (!item) return null;
                const time = flow.stepTimes.get(item.text);
                const current = item.status === "in_progress";
                return (
                  <li
                    key={group.key}
                    className="flow-step"
                    data-status={item.status}
                    aria-current={current ? "step" : undefined}
                  >
                    <div className="flow-step-head">
                      <span className="flow-step-mark" role="img" aria-label={t(PLAN_LABEL[item.status])}>
                        {PLAN_MARK[item.status]}
                      </span>
                      <span className="flow-step-text">{item.text}</span>
                      {time?.since && (
                        <Duration
                          since={time.since}
                          until={item.status === "done" ? time.until : undefined}
                          live={current && live}
                        />
                      )}
                    </div>
                    {renderCalls(group.calls)}
                  </li>
                );
              })}
            </ol>
          </section>
        ) : (
          flow.calls.length === 0 && (
            <p className="flow-empty muted">
              {live ? t("No plan or tool calls yet in this turn.") : t("Nothing ran in the last turn.")}
            </p>
          )
        )}
        {[...earlier.values()].map((group) => (
          <section className="flow-group" key={group.key}>
            <h3 className="flow-group-head">
              {group.label}
              <span className="muted">{t("no longer in the plan")}</span>
            </h3>
            {renderCalls(group.calls)}
          </section>
        ))}
        {looseGroup(other)}
        {(flow.batches.length > 0 || loose.length > 0) && (
          <section className="flow-group">
            <h3 className="flow-group-head">{t("Helpers")}</h3>
            {flow.batches.map((batch) => (
              <HelperGraph
                key={batch.batchId}
                batch={batch}
                activity={flow.activity.get(batch.batchId)}
                atRest={atRest}
              />
            ))}
            {loose.length > 0 && (
              <ul className="flow-helpers">
                {loose.map((helper) => (
                  <li key={`${helper.name}-${helper.startedAt}`}>
                    <StatusMark status={helper.status === "done" ? "idle" : helper.status} />
                    <span className="flow-helper-name">{helper.name}</span>
                    <Duration
                      since={helper.startedAt}
                      until={helper.endedAt}
                      live={helper.status === "working"}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
