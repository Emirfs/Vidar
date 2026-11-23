import type { ChatSummary, RunEvent, RunSummary, StoredRunEvent, TodoItem } from "@cockpit/protocol";
import { useEffect, useRef, useState } from "react";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { ApprovalButtons } from "./RunsPage.tsx";
import { type Request, useStore } from "./store.tsx";
import {
  ENGINE_LABEL,
  formatCost,
  formatTokens,
  isLive,
  runPlace,
  StatusMark,
  StatusPill,
  useAction,
  useNow,
} from "./ui.tsx";

type Of<K extends RunEvent["kind"]> = Extract<RunEvent, { kind: K }>;

/**
 * Whose agent the cards belong to: a run's timeline or a chat's thread. Answers and undos go back to it
 * with the matching request.
 */
export type CardHost = { kind: "run"; run: RunSummary } | { kind: "chat"; chat: ChatSummary };

const summaryOf = (host: CardHost): RunSummary | ChatSummary => (host.kind === "run" ? host.run : host.chat);
/** How a card says its agent stopped before the user answered. */
const endedText = (host: CardHost): string =>
  host.kind === "run" ? "Not answered before the run ended" : "Not answered before the turn ended";

function toolInputLine(input: unknown): string {
  if (input && typeof input === "object") {
    for (const key of ["command", "file_path", "path", "pattern", "url", "query"]) {
      if (key in input) {
        const value = (input as Record<string, unknown>)[key];
        if (typeof value === "string") return value;
      }
    }
  }
  return JSON.stringify(input) ?? "";
}

/** A tool call as one line (name and its main argument) that opens to show the output. */
function ToolCall({ call, result }: { call: Of<"tool_call">; result?: Of<"tool_result"> }) {
  return (
    <details className="tool">
      <summary>
        {call.agent && <span className="agent-tag">{call.agent}</span>}
        <span className="tool-name">{call.name}</span>
        <code className="tool-input">{toolInputLine(call.input)}</code>
        <span className="tool-state" data-ok={result ? result.ok : undefined}>
          {result ? (result.ok ? "done" : "failed") : "running"}
        </span>
      </summary>
      <pre className="tool-output">{result?.output || "No output yet."}</pre>
    </details>
  );
}

function ApprovalCard({
  host,
  approval,
  resolution,
}: {
  host: CardHost;
  approval: Of<"approval">;
  resolution?: Of<"approval_resolved">;
}) {
  const pending = summaryOf(host).pendingApprovals.find((p) => p.approvalId === approval.approvalId);
  const answer = (allow: boolean): Request =>
    host.kind === "run"
      ? { type: "run_answer", runId: host.run.id, approvalId: approval.approvalId, allow }
      : { type: "chat_answer", chatId: host.chat.id, approvalId: approval.approvalId, allow };
  return (
    <div className="approval-card" data-pending={pending ? "true" : undefined}>
      <div className="approval-head">
        <strong>{pending ? "Allow this?" : "Approval"}</strong>
        <span className="muted">{approval.tool}</span>
        {approval.agent && <span className="agent-tag">{approval.agent}</span>}
      </div>
      <pre className="approval-summary">{approval.summary}</pre>
      {pending ? (
        <ApprovalButtons answer={answer} />
      ) : (
        <span className="muted">
          {resolution ? (resolution.allowed ? "Allowed" : "Denied") : endedText(host)}
        </span>
      )}
    </div>
  );
}

const PLAN_MARK: Record<TodoItem["status"], string> = { pending: "○", in_progress: "◐", done: "●" };
const PLAN_LABEL: Record<TodoItem["status"], string> = {
  pending: "Not started",
  in_progress: "In progress",
  done: "Done",
};

/** The agent's latest plan, pinned above the timeline; collapsible so it never hides the run. */
export function Plan({ items }: { items: readonly TodoItem[] }) {
  const done = items.filter((item) => item.status === "done").length;
  return (
    <details className="plan" open>
      <summary>
        <strong>Plan</strong>
        <span className="muted">
          {done} of {items.length} done
        </span>
      </summary>
      <ol className="plan-list">
        {items.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a plan step is identified by its position.
          <li key={index} className="plan-item" data-status={item.status}>
            <span className="plan-mark" role="img" aria-label={PLAN_LABEL[item.status]}>
              {PLAN_MARK[item.status]}
            </span>
            <span>{item.text}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

function QuestionCard({
  host,
  question,
  answer,
}: {
  host: CardHost;
  question: Of<"question">;
  answer?: Of<"question_answered">;
}) {
  const { request } = useStore();
  const [text, setText] = useState("");
  const { questionId } = question;
  const reply = useAction((value: string) =>
    request(
      host.kind === "run"
        ? { type: "run_reply_question", runId: host.run.id, questionId, answer: value }
        : { type: "chat_reply_question", chatId: host.chat.id, questionId, answer: value },
    ),
  );
  const pending = summaryOf(host).pendingQuestions.some((p) => p.questionId === questionId);
  return (
    <div className="approval-card question-card" data-pending={pending ? "true" : undefined}>
      <div className="approval-head">
        <strong>{pending ? "The agent asks" : "Question"}</strong>
      </div>
      <p className="question-text">{question.question}</p>
      {pending ? (
        <>
          {question.options.length > 0 && (
            <div className="question-options">
              {question.options.map((option) => (
                <button
                  key={option}
                  type="button"
                  className="button button-secondary button-small"
                  disabled={reply.busy}
                  onClick={() => reply.trigger(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          )}
          {question.allowText && (
            <form
              className="question-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (text.trim() && !reply.busy) void reply.trigger(text.trim());
              }}
            >
              <input
                value={text}
                placeholder={question.options.length > 0 ? "Or answer in your own words" : "Your answer"}
                aria-label="Your answer"
                onChange={(event) => setText(event.target.value)}
              />
              <button
                type="submit"
                className="button button-primary button-small"
                disabled={!text.trim() || reply.busy}
              >
                Answer
              </button>
            </form>
          )}
          {reply.error && (
            <span className="inline-error" role="alert">
              {reply.error}
            </span>
          )}
        </>
      ) : (
        <span className="muted">
          {answer?.answer !== undefined ? `Answered: ${answer.answer}` : endedText(host)}
        </span>
      )}
    </div>
  );
}

const CHANGE_LABEL: Record<Of<"checkpoint">["files"][number]["change"], string> = {
  added: "added",
  modified: "changed",
  deleted: "deleted",
};

/** The files one turn changed, with the way back: undo puts them as they were before the turn. */
function CheckpointCard({
  host,
  checkpoint,
  undone,
  laterKept,
}: {
  host: CardHost;
  checkpoint: Of<"checkpoint">;
  undone: boolean;
  /** Later checkpoints that are not undone yet: undoing this one undoes them too. */
  laterKept: number;
}) {
  const { request } = useStore();
  const [confirming, setConfirming] = useState(false);
  const { checkpointId } = checkpoint;
  const undo = useAction(
    () =>
      request(
        host.kind === "run"
          ? { type: "run_undo", runId: host.run.id, checkpointId }
          : { type: "chat_undo", chatId: host.chat.id, checkpointId },
      ),
    () => setConfirming(false),
  );
  // A run's agent keeps its checkpoints while the run lives; a chat's, until its agent restarts.
  const undoable = host.kind === "run" ? isLive(host.run) : host.chat.undoable.includes(checkpointId);
  const idle = summaryOf(host).status === "idle";
  const count = checkpoint.files.length;
  const label = laterKept > 0 ? "Undo changes of this turn and later ones" : "Undo changes of this turn";
  return (
    <div className="checkpoint-card" data-undone={undone ? "true" : undefined}>
      <div className="checkpoint-head">
        <strong>
          {undone ? "Undone: " : ""}
          {count === 1 ? "1 file" : `${count} files`} changed in this turn
        </strong>
        {!undone && undoable && !confirming && (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={!idle}
            title={idle ? undefined : "Possible once the agent finishes its turn"}
            onClick={() => setConfirming(true)}
          >
            {label}
          </button>
        )}
      </div>
      <ul className="checkpoint-files">
        {checkpoint.files.map((file) => (
          <li key={file.path}>
            <span className="checkpoint-change" data-change={file.change}>
              {CHANGE_LABEL[file.change]}
            </span>
            <code className="checkpoint-path">{file.path}</code>
          </li>
        ))}
      </ul>
      {confirming && !undone && (
        <div className="approval-actions">
          <span>
            Put{" "}
            {laterKept > 0 ? "these and the later turns' files" : count === 1 ? "this file" : "these files"}{" "}
            back as they were before this turn? Edits made since are lost.
          </span>
          <button
            type="button"
            className="button button-primary button-small"
            disabled={undo.busy || !idle}
            onClick={() => undo.trigger()}
          >
            Undo
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={undo.busy}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </button>
        </div>
      )}
      {!undone && !undoable && (
        <span className="muted">
          {host.kind === "run"
            ? "The run has ended, so its changes can no longer be undone here."
            : "The chat's agent has restarted since, so these changes can no longer be undone here."}
        </span>
      )}
      {undo.error && (
        <span className="inline-error" role="alert">
          {undo.error}
        </span>
      )}
    </div>
  );
}

/** What later events say about earlier ones: tool results, answers and undos. */
export interface EventIndex {
  results: ReadonlyMap<string, Of<"tool_result">>;
  resolutions: ReadonlyMap<string, Of<"approval_resolved">>;
  answers: ReadonlyMap<string, Of<"question_answered">>;
  undone: ReadonlySet<string>;
  /** Every checkpoint in order, to count the later ones an undo takes along. */
  checkpointIds: readonly string[];
}

export function indexEvents(events: Iterable<RunEvent>): EventIndex {
  const results = new Map<string, Of<"tool_result">>();
  const resolutions = new Map<string, Of<"approval_resolved">>();
  const answers = new Map<string, Of<"question_answered">>();
  const undone = new Set<string>();
  const checkpointIds: string[] = [];
  for (const event of events) {
    if (event.kind === "tool_result") results.set(event.callId, event);
    if (event.kind === "approval_resolved") resolutions.set(event.approvalId, event);
    if (event.kind === "question_answered") answers.set(event.questionId, event);
    if (event.kind === "checkpoint_undone") undone.add(event.checkpointId);
    if (event.kind === "checkpoint") checkpointIds.push(event.checkpointId);
  }
  return { results, resolutions, answers, undone, checkpointIds };
}

/** Events shown as a card of their own; the others only update one (results, answers, undos) or show elsewhere. */
export const CARD_EVENTS: Partial<Record<RunEvent["kind"], true>> = {
  tool_call: true,
  approval: true,
  question: true,
  checkpoint: true,
  compacted: true,
};

/** The card of one of the `CARD_EVENTS`, the same in a run's timeline and a chat's thread. */
export function EventCard({ host, event, index }: { host: CardHost; event: RunEvent; index: EventIndex }) {
  switch (event.kind) {
    case "tool_call":
      return <ToolCall call={event} result={index.results.get(event.callId)} />;
    case "approval":
      return (
        <ApprovalCard host={host} approval={event} resolution={index.resolutions.get(event.approvalId)} />
      );
    case "question":
      return <QuestionCard host={host} question={event} answer={index.answers.get(event.questionId)} />;
    case "checkpoint": {
      const later = index.checkpointIds.slice(index.checkpointIds.indexOf(event.checkpointId) + 1);
      return (
        <CheckpointCard
          host={host}
          checkpoint={event}
          undone={index.undone.has(event.checkpointId)}
          laterKept={later.filter((id) => !index.undone.has(id)).length}
        />
      );
    }
    case "compacted":
      return (
        <div className="timeline-divider">
          <span>
            {event.agent ? `${event.agent}: ` : ""}
            {event.messages} earlier messages summarised to free context
          </span>
        </div>
      );
    default:
      return null;
  }
}

function Timeline({ run, events }: { run: RunSummary; events: readonly StoredRunEvent[] }) {
  const host: CardHost = { kind: "run", run };
  const index = indexEvents(events.map((stored) => stored.event));
  // The first model event names what the run uses; later ones are switches (fallback, account limit).
  const firstModelSeq = events.find((e) => e.event.kind === "model")?.seq;

  return (
    <ol className="timeline">
      {events.map(({ seq, event }) => {
        if (CARD_EVENTS[event.kind]) {
          return (
            <li key={seq}>
              <EventCard host={host} event={event} index={index} />
            </li>
          );
        }
        switch (event.kind) {
          case "message":
            return (
              <li key={seq} className={`msg msg-${event.role}`}>
                <div className="msg-who">{event.role === "user" ? "You" : "Agent"}</div>
                {/* The user's words stay as typed; the agent writes Markdown. */}
                {event.role === "user" ? (
                  <div className="msg-text">{event.text}</div>
                ) : (
                  <MarkdownText text={event.text} />
                )}
              </li>
            );
          case "error":
            return (
              <li key={seq} className="timeline-error" role="alert">
                {event.message}
              </li>
            );
          case "model":
            return event.reason ? (
              <li key={seq} className="timeline-note">
                {seq === firstModelSeq ? "Using" : "Switched to"} {event.model} · {event.reason}
              </li>
            ) : null;
          case "status":
            return event.detail && ["failed", "interrupted", "cancelled"].includes(event.status) ? (
              <li key={seq} className="timeline-note">
                {event.detail}
              </li>
            ) : null;
          default:
            return null;
        }
      })}
    </ol>
  );
}

function Composer({ run }: { run: RunSummary }) {
  const { request } = useStore();
  const [text, setText] = useState("");
  const send = useAction(
    () => request({ type: "run_send", runId: run.id, text: text.trim() }),
    () => setText(""),
  );
  const ready = run.status === "idle";
  const submit = () => {
    if (ready && text.trim() && !send.busy) void send.trigger();
  };
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <textarea
        value={text}
        rows={2}
        placeholder={
          ready
            ? "Reply to the agent (Enter to send, Shift+Enter for a new line)"
            : "You can reply when the agent finishes its turn"
        }
        aria-label="Reply"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // Same keys as a chat: Enter sends, Shift+Enter breaks the line.
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className="composer-actions">
        {send.error && (
          <span className="inline-error" role="alert">
            {send.error}
          </span>
        )}
        <button
          type="submit"
          className="button button-primary"
          disabled={!ready || !text.trim() || send.busy}
        >
          Send
        </button>
      </div>
    </form>
  );
}

function RawDrawer({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { raw, request } = useStore();
  const lines = raw.get(runId) ?? [];
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void request({ type: "raw_watch", runId, on: true });
    return () => void request({ type: "raw_watch", runId, on: false });
  }, [runId, request]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on every new line.
  useEffect(() => {
    // Recent Chromium returns a Promise from scrollIntoView; an effect must return nothing or a cleanup.
    end.current?.scrollIntoView({ block: "end" });
  }, [lines.length]);
  return (
    <aside className="raw-drawer" aria-label="Raw engine output">
      <div className="raw-head">
        <strong>Raw engine output</strong>
        <span className="muted">Live from now on, not stored</span>
        <button type="button" className="button button-secondary button-small" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="raw-body">
        {lines.length === 0 ? (
          <p className="muted">Waiting for the next frame from the engine…</p>
        ) : (
          lines.map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines are append-only.
            <div key={index} className="raw-line">
              {line}
            </div>
          ))
        )}
        <div ref={end} />
      </div>
    </aside>
  );
}

/**
 * Shows that a busy run is alive and how long it has been since its last event, so a slow model
 * (a local one on the CPU can take minutes) does not look like a hang.
 */
function WorkingLine({
  since,
  rawOpen,
  onOpenRaw,
}: {
  since: string;
  rawOpen: boolean;
  onOpenRaw: () => void;
}) {
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  const elapsed = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return (
    <p className="working-line" aria-live="off">
      <StatusMark status="working" />
      Working · {elapsed} since the last step
      {!rawOpen && (
        <button type="button" className="link-button" onClick={onOpenRaw}>
          Watch it write
        </button>
      )}
    </p>
  );
}

export function RunView({
  runId,
  rawOpen,
  onToggleRaw,
}: {
  runId: string;
  rawOpen: boolean;
  onToggleRaw: () => void;
}) {
  const { workspace, events, openRun, request } = useStore();
  const { go } = useNav();
  const run = workspace?.runs.find((r) => r.id === runId);
  const runEvents = events.get(runId);
  const plan = runEvents?.findLast((stored) => stored.event.kind === "todo")?.event;
  const stop = useAction(() => request({ type: "run_stop", runId }));
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    openRun(runId);
  }, [runId, openRun]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow new events.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [runEvents?.length]);

  if (!run) {
    return (
      <div className="canvas-inner">
        <h1>Run not found</h1>
        <p className="title-line">It may be older than the 50 runs the service lists.</p>
        <div>
          <button type="button" className="button button-secondary" onClick={() => go({ page: "runs" })}>
            Back to runs
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={rawOpen ? "run-layout with-raw" : "run-layout"}>
      <div className="canvas-inner run-main">
        <div className="title-row">
          <div className="run-heading">
            <h1 className="run-h1">{run.title}</h1>
            <p className="title-line">
              <span title={run.cwd}>{runPlace(run, workspace)}</span> · {ENGINE_LABEL[run.engine]}
              {run.model ? ` · ${run.model}` : ""} · {formatTokens(run.inputTokens + run.outputTokens)} tokens
              · {formatCost(run)}
            </p>
          </div>
          <div className="title-actions">
            <StatusPill status={run.status} />
            <button
              type="button"
              className="button button-secondary"
              aria-pressed={rawOpen}
              onClick={onToggleRaw}
            >
              {rawOpen ? "Hide raw" : "Raw output"}
            </button>
            {isLive(run) && (
              <button
                type="button"
                className="button button-secondary"
                disabled={stop.busy}
                onClick={() => stop.trigger()}
              >
                {run.status === "idle" ? "Finish run" : "Stop"}
              </button>
            )}
          </div>
        </div>
        {stop.error && (
          <p className="inline-error" role="alert">
            {stop.error}
          </p>
        )}
        {plan?.kind === "todo" && plan.items.length > 0 && <Plan items={plan.items} />}
        {runEvents ? <Timeline run={run} events={runEvents} /> : <p className="muted">Loading the run…</p>}
        {(run.status === "working" || run.status === "starting") && runEvents && (
          <WorkingLine
            since={runEvents.at(-1)?.at ?? run.updatedAt}
            rawOpen={rawOpen}
            onOpenRaw={onToggleRaw}
          />
        )}
        <div ref={bottom} />
        {isLive(run) && <Composer run={run} />}
      </div>
      {rawOpen && <RawDrawer runId={runId} onClose={onToggleRaw} />}
    </div>
  );
}
