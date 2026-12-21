/**
 * An agent's turn as the thread shows it (`foldTurn` in `turnFold.ts`): one fold for its thoughts with how long
 * it thought, one fold for its tool calls with a verb, an input and a time per step (edits as a card with a
 * short diff; a running call of Vidar's own engine with a stop of its own), what it answered, a line for each
 * write to Jira with its way back, and chips for the files it changed (a click opens the file's diff in the
 * right panel's changes view). The same in a chat's thread and a run's. Styled in `styles/thread.css` and
 * `styles/jira-writes.css`.
 */
import { type RunEvent, toolInputLine } from "@vidar/protocol";
import { type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import { relativeTo } from "./changes.ts";
import { openConversationView } from "./conversationViews.ts";
import { chatFace, Face } from "./Face.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import { ChevronIcon, DocIcon, StopIcon } from "./icons.tsx";
import { JIRA_WRITE_TOOLS } from "./jira.tsx";
import { MarkdownText } from "./markdown.tsx";
import { atRest, type CardHost, type EventIndex, summaryOf } from "./RunView.tsx";
import { useStore, useStream } from "./store.tsx";
import { failureReason } from "./threadNoise.ts";
import {
  type DiffLine,
  editCounts,
  editDiff,
  type ToolKind,
  type Turn,
  type TurnStep,
  toolKind,
} from "./turnFold.ts";
import { StatusMark, useAction, useNow } from "./ui.tsx";

type Of<K extends RunEvent["kind"]> = Extract<RunEvent, { kind: K }>;

/** How thoughts show (`data-thinking` on <html>, set by the look settings): folded, open or not at all. */
export type ThinkingMode = "fold" | "open" | "hidden";

const thinkingListeners = new Set<() => void>();
let thinkingObserver: MutationObserver | undefined;

function subscribeThinking(listener: () => void): () => void {
  thinkingListeners.add(listener);
  if (!thinkingObserver) {
    thinkingObserver = new MutationObserver(() => {
      for (const each of thinkingListeners) each();
    });
    thinkingObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-thinking"],
    });
  }
  return () => {
    thinkingListeners.delete(listener);
    if (thinkingListeners.size > 0) return;
    thinkingObserver?.disconnect();
    thinkingObserver = undefined;
  };
}

function thinkingMode(): ThinkingMode {
  const mode = document.documentElement.dataset.thinking;
  return mode === "open" || mode === "hidden" ? mode : "fold";
}

export function useThinkingMode(): ThinkingMode {
  return useSyncExternalStore(subscribeThinking, thinkingMode);
}

/** A span of time as a step shows it: "0,4 s" under ten seconds (0,1 s at least), "41 s", "1 min 12 s". */
export function spanText(ms: number): string {
  const seconds = Math.max(0.1, ms / 1000);
  if (seconds < 10) return t("{n} s", { n: seconds.toLocaleString(locale(), { maximumFractionDigits: 1 }) });
  const whole = Math.round(seconds);
  return whole < 60
    ? t("{n} s", { n: whole })
    : t("{m} min {s} s", { m: Math.floor(whole / 60), s: whole % 60 });
}

/** What a step did, in the thread's words; a tool of no known kind shows its own name. */
const VERB: Record<ToolKind, string | undefined> = {
  read: msg("Viewed"),
  search: msg("Searched"),
  edit: msg("Edited"),
  shell: msg("Ran"),
  other: undefined,
};

/** The most diff lines an edit card shows; the rest is in the file. */
const DIFF_ROWS = 8;

/** Opens a file the turn changed in the conversation's changes, beside the chat. */
function openChange(host: CardHost, path: string): void {
  const conversation = host.kind === "run" ? `run:${host.run.id}` : `chat:${host.chat.id}`;
  openConversationView(conversation, "changes", relativeTo(summaryOf(host).cwd, path));
}

const baseName = (path: string): string => path.split(/[\\/]/).pop() || path;

/** The thinking fold's head: how long the agent thought, or that it did. */
function ThinkFold({
  thoughts,
  ms,
  open,
  face,
}: {
  thoughts: readonly Of<"thinking">[];
  ms: number | undefined;
  open: boolean;
  face: ReactNode;
}) {
  return (
    <div className="turn-think">
      <details open={open || undefined}>
        <summary className="turn-fold-head">
          {face}
          <span className="turn-spin" aria-hidden="true" />
          <span className="turn-fold-label">
            {ms === undefined
              ? t("Thought it over")
              : t("Thought for {time}", { time: spanText(Math.max(1000, ms)) })}
          </span>
          <span className="turn-chevron" aria-hidden="true">
            <ChevronIcon />
          </span>
        </summary>
        <div className="turn-think-body">
          {thoughts.map((thought, position) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a turn's thoughts only grow at the end.
            <p key={position}>
              {thought.agent && <span className="agent-tag">{thought.agent}</span>}
              {thought.text}
            </p>
          ))}
        </div>
      </details>
    </div>
  );
}

/** A step's end: how it went and how long it took. */
function StepEnd({ state, ms }: { state: string; ms: number | undefined }) {
  return (
    <span className="turn-step-end">
      {state === "running" && <StatusMark status="working" />}
      {state === "done" && (
        <span className="turn-ok">
          <span aria-hidden="true">✓</span>
          <span className="sr-only">{t("done")}</span>
        </span>
      )}
      {state === "failed" && <span className="turn-failed">{t("failed")}</span>}
      {state === "cancelled" && <span className="turn-cancelled">{t("cancelled")}</span>}
      {ms !== undefined && <span>{spanText(ms)}</span>}
    </span>
  );
}

function stepState(step: Extract<TurnStep<unknown>, { kind: "call" }>, live: boolean): string {
  if (step.result) return step.result.cancelled ? "cancelled" : step.result.ok ? "done" : "failed";
  return live ? "running" : "stopped";
}

/**
 * Whether a running call can be stopped alone: Vidar's own engine runs it (every chat, a run of that engine)
 * and it does not wait on an approval, whose card answers it instead.
 */
function stoppable(host: CardHost, callId: string): boolean {
  if (host.kind === "run" && host.run.engine !== "vidar") return false;
  return !summaryOf(host).pendingApprovals.some((pending) => pending.approvalId === callId);
}

/** Stops one running call (`run_tool_cancel`, `chat_tool_cancel`); the model reads it was cancelled and goes on. */
function StopCall({ host, callId }: { host: CardHost; callId: string }) {
  const { request } = useStore();
  const stop = useAction(() =>
    request(
      host.kind === "run"
        ? { type: "run_tool_cancel", runId: host.run.id, callId }
        : { type: "chat_tool_cancel", chatId: host.chat.id, callId },
    ),
  );
  return (
    <div className="turn-step-stop">
      <button
        type="button"
        className="button button-secondary button-small"
        title={t("Stops this call alone; the turn goes on")}
        disabled={stop.busy}
        onClick={() => void stop.trigger()}
      >
        <StopIcon />
        {t("Stop this call")}
      </button>
      {stop.error && (
        <span className="inline-error" role="alert">
          {stop.error}
        </span>
      )}
    </div>
  );
}

/** How the engine decided a shell command needed the owner (`tool_result.permission`), when a rule or a class did. */
const PERMISSION: Readonly<Record<string, string>> = {
  read: msg("Only reads: ran without asking"),
  allow: msg("Your command rule let it run without asking"),
  ask: msg("Your command rule made it ask first"),
  risky: msg("Risky: asked first in every mode"),
  deny: msg("Your command rule refused it"),
};

/**
 * One tool call as a row of the fold: verb, input, time; it opens to the call's output. While it runs it can
 * be stopped alone.
 */
function ToolStep({
  step,
  live,
  host,
}: {
  step: Extract<TurnStep<unknown>, { kind: "call" }>;
  live: boolean;
  host: CardHost;
}) {
  const { call, result } = step;
  const kind = toolKind(call.name);
  const state = stepState(step, live);
  const input = toolInputLine(call.input);
  const reason = result && !result.ok && !result.cancelled ? failureReason(result.output) : undefined;
  const verb = VERB[kind];
  return (
    <li className="turn-step" data-kind={kind} data-state={state}>
      <details>
        <summary title={input}>
          {call.agent && <span className="agent-tag">{call.agent}</span>}
          <b className="turn-step-verb" title={call.name}>
            {verb ? t(verb) : call.name}
          </b>
          <code className="turn-step-input">{input}</code>
          <StepEnd state={state} ms={step.ms} />
        </summary>
        {result?.permission && PERMISSION[result.permission.verdict] && (
          <p className="turn-step-permission" title={result.permission.reason}>
            {t(PERMISSION[result.permission.verdict] as string)}
          </p>
        )}
        <pre className="turn-step-output">{result?.output || t("No output yet.")}</pre>
      </details>
      {state === "running" && stoppable(host, call.callId) && <StopCall host={host} callId={call.callId} />}
      {reason && (
        <span className="turn-step-reason" title={reason}>
          {reason}
        </span>
      )}
    </li>
  );
}

/** An edit as a card: the file, the lines it added and removed, and a short diff from the call's input. */
function EditStep({
  step,
  live,
  onFile,
}: {
  step: Extract<TurnStep<unknown>, { kind: "call" }>;
  live: boolean;
  onFile: (path: string) => void;
}) {
  const { call, result } = step;
  const state = stepState(step, live);
  const path = toolInputLine(call.input);
  const diff = editDiff(call.input);
  const counts = editCounts(result?.output, diff);
  const reason = result && !result.ok ? failureReason(result.output) : undefined;
  const shown: readonly DiffLine[] = diff?.slice(0, DIFF_ROWS) ?? [];
  const hidden = (diff?.length ?? 0) - shown.length;
  return (
    <li className="turn-edit" data-state={state}>
      <div className="turn-edit-head">
        {call.agent && <span className="agent-tag">{call.agent}</span>}
        <b className="turn-step-verb" title={call.name}>
          {t("Edited")}
        </b>
        <button type="button" className="turn-edit-path" title={path} onClick={() => onFile(path)}>
          {path}
        </button>
        {counts && counts.added > 0 && <span className="turn-add">+{counts.added}</span>}
        {counts && counts.removed > 0 && <span className="turn-del">−{counts.removed}</span>}
        <StepEnd state={state} ms={step.ms} />
      </div>
      {reason && (
        <span className="turn-step-reason" title={reason}>
          {reason}
        </span>
      )}
      {shown.length > 0 && (
        <div className="turn-diff">
          {shown.map((line, position) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a diff never reorders.
            <span key={position} data-sign={line.sign}>
              {line.sign} {line.text}
            </span>
          ))}
          {hidden > 0 && (
            <span className="turn-diff-more">
              {plural(hidden, "{count} more line", "{count} more lines")}
            </span>
          )}
        </div>
      )}
    </li>
  );
}

/** The tool fold: how many calls and how long, opening to one row per step. */
function ToolFold<T>({
  turn,
  host,
  open,
  face,
  onFile,
}: {
  turn: Turn<T>;
  host: CardHost;
  open: boolean;
  face: ReactNode;
  onFile: (path: string) => void;
}) {
  const label = plural(turn.calls, "{count} tool call", "{count} tool calls");
  const running = turn.live && turn.steps.some((step) => step.kind === "call" && !step.result);
  return (
    <div className="turn-tools" data-state={turn.failed ? "failed" : running ? "running" : "done"}>
      <details open={open || undefined}>
        <summary className="turn-fold-head">
          {face}
          <span className="turn-fold-label">
            {turn.toolsMs === undefined || turn.live ? label : `${label} · ${spanText(turn.toolsMs)}`}
          </span>
          <span className="turn-chevron" aria-hidden="true">
            <ChevronIcon />
          </span>
        </summary>
        <ol className="turn-steps">
          {turn.steps.map((step, position) =>
            step.kind === "say" ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: steps only grow at the end.
              <li key={position} className="turn-say">
                <MarkdownText text={step.text} />
              </li>
            ) : toolKind(step.call.name) === "edit" ? (
              <EditStep key={step.call.callId} step={step} live={turn.live} onFile={onFile} />
            ) : (
              <ToolStep key={step.call.callId} step={step} live={turn.live} host={host} />
            ),
          )}
        </ol>
      </details>
    </div>
  );
}

/**
 * The conversation's face at the head of a turn (`chatFace`): its mood now while the turn is live, awake on
 * the turns before.
 */
function TurnFace({ host, live }: { host: CardHost; live: boolean }) {
  const { workspace } = useStore();
  const look = workspace ? chatFace(summaryOf(host), workspace) : undefined;
  return (
    <span className="turn-face" aria-hidden="true">
      {look && <Face hue={look.hue} mood={live ? look.mood : "awake"} seed={look.seed} size="xs" />}
    </span>
  );
}

/** The Jira tool a call ran and its arguments, through `call_tool` too (a mounted tool group). */
function jiraWriteOf(call: Of<"tool_call">): { tool: string; args: Record<string, unknown> } | undefined {
  const input: Record<string, unknown> =
    typeof call.input === "object" && call.input !== null ? { ...call.input } : {};
  if (JIRA_WRITE_TOOLS.has(call.name)) return { tool: call.name, args: input };
  const args = input.arguments;
  return call.name === "call_tool" && typeof input.tool === "string" && JIRA_WRITE_TOOLS.has(input.tool)
    ? { tool: input.tool, args: typeof args === "object" && args !== null ? { ...args } : {} }
    : undefined;
}

const JIRA_UNDO_LABEL: Record<string, string> = {
  jira_comment: msg("Delete comment"),
  jira_transition: msg("Move back"),
  jira_assign: msg("Assign back"),
  jira_edit: msg("Put back"),
};

/**
 * A write the agent made to Jira, in the user's name and without asking: what it did, kept in sight under
 * the turn's fold, with its way back (the service finds it by the call).
 */
function JiraWrite({ host, call, output }: { host: CardHost; call: Of<"tool_call">; output: string }) {
  const { request } = useStore();
  const [undone, setUndone] = useState(false);
  const undo = useAction(
    () =>
      request({
        type: "jira_undo",
        callId: call.callId,
        ...(host.kind === "run" ? { runId: host.run.id } : { chatId: host.chat.id }),
      }),
    () => setUndone(true),
  );
  const write = jiraWriteOf(call);
  if (!write) return null;
  // The issue: the one the call named, else the one its output names (the run's linked issue).
  const key =
    (typeof write.args.key === "string" ? write.args.key.toUpperCase() : undefined) ??
    /\b[A-Z][A-Z0-9_]*-\d+\b/.exec(output)?.[0] ??
    "";
  const who = typeof write.args.assignee === "string" ? write.args.assignee : "";
  const line =
    write.tool === "jira_comment"
      ? t("Commented on {key} in Jira", { key })
      : write.tool === "jira_transition"
        ? t("Moved {key} to {to} in Jira", { key, to: String(write.args.to ?? "") })
        : write.tool === "jira_assign"
          ? who.toLowerCase() === "nobody"
            ? t("Left {key} unassigned in Jira", { key })
            : who.toLowerCase() === "me"
              ? t("Assigned {key} to you in Jira", { key })
              : t("Assigned {key} to {who} in Jira", { key, who })
          : t("Edited {key} in Jira", { key });
  const comment = write.tool === "jira_comment" && typeof write.args.text === "string" ? write.args.text : "";
  return (
    <div className="turn-jira" data-undone={undone || undefined}>
      <div className="turn-jira-head">
        <span className="log-trigger" data-trigger="jira">
          {t("Jira")}
        </span>
        <span className="turn-jira-line">{line}</span>
        {undone ? (
          <span className="task-label">{t("taken back")}</span>
        ) : (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={undo.busy}
            onClick={() => void undo.trigger()}
          >
            {t(JIRA_UNDO_LABEL[write.tool] ?? msg("Undo"))}
          </button>
        )}
      </div>
      {comment && <MarkdownText text={comment} className="turn-jira-comment" />}
      {undo.error && (
        <span className="inline-error" role="alert">
          {undo.error}
        </span>
      )}
    </div>
  );
}

/**
 * One agent turn. Its folds open while it is live or when it failed; the conversation's face heads its first
 * fold. `renderItem` draws what shows as it is (answers, cards, notes, errors), each with its key.
 */
export function AgentTurn<T>({
  turn,
  host,
  index,
  renderItem,
}: {
  turn: Turn<T>;
  host: CardHost;
  index: EventIndex;
  renderItem: (item: T) => ReactNode;
}) {
  const mode = useThinkingMode();
  const onFile = (path: string) => openChange(host, path);
  const open = turn.live || turn.failed;
  const thinks = turn.thoughts.length > 0 && mode !== "hidden";
  const slot = <TurnFace host={host} live={turn.live} />;
  return (
    <li className="turn turn-agent" data-live={turn.live || undefined} data-failed={turn.failed || undefined}>
      {!thinks && turn.steps.length === 0 && slot}
      {thinks && (
        <ThinkFold thoughts={turn.thoughts} ms={turn.thinkingMs} open={open || mode === "open"} face={slot} />
      )}
      {turn.steps.length > 0 && (
        <ToolFold turn={turn} host={host} open={open} face={thinks ? null : slot} onFile={onFile} />
      )}
      {turn.steps.map((step) =>
        step.kind === "call" && step.result?.ok && jiraWriteOf(step.call) ? (
          <JiraWrite key={step.call.callId} host={host} call={step.call} output={step.result.output} />
        ) : null,
      )}
      {turn.rest.length > 0 && <ol className="turn-rest">{turn.rest.map(renderItem)}</ol>}
      {turn.checkpoints.map((checkpoint) => (
        <TurnFiles
          key={checkpoint.checkpointId}
          host={host}
          checkpoint={checkpoint}
          index={index}
          ms={turn.ms}
        />
      ))}
    </li>
  );
}

/** A clock as a live line counts: "0:08", "12:40". */
const clock = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/**
 * What the conversation's agent is thinking right now, open with a running clock; once its answer starts,
 * folded to how long it thought. The stored thought replaces it when the call ends.
 */
export function LiveThinking({ host }: { host: CardHost }) {
  const live = useStream(host.kind === "run" ? `run:${host.run.id}` : `chat:${host.chat.id}`);
  const mode = useThinkingMode();
  const thinking = live?.thinking ?? "";
  const answering = (live?.text ?? "") !== "";
  const since = useRef<number | undefined>(undefined);
  const until = useRef<number | undefined>(undefined);
  if (thinking === "") {
    since.current = undefined;
    until.current = undefined;
  } else {
    since.current ??= Date.now();
    if (answering) until.current ??= Date.now();
  }
  const now = useNow(1000);
  if (thinking === "" || mode === "hidden") return null;
  const elapsed = (until.current ?? Math.max(now, since.current ?? now)) - (since.current ?? now);
  return (
    <li className="turn turn-agent" data-live="true" aria-live="polite">
      <div className="turn-think" data-live={answering ? undefined : "true"}>
        <details open={!answering || mode === "open" || undefined}>
          <summary className="turn-fold-head">
            <TurnFace host={host} live />
            <span className="turn-spin" aria-hidden="true" />
            <span className="turn-fold-label">
              {answering ? (
                t("Thought for {time}", { time: spanText(Math.max(1000, elapsed)) })
              ) : (
                <>
                  <span className="turn-shimmer">{t("Thinking…")}</span> {clock(elapsed)}
                </>
              )}
            </span>
            <span className="turn-chevron" aria-hidden="true">
              <ChevronIcon />
            </span>
          </summary>
          <div className="turn-think-body">
            <p>{thinking}</p>
          </div>
        </details>
      </div>
    </li>
  );
}

const CHANGE_LABEL: Record<Of<"checkpoint">["files"][number]["change"], string> = {
  added: msg("added"),
  modified: msg("changed"),
  deleted: msg("deleted"),
};

/** How many file chips a turn shows before "show more": a long row would bury the answer above it. */
const FILES_SHOWN = 6;

/**
 * The files one turn changed as chips with their line counts (a click opens its diff), how long the
 * turn took, and the way back: undo puts the files as they were before the turn.
 */
export function TurnFiles({
  host,
  checkpoint,
  index,
  ms,
}: {
  host: CardHost;
  checkpoint: Of<"checkpoint">;
  index: EventIndex;
  /** How long the turn took. */
  ms?: number;
}) {
  const { request } = useStore();
  const [confirming, setConfirming] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const { checkpointId } = checkpoint;
  const undone = index.undone.has(checkpointId);
  // Undoing this turn takes the later ones along.
  const laterKept = index.checkpointIds
    .slice(index.checkpointIds.indexOf(checkpointId) + 1)
    .filter((id) => !index.undone.has(id)).length;
  const undo = useAction(
    () =>
      request(
        host.kind === "run"
          ? { type: "run_undo", runId: host.run.id, checkpointId }
          : { type: "chat_undo", chatId: host.chat.id, checkpointId },
      ),
    () => setConfirming(false),
  );
  // The agent keeps its checkpoints in memory: those of an agent that was released or restarted are gone.
  const undoable = summaryOf(host).undoable.includes(checkpointId);
  const idle = atRest(host);
  const count = checkpoint.files.length;
  return (
    <div className="turn-files" data-undone={undone || undefined}>
      <div className="turn-files-row">
        {ms !== undefined && ms > 0 && <span className="turn-files-time">{spanText(ms)}</span>}
        {(showAll ? checkpoint.files : checkpoint.files.slice(0, FILES_SHOWN)).map((file) => (
          <button
            key={file.path}
            type="button"
            className="turn-chip"
            data-change={file.change}
            title={`${file.path} · ${t(CHANGE_LABEL[file.change])}`}
            onClick={() => openChange(host, file.path)}
          >
            <DocIcon />
            <span className="turn-chip-name">{baseName(file.path)}</span>
            {file.added ? <span className="turn-add">+{file.added}</span> : null}
            {file.removed ? <span className="turn-del">−{file.removed}</span> : null}
          </button>
        ))}
        {!showAll && count > FILES_SHOWN && (
          <button type="button" className="link-button" onClick={() => setShowAll(true)}>
            {plural(count - FILES_SHOWN, "Show {count} more file", "Show {count} more files")}
          </button>
        )}
        {undone && <span className="turn-files-undone">{t("Undone")}</span>}
        {!undone && undoable && !confirming && (
          <button
            type="button"
            className="link-button turn-files-undo"
            disabled={!idle}
            title={idle ? undefined : t("Possible once the agent finishes its turn")}
            onClick={() => setConfirming(true)}
          >
            {laterKept > 0 ? t("Undo changes of this turn and later ones") : t("Undo changes of this turn")}
          </button>
        )}
      </div>
      {confirming && !undone && (
        <div className="approval-actions">
          <span>
            {laterKept > 0
              ? t(
                  "Put these and the later turns' files back as they were before this turn? Edits made since are lost.",
                )
              : count === 1
                ? t("Put this file back as it was before this turn? Edits made since are lost.")
                : t("Put these files back as they were before this turn? Edits made since are lost.")}
          </span>
          <button
            type="button"
            className="button button-primary button-small"
            disabled={undo.busy || !idle}
            onClick={() => undo.trigger()}
          >
            {t("Undo")}
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={undo.busy}
            onClick={() => setConfirming(false)}
          >
            {t("Cancel")}
          </button>
        </div>
      )}
      {undo.error && (
        <span className="inline-error" role="alert">
          {undo.error}
        </span>
      )}
    </div>
  );
}
