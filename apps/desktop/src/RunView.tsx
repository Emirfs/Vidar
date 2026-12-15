import {
  type AttachmentRef,
  type BuildMode,
  type ChatSummary,
  classifyFailure,
  type FailureClass,
  isBusy,
  type RunEvent,
  type RunFailure,
  type RunSummary,
  type StoredRunEvent,
  type TodoItem,
} from "@vidar/protocol";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ChatAgents } from "./AgentFollow.tsx";
import { ApprovalButtons } from "./ApprovalButtons.tsx";
import { ArtifactCard, type ArtifactEvent, collectArtifacts } from "./Artifacts.tsx";
import { ChatDrawing, DesignCard } from "./CadPanel.tsx";
import { Composer, composerFor, rememberedApprovals } from "./Composer.tsx";
import { type HelperActivity, HelperGraph } from "./HelperGraph.tsx";
import { msg, plural, t } from "./i18n.tsx";
import {
  ChevronIcon,
  CodeIcon,
  DocIcon,
  EditIcon,
  ImageIcon,
  NoteIcon,
  SearchIcon,
  TerminalIcon,
} from "./icons.tsx";
import { MarkdownText, printMarkdown } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { startLike } from "./newStart.ts";
import { peek } from "./Peek.tsx";
import { ChatPreview } from "./PreviewPane.tsx";
import { useSideColumn } from "./SideColumn.tsx";
import { type Request, useStore } from "./store.tsx";
import { failureReason } from "./threadNoise.ts";
import { FolderChip } from "./UsageMeter.tsx";
import { StatusMark, useAction, useNow, WorkingWave } from "./ui.tsx";
import { type Speaker, useSpeaker } from "./voice.ts";
import { FlowLayout, useFlowOpen, WorkflowPanel } from "./WorkflowPanel.tsx";

type Of<K extends RunEvent["kind"]> = Extract<RunEvent, { kind: K }>;

/**
 * Whose agent the cards belong to: a run's thread or a chat's. Answers and undos go back to it with the
 * matching request.
 */
export type CardHost = { kind: "run"; run: RunSummary } | { kind: "chat"; chat: ChatSummary };

const summaryOf = (host: CardHost): RunSummary | ChatSummary => (host.kind === "run" ? host.run : host.chat);

/** The agent's turn is over (an approval or a question still open counts as part of it). */
const atRest = (host: CardHost): boolean =>
  host.kind === "run" ? !isBusy(host.run.status) : host.chat.status === "idle";

/** Why an expired card shows no buttons, in its tooltip. */
const EXPIRED_TITLE = msg(
  "The agent was restarted before this was answered, so it no longer waits for it. Send a message to go on.",
);

/** The longest line a tool's input gets on its row; the whole input is one click away. */
const INPUT_LINE_CHARS = 140;

/**
 * A tool's input in one readable line: its main argument when it has one (a command, a path, a query),
 * otherwise its fields as `key value` pairs, lists by their length, never raw JSON.
 */
export function toolInputLine(input: unknown): string {
  if (!input || typeof input !== "object") return input === undefined ? "" : String(input);
  const fields = input as Record<string, unknown>;
  for (const key of ["command", "file_path", "path", "pattern", "url", "query", "title", "topic", "name"]) {
    const value = fields[key];
    if (typeof value === "string") return value.slice(0, INPUT_LINE_CHARS);
  }
  const parts = Object.entries(fields).flatMap(([key, value]): string[] => {
    if (typeof value === "string") return [`${key} ${value.split("\n", 1)[0]?.slice(0, 48) ?? ""}`];
    if (typeof value === "number" || typeof value === "boolean") return [`${key} ${value}`];
    if (Array.isArray(value)) return [`${key} (${value.length})`];
    return [];
  });
  return parts.join(" · ").slice(0, INPUT_LINE_CHARS);
}

/** A file the agent changed in a conversation, for the side column's Files tab. */
export interface EditedFile {
  path: string;
  /** How many calls changed it. */
  edits: number;
  /** The last change's output (its diff or note), for peek. */
  output: string;
  /** Whether the last change went through. */
  ok: boolean;
}

/** The files a conversation's edit tools changed, the last changed first. */
export function editedFiles(index: EventIndex): EditedFile[] {
  const files = new Map<string, EditedFile>();
  for (const call of index.calls.values()) {
    if (toolKind(call.name) !== "edit") continue;
    const path = toolInputLine(call.input);
    const result = index.results.get(call.callId);
    if (!path || !result) continue;
    const before = files.get(path);
    files.delete(path);
    files.set(path, { path, edits: (before?.edits ?? 0) + 1, output: result.output, ok: result.ok });
  }
  return [...files.values()].reverse();
}

/** What a tool does, by its name, for the row's icon: Claude Code's names and Vidar's own alike. */
export type ToolKind = "shell" | "search" | "read" | "edit" | "other";

const TOOL_KINDS: Record<string, ToolKind> = {
  bash: "shell",
  shell: "shell",
  powershell: "shell",
  command: "shell",
  bashoutput: "shell",
  grep: "search",
  glob: "search",
  find: "search",
  search: "search",
  web_search: "search",
  websearch: "search",
  toolsearch: "search",
  lsp: "search",
  read: "read",
  read_file: "read",
  ls: "read",
  fetch: "read",
  webfetch: "read",
  notebookread: "read",
  edit: "edit",
  multiedit: "edit",
  write: "edit",
  notebookedit: "edit",
  apply_patch: "edit",
};

/** An MCP tool (`mcp__server__name`) counts by its own name. */
export const toolKind = (name: string): ToolKind =>
  TOOL_KINDS[name.toLowerCase().replace(/^mcp__.*__/, "")] ?? "other";

const TOOL_ICON: Record<ToolKind, () => ReactNode> = {
  shell: TerminalIcon,
  search: SearchIcon,
  read: DocIcon,
  edit: EditIcon,
  other: CodeIcon,
};

/**
 * A tool call as one quiet row (icon, name, its main argument, how it went) that opens to show the output.
 * Rows that follow each other stack into one run of work (styles.css, "The agent's work").
 */
function ToolCall({ call, result }: { call: Of<"tool_call">; result?: Of<"tool_result"> }) {
  const kind = toolKind(call.name);
  const KindIcon = TOOL_ICON[kind];
  const state = result ? (result.ok ? "done" : "failed") : "running";
  const input = toolInputLine(call.input);
  // A failed call says why on its row, when its output says it; the output itself opens below.
  const reason = result && !result.ok ? failureReason(result.output) : undefined;
  return (
    <details className="tool" data-kind={kind} data-state={state}>
      <summary title={input}>
        <span className="tool-icon" aria-hidden="true">
          <KindIcon />
        </span>
        {call.agent && <span className="agent-tag">{call.agent}</span>}
        <span className="tool-name">{call.name}</span>
        <code className="tool-input">{input}</code>
        <span className="tool-state" data-ok={result ? result.ok : undefined}>
          {state === "running" && <StatusMark status="working" />}
          <span className={state === "failed" ? undefined : "sr-only"}>
            {state === "done" ? t("done") : state === "failed" ? t("failed") : t("running")}
          </span>
        </span>
        {result && (kind === "read" || kind === "edit") && (
          <button
            type="button"
            className="tool-peek"
            title={t("Take a quick look")}
            onClick={(event) => {
              // A look over the page; the row stays as it was.
              event.preventDefault();
              event.stopPropagation();
              peek({
                title: input || call.name,
                kind: call.name,
                body: <pre className="peek-pre">{result.output || t("No output yet.")}</pre>,
              });
            }}
          >
            {t("Peek")}
          </button>
        )}
        <span className="tool-chevron" aria-hidden="true">
          <ChevronIcon />
        </span>
        {reason && (
          <span className="tool-reason" title={reason}>
            {reason}
          </span>
        )}
      </summary>
      <pre className="tool-output">{result?.output || t("No output yet.")}</pre>
    </details>
  );
}

/**
 * An approval or a question nobody answered whose agent was released (a service restart, say): it blocks
 * nothing any more, so it is one muted line without buttons.
 */
function ExpiredCard({ kind, text }: { kind: string; text: string }) {
  return (
    <div className="expired-card" title={t(EXPIRED_TITLE)}>
      <strong>{kind}</strong>
      <span className="expired-text">{text.split("\n", 1)[0]}</span>
      <span className="expired-tag">{t("Expired")}</span>
    </div>
  );
}

/**
 * An approval or a question nobody answered that is not pending is expired once its agent is at rest or
 * the run moved on since (a later status). A fresh one can arrive before the summary lists it as pending:
 * engines send `status: waiting` before the approval, so no later status follows it yet.
 */
const isExpired = (host: CardHost, index: EventIndex, id: string): boolean =>
  atRest(host) || index.passed.has(id);

function ApprovalCard({
  host,
  approval,
  resolution,
  index,
}: {
  host: CardHost;
  approval: Of<"approval">;
  resolution?: Of<"approval_resolved">;
  index: EventIndex;
}) {
  const listed = summaryOf(host).pendingApprovals.some((p) => p.approvalId === approval.approvalId);
  const expired = !listed && !resolution && isExpired(host, index, approval.approvalId);
  if (expired) return <ExpiredCard kind={t("Approval")} text={`${approval.tool} · ${approval.summary}`} />;
  const pending = listed || !resolution;
  const answer = (allow: boolean): Request =>
    host.kind === "run"
      ? { type: "run_answer", runId: host.run.id, approvalId: approval.approvalId, allow }
      : { type: "chat_answer", chatId: host.chat.id, approvalId: approval.approvalId, allow };
  return (
    <div className="approval-card" data-pending={pending ? "true" : undefined}>
      <div className="approval-head">
        <strong>{pending ? t("Allow this?") : t("Approval")}</strong>
        <span className="muted">{approval.tool}</span>
        {approval.agent && <span className="agent-tag">{approval.agent}</span>}
      </div>
      <pre className="approval-summary">{approval.summary}</pre>
      {pending ? (
        <ApprovalButtons answer={answer} />
      ) : (
        <span className="muted">{resolution?.allowed ? t("Allowed") : t("Denied")}</span>
      )}
    </div>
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

/** The next status a click on a step's mark gives it. */
const NEXT_STATUS: Record<TodoItem["status"], TodoItem["status"]> = {
  pending: "in_progress",
  in_progress: "done",
  done: "untried",
  untried: "dropped",
  dropped: "pending",
};

/** The surfaces the gates name (ADR 0041); a free word shows as written. */
const SURFACE_LABEL: Record<string, string> = {
  desktop: msg("Desktop"),
  phone: msg("Phone"),
  service: msg("Service"),
  bot: msg("Bot"),
  device: msg("Device"),
  text: msg("Text"),
  docs: msg("Docs"),
};

/** What a step carries besides its text: where it shows up, and its check, proof or reason. */
function PlanMeta({ item }: { item: TodoItem }) {
  const surfaces = item.surfaces ?? [];
  const [label, note] =
    item.status === "done" && item.proof
      ? [t("Proof"), item.proof]
      : (item.status === "untried" || item.status === "dropped") && item.reason
        ? [item.status === "untried" ? t("Not tried") : t("Why"), item.reason]
        : item.check
          ? [t("How to check"), item.check]
          : [undefined, undefined];
  if (surfaces.length === 0 && note === undefined) return null;
  return (
    <span className="plan-meta">
      {surfaces.map((surface) => {
        const known = SURFACE_LABEL[surface];
        return (
          <span key={surface} className="plan-surface">
            {known ? t(known) : surface}
          </span>
        );
      })}
      {note !== undefined && (
        <span className="plan-note" title={note}>
          <span className="plan-note-label">{label}:</span> {note}
        </span>
      )}
    </span>
  );
}

/**
 * The user's version of the plan, edited in place: a step's text, its status (a click on its mark), its
 * place (up and down), removed, or a new one added. Saving sends the whole list (`chat_plan_set`) and the
 * agent works from it; nothing changes until Save.
 */
export function PlanEditor({
  chatId,
  items,
  onDone,
}: {
  chatId: string;
  items: readonly TodoItem[];
  onDone: () => void;
}) {
  const { request } = useStore();
  const [steps, setSteps] = useState(() => items.map((item, index) => ({ ...item, key: index })));
  const [next, setNext] = useState(items.length);
  const [added, setAdded] = useState("");
  const save = useAction(
    () =>
      request({
        type: "chat_plan_set",
        chatId,
        items: steps
          .filter((step) => step.text.trim())
          // A step keeps what the agent gave it (surfaces, check, proof, reason) besides what the user changed.
          .map(({ key: _key, ...step }) => ({ ...step, text: step.text.trim() })),
      }),
    onDone,
  );
  const change = (index: number, patch: Partial<TodoItem>) =>
    setSteps((now) => now.map((step, at) => (at === index ? { ...step, ...patch } : step)));
  const move = (index: number, by: number) =>
    setSteps((now) => {
      const to = index + by;
      if (to < 0 || to >= now.length) return now;
      const copy = [...now];
      const [step] = copy.splice(index, 1);
      if (step) copy.splice(to, 0, step);
      return copy;
    });
  const add = () => {
    const text = added.trim();
    if (!text) return;
    setSteps((now) => [...now, { text, status: "pending", key: next }]);
    setNext((n) => n + 1);
    setAdded("");
  };
  return (
    <form
      className="plan-editor"
      aria-label={t("Edit the plan")}
      onSubmit={(event) => {
        // Enter in the new step's field adds it; anywhere else it saves.
        event.preventDefault();
        if (added.trim()) add();
        else void save.trigger();
      }}
    >
      <ol className="plan-list plan-edit-list">
        {steps.map((step, index) => (
          <li key={step.key} className="plan-item plan-edit-item" data-status={step.status}>
            <button
              type="button"
              className="plan-mark plan-mark-button"
              title={t("{status} · click to change", { status: t(PLAN_LABEL[step.status]) })}
              aria-label={t("Step {n}: {status}", { n: index + 1, status: t(PLAN_LABEL[step.status]) })}
              onClick={() => change(index, { status: NEXT_STATUS[step.status] })}
            >
              {PLAN_MARK[step.status]}
            </button>
            <input
              type="text"
              value={step.text}
              aria-label={t("Step {n}", { n: index + 1 })}
              onChange={(event) => change(index, { text: event.target.value })}
            />
            <span className="plan-edit-tools">
              <button
                type="button"
                className="icon-button"
                aria-label={t("Move up")}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={t("Move down")}
                disabled={index === steps.length - 1}
                onClick={() => move(index, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={t("Remove step {n}", { n: index + 1 })}
                onClick={() => setSteps((now) => now.filter((_, at) => at !== index))}
              >
                ×
              </button>
            </span>
          </li>
        ))}
        <li className="plan-item plan-edit-item plan-edit-new">
          <span className="plan-mark" aria-hidden="true">
            +
          </span>
          <input
            type="text"
            value={added}
            placeholder={t("Add a step…")}
            aria-label={t("New step")}
            onChange={(event) => setAdded(event.target.value)}
          />
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={!added.trim()}
            onClick={add}
          >
            {t("Add")}
          </button>
        </li>
      </ol>
      <div className="plan-edit-foot">
        {save.error && (
          <span className="inline-error" role="alert">
            {save.error}
          </span>
        )}
        <span className="muted">{t("The agent works from your plan after its current step.")}</span>
        <button type="button" className="button button-secondary button-small" onClick={onDone}>
          {t("Cancel")}
        </button>
        {/* The submit button lets Enter in a field submit the form: it adds the new step, or saves. */}
        <button type="submit" className="button button-small" disabled={save.busy}>
          {t("Save plan")}
        </button>
      </div>
    </form>
  );
}

/**
 * The agent's latest plan, right above the composer and outside the thread's scroll: closed it is one line
 * with the step in progress, open the whole list. It takes room of its own, so it never covers the
 * conversation. With `chatId` the user can edit it (`PlanEditor`), or write one while there is none.
 */
/** A step's words with its note, for the hover of a one-line step. */
function stepTitle(item: TodoItem): string {
  const note =
    item.status === "done"
      ? item.proof
      : item.status === "pending" || item.status === "in_progress"
        ? item.check
        : item.reason;
  return note ? `${item.text}\n${note}` : item.text;
}

export function Plan({
  items,
  chatId,
  defaultOpen = false,
  compact = false,
}: {
  items: readonly TodoItem[];
  chatId?: string;
  defaultOpen?: boolean;
  /** Above the composer: one line a step, the finished steps folded into one row, details on hover. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [editing, setEditing] = useState(false);
  const [doneShown, setDoneShown] = useState(false);
  const done = items.filter((item) => item.status === "done").length;
  // A dropped step is closed: the agent said why it left it, so it no longer counts as work ahead.
  const dropped = items.filter((item) => item.status === "dropped").length;
  // A step that was built but not checked is closed too, but never counts as done.
  const untried = items.filter((item) => item.status === "untried").length;
  const current =
    items.find((item) => item.status === "in_progress") ?? items.find((item) => item.status === "pending");
  return (
    <details
      className="plan"
      open={open || editing}
      data-editing={editing || undefined}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="plan-chevron" aria-hidden="true">
          <ChevronIcon />
        </span>
        <strong>{t("Plan")}</strong>
        <span className="muted">
          {items.length === 0 ? t("none yet") : t("{done} of {total} done", { done, total: items.length })}
          {dropped > 0 && ` · ${plural(dropped, "{count} dropped", "{count} dropped")}`}
          {untried > 0 && ` · ${plural(untried, "{count} not tried", "{count} not tried")}`}
        </span>
        {!open && !editing && current && (
          <span className="plan-current" data-status={current.status}>
            {current.text}
          </span>
        )}
        {chatId && !editing && (
          <button
            type="button"
            className="link-button plan-edit"
            onClick={(event) => {
              // The button sits in the summary: it opens the editor, not the fold.
              event.preventDefault();
              setEditing(true);
            }}
          >
            {items.length === 0 ? t("Write one") : t("Edit")}
          </button>
        )}
        {items.length > 0 && (
          <span className="plan-progress" aria-hidden="true">
            <span
              className="plan-progress-fill"
              style={{ width: `${((done + dropped + untried) / items.length) * 100}%` }}
            />
          </span>
        )}
      </summary>
      {editing && chatId ? (
        <PlanEditor chatId={chatId} items={items} onDone={() => setEditing(false)} />
      ) : (
        <ol className="plan-list" data-compact={compact || undefined}>
          {compact && done > 1 && (
            <li className="plan-item plan-done-fold" data-status="done">
              <button
                type="button"
                className="link-button"
                aria-expanded={doneShown}
                onClick={() => setDoneShown((shown) => !shown)}
              >
                <span className="plan-mark" aria-hidden="true">
                  {PLAN_MARK.done}
                </span>{" "}
                {plural(done, "{count} done", "{count} done")}
              </button>
            </li>
          )}
          {items.map((item, index) => {
            if (compact && done > 1 && item.status === "done" && !doneShown) return null;
            return (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: a plan step is identified by its position.
                key={index}
                className="plan-item"
                data-status={item.status}
                title={compact ? stepTitle(item) : undefined}
              >
                <span className="plan-mark" role="img" aria-label={t(PLAN_LABEL[item.status])}>
                  {PLAN_MARK[item.status]}
                </span>
                <span className="plan-step">
                  <span className="plan-text">{item.text}</span>
                  {(!compact || item === current) && <PlanMeta item={item} />}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </details>
  );
}

/** One question's state from the summary and the events: still open, or answered (no answer: stopped). */
type QuestionState = { open: true } | { open: false; answer?: string };

/** What the user picked or typed for one open question of a set, before it is sent. */
type Draft = { option?: string; text: string };

const draftAnswer = (draft: Draft | undefined): string | undefined =>
  draft?.option ?? (draft?.text.trim() || undefined);

/**
 * A question the agent asked, or several it asked at once (`set`): each gets its own options and its own
 * field. A lone question is answered with one click or its field; a set collects one answer per question
 * and sends them together. Answered, it folds into the log.
 */
function QuestionCard({
  host,
  questions,
  index,
}: {
  host: CardHost;
  questions: readonly Of<"question">[];
  index: EventIndex;
}) {
  const { request } = useStore();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const listed = new Set(summaryOf(host).pendingQuestions.map((p) => p.questionId));
  const states = new Map<string, QuestionState>(
    questions.map(({ questionId }) => {
      const answered = index.answers.get(questionId);
      const state: QuestionState =
        listed.has(questionId) || !answered ? { open: true } : { open: false, answer: answered.answer };
      return [questionId, state];
    }),
  );
  const reply = (questionId: string, answer: string) =>
    request(
      host.kind === "run"
        ? { type: "run_reply_question", runId: host.run.id, questionId, answer }
        : { type: "chat_reply_question", chatId: host.chat.id, questionId, answer },
    );
  // One request per answer, in order; the first refusal stops the rest and shows.
  const send = useAction(async (answers: readonly (readonly [string, string])[]) => {
    const [head, ...rest] = answers;
    let ack = await reply(head?.[0] ?? "", head?.[1] ?? "");
    for (const [questionId, answer] of rest) {
      if (!ack.ok) break;
      ack = await reply(questionId, answer);
    }
    return ack;
  });

  const [first] = questions;
  if (first === undefined) return null;
  const several = questions.length > 1;
  const label = several ? t("Questions") : t("Question");
  const open = questions.filter((q) => states.get(q.questionId)?.open);
  if (
    questions.every((q) => !listed.has(q.questionId) && !index.answers.has(q.questionId)) &&
    questions.some((q) => isExpired(host, index, q.questionId))
  )
    return <ExpiredCard kind={label} text={first.question} />;

  if (open.length === 0)
    return (
      <div className="approval-card question-card">
        <div className="approval-head">
          <strong>{label}</strong>
        </div>
        <ol className="question-log">
          {questions.map((q) => {
            const state = states.get(q.questionId);
            const answer = state && !state.open ? state.answer : undefined;
            return (
              <li key={q.questionId}>
                <span className="question-log-text">{q.question.split("\n", 1)[0]}</span>
                <span
                  className="question-log-answer"
                  data-missing={answer === undefined ? "true" : undefined}
                >
                  {answer ?? t("Not answered: the turn was stopped")}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    );

  const setDraft = (questionId: string, draft: Draft) => {
    send.clear();
    setDrafts((current) => ({ ...current, [questionId]: draft }));
  };
  const ready = open.flatMap((q) => {
    const answer = draftAnswer(drafts[q.questionId]);
    return answer === undefined ? [] : [[q.questionId, answer] as const];
  });
  const showFoot = several || first.allowText;

  return (
    <form
      className="question-card"
      data-pending="true"
      aria-label={t("The agent asks")}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready.length > 0 && !send.busy) void send.trigger(ready);
      }}
    >
      <div className="question-head">
        <span className="question-mark" aria-hidden="true">
          ?
        </span>
        <strong>
          {several ? t("The agent asks {count} questions", { count: questions.length }) : t("The agent asks")}
        </strong>
        {several && (
          <span className="question-progress">
            {t("{done} of {count} answered", {
              done: questions.length - open.length,
              count: questions.length,
            })}
          </span>
        )}
      </div>
      <ol className="question-list">
        {questions.map((q, position) => {
          const state = states.get(q.questionId);
          const draft = drafts[q.questionId] ?? { text: "" };
          return (
            <li key={q.questionId} className="question-item" data-done={state?.open ? undefined : "true"}>
              {several && (
                <span className="question-number" aria-hidden="true">
                  {state?.open ? position + 1 : "✓"}
                </span>
              )}
              <div className="question-body">
                <p className="question-text">{q.question}</p>
                {state && !state.open ? (
                  <span className="question-given">
                    {state.answer ?? t("Not answered: the turn was stopped")}
                  </span>
                ) : (
                  <>
                    {q.options.length > 0 && (
                      <div className="question-options">
                        {q.options.map((option) => (
                          <button
                            key={option}
                            type="button"
                            className="question-option"
                            aria-pressed={several ? draft.option === option : undefined}
                            disabled={send.busy}
                            onClick={() =>
                              several
                                ? setDraft(q.questionId, {
                                    ...(draft.option === option ? {} : { option }),
                                    text: "",
                                  })
                                : void send.trigger([[q.questionId, option]])
                            }
                          >
                            {option}
                          </button>
                        ))}
                      </div>
                    )}
                    {q.allowText && (
                      <input
                        className="question-input"
                        value={draft.text}
                        placeholder={
                          q.options.length > 0 ? t("Or answer in your own words") : t("Your answer")
                        }
                        aria-label={
                          several ? t("Answer to question {n}", { n: position + 1 }) : t("Your answer")
                        }
                        disabled={send.busy}
                        onChange={(event) => setDraft(q.questionId, { text: event.target.value })}
                      />
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {(showFoot || send.error) && (
        <div className="question-foot">
          {send.error && (
            <span className="inline-error" role="alert">
              {send.error}
            </span>
          )}
          {several && ready.length < open.length && (
            <span className="question-hint">
              {plural(
                open.length - ready.length,
                "{count} question still open",
                "{count} questions still open",
              )}
            </span>
          )}
          {showFoot && (
            <button
              type="submit"
              className="button button-primary button-small"
              disabled={ready.length === 0 || send.busy}
            >
              {ready.length > 1 ? t("Send {count} answers", { count: ready.length }) : t("Answer")}
            </button>
          )}
        </div>
      )}
    </form>
  );
}

const CHANGE_LABEL: Record<Of<"checkpoint">["files"][number]["change"], string> = {
  added: msg("added"),
  modified: msg("changed"),
  deleted: msg("deleted"),
};

/** How many changed files a turn's card lists before "show more": a long list would bury the answer above it. */
const CHECKPOINT_SHOWN = 6;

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
  const [showAll, setShowAll] = useState(false);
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
  // The agent keeps its checkpoints in memory: those of an agent that was released or restarted are gone.
  const undoable = summaryOf(host).undoable.includes(checkpointId);
  const idle = atRest(host);
  const count = checkpoint.files.length;
  const label =
    laterKept > 0 ? t("Undo changes of this turn and later ones") : t("Undo changes of this turn");
  return (
    <div className="checkpoint-card" data-undone={undone ? "true" : undefined}>
      <div className="checkpoint-head">
        <strong>
          {undone ? t("Undone: ") : ""}
          {plural(count, "{count} file changed in this turn", "{count} files changed in this turn")}
        </strong>
        {!undone && undoable && !confirming && (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={!idle}
            title={idle ? undefined : t("Possible once the agent finishes its turn")}
            onClick={() => setConfirming(true)}
          >
            {label}
          </button>
        )}
      </div>
      <ul className="checkpoint-files">
        {(showAll ? checkpoint.files : checkpoint.files.slice(0, CHECKPOINT_SHOWN)).map((file) => (
          <li key={file.path}>
            <span className="checkpoint-change" data-change={file.change}>
              {t(CHANGE_LABEL[file.change])}
            </span>
            <code className="checkpoint-path">{file.path}</code>
          </li>
        ))}
        {!showAll && count > CHECKPOINT_SHOWN && (
          <li>
            <button type="button" className="link-button" onClick={() => setShowAll(true)}>
              {plural(count - CHECKPOINT_SHOWN, "Show {count} more file", "Show {count} more files")}
            </button>
          </li>
        )}
      </ul>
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
      {!undone && !undoable && (
        <span className="muted">
          {t("These changes can no longer be undone: the agent has restarted since.")}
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
  helpers: ReadonlyMap<string, ReadonlyMap<string, HelperActivity>>;
  results: ReadonlyMap<string, Of<"tool_result">>;
  resolutions: ReadonlyMap<string, Of<"approval_resolved">>;
  answers: ReadonlyMap<string, Of<"question_answered">>;
  /** Tool calls by id, so advice can name the call it is about. */
  calls: ReadonlyMap<string, Of<"tool_call">>;
  undone: ReadonlySet<string>;
  /** Every checkpoint in order, to count the later ones an undo takes along. */
  checkpointIds: readonly string[];
  /** Approvals and questions a later `status` event follows: the run moved on since they were asked. */
  passed: ReadonlySet<string>;
  /** Each artifact's versions, oldest first. */
  artifacts: Map<string, ArtifactEvent[]>;
  /** Questions the agent asked at once, by set id, in order: the first one's card shows them all. */
  questionSets: ReadonlyMap<string, readonly Of<"question">[]>;
  /** The latest plan a plan-mode turn proposed, while the agent has not started on anything since. */
  openProposal?: Of<"plan_proposed">;
}

export function indexEvents(events: Iterable<RunEvent>): EventIndex {
  const helpers = new Map<string, Map<string, HelperActivity>>();
  const results = new Map<string, Of<"tool_result">>();
  const calls = new Map<string, Of<"tool_call">>();
  const resolutions = new Map<string, Of<"approval_resolved">>();
  const answers = new Map<string, Of<"question_answered">>();
  const undone = new Set<string>();
  const checkpointIds: string[] = [];
  const passed = new Set<string>();
  let asked: string[] = [];
  const artifacts = new Map<string, ArtifactEvent[]>();
  const questionSets = new Map<string, Of<"question">[]>();
  let openProposal: Of<"plan_proposed"> | undefined;
  for (const event of events) {
    // A proposal is open until the agent works again: approved, changed or answered in another way.
    if (event.kind === "plan_proposed") openProposal = event;
    else if (event.kind === "tool_call" || event.kind === "todo" || event.kind === "plan_report")
      openProposal = undefined;
    if (event.kind === "artifact")
      artifacts.set(event.artifactId, [...(artifacts.get(event.artifactId) ?? []), event]);
    if (event.kind === "helper_batch") {
      helpers.set(event.batchId, new Map(event.assignments.map(({ name }) => [name, {}])));
    } else if (event.kind === "helper_state") {
      const activity = helpers.get(event.batchId)?.get(event.name);
      if (activity) activity.state = event.state;
    } else if (event.kind === "usage" && event.helper) {
      const activity = helpers.get(event.helper.batchId)?.get(event.helper.name);
      if (activity)
        activity.tokens =
          (activity.tokens ?? 0) + event.inputTokens + event.outputTokens + event.cacheWriteTokens;
    }
    if (event.kind === "tool_call") calls.set(event.callId, event);
    if (event.kind === "tool_result") results.set(event.callId, event);
    if (event.kind === "approval_resolved") resolutions.set(event.approvalId, event);
    if (event.kind === "question_answered") answers.set(event.questionId, event);
    if (event.kind === "checkpoint_undone") undone.add(event.checkpointId);
    if (event.kind === "checkpoint") checkpointIds.push(event.checkpointId);
    if (event.kind === "approval") asked.push(event.approvalId);
    if (event.kind === "question") {
      asked.push(event.questionId);
      if (event.set) questionSets.set(event.set.id, [...(questionSets.get(event.set.id) ?? []), event]);
    }
    if (event.kind === "status") {
      for (const id of asked) passed.add(id);
      asked = [];
    }
  }
  for (const set of questionSets.values()) set.sort((a, b) => (a.set?.index ?? 0) - (b.set?.index ?? 0));
  return {
    helpers,
    results,
    calls,
    resolutions,
    answers,
    undone,
    checkpointIds,
    passed,
    artifacts,
    questionSets,
    ...(openProposal ? { openProposal } : {}),
  };
}

/** Events shown as a card of their own; the others only update one (results, answers, undos) or show elsewhere. */
/** What woke a device agent, as its thread says it. */
const WAKE_LABEL: Record<Of<"wake">["trigger"], string> = {
  event: msg("Board event"),
  goal: msg("Goal step"),
  interval: msg("Periodic check"),
  agent: msg("Message from an agent"),
  card: msg("Card handed over"),
  phone: msg("Message from your phone"),
  finding: msg("Health check found something"),
  schedule: msg("Routine"),
  github: "GitHub",
  retry: msg("Going on after an error"),
  merge: msg("A merge to main"),
};

export const CARD_EVENTS: Partial<Record<RunEvent["kind"], true>> = {
  helper_batch: true,
  tool_call: true,
  approval: true,
  question: true,
  checkpoint: true,
  compacted: true,
  advice: true,
  artifact: true,
  design: true,
  thinking: true,
  wake: true,
  agent_message: true,
  plan_reminder: true,
  review: true,
  plan_report: true,
  plan_proposed: true,
};

/** What an approved plan runs in: the modes that build, YOLO first as the app's default. */
const BUILD_MODES: { id: BuildMode; label: string }[] = [
  { id: "yolo", label: "YOLO" },
  { id: "write", label: msg("Write") },
  { id: "always-ask", label: msg("Always ask") },
];

/**
 * A plan a plan-mode turn proposed (ADR 0041 §3): nothing changed yet. While it is the open proposal and the
 * agent rests, Approve sends it on in the mode picked here (the conversation's message box follows), and
 * Change puts the plan in the message box to say what should change.
 */
function PlanProposal({ host, event, open }: { host: CardHost; event: Of<"plan_proposed">; open: boolean }) {
  const { request } = useStore();
  const remembered = rememberedApprovals();
  const [mode, setMode] = useState<BuildMode>(remembered === "plan" ? "yolo" : remembered);
  const conversation = host.kind === "chat" ? `chat:${host.chat.id}` : `run:${host.run.id}`;
  const approve = useAction(
    () =>
      request(
        host.kind === "chat"
          ? {
              type: "chat_plan_approve",
              chatId: host.chat.id,
              approvals: mode,
              text: t("Plan approved. Go ahead."),
            }
          : {
              type: "run_plan_approve",
              runId: host.run.id,
              approvals: mode,
              text: t("Plan approved. Go ahead."),
            },
      ),
    () => composerFor(conversation)?.approvals(mode),
  );
  const change = () => {
    const quoted = event.items.map((item, index) => `> ${index + 1}. ${item.text}`).join("\n");
    composerFor(conversation)?.insert(`${t("Change the plan:")}\n${quoted}\n\n`, false);
  };
  const live = open && atRest(host);
  return (
    <section className="plan-report plan-proposal" aria-label={t("Proposed plan")}>
      <div className="plan-report-head">
        <strong>{t("Proposed plan")}</strong>
        <span className="muted">
          {plural(event.items.length, "{count} step", "{count} steps")} · {t("nothing changed yet")}
        </span>
      </div>
      <PlanSteps items={event.items} />
      {live && (
        <div className="plan-proposal-actions">
          <label className="plan-proposal-mode">
            <span className="muted">{t("Then build in")}</span>
            <select
              value={mode}
              disabled={approve.busy}
              onChange={(e) => setMode(e.target.value as BuildMode)}
            >
              {BUILD_MODES.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.id === "yolo" ? option.label : t(option.label)}
                </option>
              ))}
            </select>
          </label>
          {/* The two answers stay side by side when a phone wraps the row. */}
          <span className="plan-proposal-buttons">
            <button
              type="button"
              className="button button-small"
              disabled={approve.busy}
              onClick={() => void approve.trigger()}
            >
              {t("Approve")}
            </button>
            <button type="button" className="button button-secondary button-small" onClick={change}>
              {t("Change")}
            </button>
          </span>
          {approve.error && (
            <span className="inline-error" role="alert">
              {approve.error}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

/** A plan's steps with their marks and what each carries, as the report and a proposal show them. */
function PlanSteps({ items }: { items: readonly TodoItem[] }) {
  return (
    <ol className="plan-report-list">
      {items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a plan step is identified by its position.
        <li key={index} className="plan-item" data-status={item.status}>
          <span className="plan-mark" role="img" aria-label={t(PLAN_LABEL[item.status])}>
            {PLAN_MARK[item.status]}
          </span>
          <span className="plan-step">
            <span className="plan-text">{item.text}</span>
            <PlanMeta item={item} />
          </span>
        </li>
      ))}
    </ol>
  );
}

const GAP_LABEL: Record<Of<"review">["gaps"][number]["kind"], string> = {
  missing: msg("Missing"),
  place: msg("Left out"),
  unproven: msg("Unproven"),
};

/** The completion review (ADR 0041 §5): what it found missing, that nothing was, or that it could not run. */
function ReviewCard({ review }: { review: Of<"review"> }) {
  const text =
    review.error !== undefined
      ? t("Could not run: {reason}", { reason: review.error })
      : review.gaps.length === 0
        ? t("Nothing missing")
        : plural(
            review.gaps.length,
            "{count} gap, now open in the plan",
            "{count} gaps, now open in the plan",
          );
  const state = review.error !== undefined ? "failed" : review.gaps.length > 0 ? "gaps" : "ok";
  return (
    <div className="thread-wake thread-review" data-state={state}>
      <span className="log-trigger" data-trigger="plan">
        {t("Completion review")}
      </span>
      <span className="thread-wake-text">{text}</span>
      {review.gaps.length > 0 && (
        <ul className="review-gaps">
          {review.gaps.map((gap, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the gaps of one review never change.
            <li key={index} data-kind={gap.kind}>
              <strong>
                {gap.kind === "unproven" && gap.step !== undefined
                  ? t("Step {n} unproven", { n: gap.step })
                  : t(GAP_LABEL[gap.kind])}
              </strong>{" "}
              {gap.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The plan as one message left it, step by step with its proof or reason: the turn's report (ADR 0041 §4). */
function PlanReport({ items }: { items: readonly TodoItem[] }) {
  const count = (status: TodoItem["status"]) => items.filter((item) => item.status === status).length;
  const open = count("pending") + count("in_progress");
  return (
    <section className="plan-report" aria-label={t("Plan report")}>
      <div className="plan-report-head">
        <strong>{t("Plan report")}</strong>
        <span className="muted">
          {t("{done} of {total} done", { done: count("done"), total: items.length })}
          {count("untried") > 0 && ` · ${plural(count("untried"), "{count} not tried", "{count} not tried")}`}
          {count("dropped") > 0 && ` · ${plural(count("dropped"), "{count} dropped", "{count} dropped")}`}
          {open > 0 && ` · ${plural(open, "{count} still open", "{count} still open")}`}
        </span>
      </div>
      <PlanSteps items={items} />
    </section>
  );
}

const ADVICE_LABEL: Record<Of<"advice">["level"], string> = {
  nit: msg("Nit"),
  concern: msg("Concern"),
  blocker: msg("Blocker"),
};

/** The advisor's finding: its level, its text, and the tool call it is about when the timeline has it. */
function AdviceCard({ advice, call }: { advice: Of<"advice">; call?: Of<"tool_call"> | undefined }) {
  return (
    <div
      className="advice-card"
      data-level={advice.level}
      role={advice.level === "blocker" ? "alert" : undefined}
    >
      <div className="advice-head">
        {advice.agent && <span className="agent-tag">{advice.agent}</span>}
        <strong className="advice-level">{t(ADVICE_LABEL[advice.level])}</strong>
        <span className="advice-from">{t("Advisor")}</span>
        {call && (
          <span className="advice-call">
            {t("on")} <code>{call.name}</code> <code className="tool-input">{toolInputLine(call.input)}</code>
          </span>
        )}
      </div>
      <p className="advice-text">{advice.text}</p>
    </div>
  );
}

/**
 * Whether an event gets a row in the thread: one of the `CARD_EVENTS`, less the calls another card already
 * shows. With the plan shown (`planShown`: pinned above the thread, in the workflow panel or a device pane's
 * header), the `todo` tool's call is that plan as JSON: its row goes, unless it failed. The workflow panel
 * still lists every call.
 */
export function showsCard(event: RunEvent, index: EventIndex, planShown = false): boolean {
  if (!CARD_EVENTS[event.kind]) return false;
  if (event.kind !== "tool_call") return true;
  if (event.name === "artifact") return false;
  const ok = index.results.get(event.callId)?.ok;
  // Filing the chat under a topic shows in the sidebar; its row would only repeat it.
  if (event.name === "chat_topic") return ok === false;
  if (event.name === "ask" || (planShown && event.name === "todo")) return ok === false;
  return true;
}

/** The card of one of the `CARD_EVENTS`, the same in a run's thread and a chat's. */
export function EventCard({ host, event, index }: { host: CardHost; event: RunEvent; index: EventIndex }) {
  switch (event.kind) {
    case "helper_batch":
      return <HelperGraph batch={event} activity={index.helpers.get(event.batchId)} atRest={atRest(host)} />;
    case "tool_call":
      // An artifact shows as its own card below; its call would only repeat it.
      if (event.name === "artifact") return null;
      // The question card shows what was asked; the call only shows when it failed.
      if (event.name === "ask" && index.results.get(event.callId)?.ok !== false) return null;
      return <ToolCall call={event} result={index.results.get(event.callId)} />;
    case "thinking":
      return (
        <details className="thread-thinking">
          <summary>
            {t("Thought")}
            {event.agent ? ` (${event.agent})` : ""}
          </summary>
          <p>{event.text}</p>
        </details>
      );
    case "wake":
      return (
        <div className="thread-wake" data-trigger={event.trigger}>
          <span className="log-trigger" data-trigger={event.trigger}>
            {t(WAKE_LABEL[event.trigger])}
          </span>
          <span className="thread-wake-text">{event.text}</span>
        </div>
      );
    case "plan_reminder":
      // The agent tried to stop with steps of its plan open; the loop sent it back to them.
      return (
        <div className="thread-wake thread-plan-reminder">
          <span className="log-trigger" data-trigger="plan">
            {t("Plan reminder {attempt}/{max}", { attempt: event.attempt, max: event.max })}
          </span>
          <span className="thread-wake-text" title={event.open.join("\n")}>
            {plural(event.open.length, "{count} step still open", "{count} steps still open")}:{" "}
            {event.open.join(" · ")}
          </span>
        </div>
      );
    case "review":
      return <ReviewCard review={event} />;
    case "plan_report":
      return <PlanReport items={event.items} />;
    case "plan_proposed":
      return <PlanProposal host={host} event={event} open={index.openProposal === event} />;
    case "agent_message":
      return (
        <div className="thread-agent-message" data-direction={event.direction}>
          <span className="thread-agent-peer">
            {event.direction === "out"
              ? t("To {name}", { name: event.peer.title })
              : t("From {name}", { name: event.peer.title })}
            {event.wait && event.direction === "out" ? ` · ${t("waits for the answer")}` : ""}
          </span>
          <MarkdownText text={event.text} />
        </div>
      );
    case "design":
      return <DesignCard event={event} />;
    case "artifact":
      return (
        <ArtifactCard
          conversation={host.kind === "run" ? `run:${host.run.id}` : `chat:${host.chat.id}`}
          artifact={event}
          artifacts={index.artifacts}
        />
      );
    case "approval":
      return (
        <ApprovalCard
          host={host}
          approval={event}
          resolution={index.resolutions.get(event.approvalId)}
          index={index}
        />
      );
    case "question": {
      // A set shows as one card, at its first question.
      const set = event.set ? (index.questionSets.get(event.set.id) ?? [event]) : [event];
      if (set[0] !== event) return null;
      return <QuestionCard host={host} questions={set} index={index} />;
    }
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
            {event.cleared
              ? t("Context cleared: the agent starts fresh from here and no longer reads the messages above")
              : event.requested
                ? plural(
                    event.messages,
                    "{count} earlier message summarised to free context, as you asked",
                    "{count} earlier messages summarised to free context, as you asked",
                  )
                : plural(
                    event.messages,
                    "{count} earlier message summarised to free context",
                    "{count} earlier messages summarised to free context",
                  )}
          </span>
        </div>
      );
    case "advice":
      return (
        <AdviceCard
          advice={event}
          call={event.callId === undefined ? undefined : index.calls.get(event.callId)}
        />
      );
    default:
      return null;
  }
}

/** The user's words as typed, in a bubble on the right. */
export function UserMessage({ text, attachments }: { text: string; attachments?: readonly AttachmentRef[] }) {
  return (
    <li className="chat-msg chat-msg-user">
      <div className="chat-bubble">{text}</div>
      {/* What the message carried, by name; the model got the pictures and files themselves. */}
      {attachments && attachments.length > 0 && (
        <ul className="chat-attachments" aria-label={t("Attached")}>
          {attachments.map((attachment, index) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: two attachments may share a name.
              key={index}
              className="composer-chip"
              data-look={attachment.kind === "image" ? "image" : "note"}
            >
              {attachment.kind === "image" ? <ImageIcon /> : <NoteIcon />}
              <span className="composer-chip-name">{attachment.name}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** The agent's answer as Markdown, without a box, with copy, read aloud and save as PDF under it on hover. */
export function AgentMessage({
  id,
  text,
  model,
  speaker,
}: {
  /** Tells this answer apart for the speaker. */
  id: string;
  text: string;
  model?: string | undefined;
  speaker: Speaker;
}) {
  const answer = useRef<HTMLLIElement>(null);
  return (
    <li ref={answer} className="chat-msg chat-msg-assistant">
      <MarkdownText text={text} />
      <div className="chat-msg-meta">
        {model && <span>{model}</span>}
        <button
          type="button"
          className="link-button"
          onClick={() => void navigator.clipboard.writeText(text)}
        >
          {t("Copy")}
        </button>
        <button
          type="button"
          className="link-button"
          disabled={speaker.loading === id}
          onClick={() => void speaker.speak(id, text)}
        >
          {speaker.playing === id
            ? t("Stop reading")
            : speaker.loading === id
              ? t("Preparing…")
              : t("Read aloud")}
        </button>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            const markdown = answer.current?.querySelector<HTMLElement>(".markdown");
            // The PDF is named after the answer's first line, its heading if it starts with one.
            const first = text.split("\n").find((line) => line.trim() !== "") ?? "";
            if (markdown)
              void printMarkdown(markdown, first.replace(/^[#>*\s-]+/, "").slice(0, 60) || t("Answer"));
          }}
        >
          {t("Save as PDF")}
        </button>
      </div>
    </li>
  );
}

/**
 * The scrolling part of a conversation. It follows what arrives while the reader is at the bottom and
 * leaves them alone once they scroll up; `follow` changes whenever something arrived, `pin` whenever the
 * reader sent something (which brings them back to the end even after scrolling up). When a turn ends
 * (`busy` turns false) with the reader following, it goes back up to where the last answer starts, if
 * that is out of sight: what came after it (the changed files, say) should not be the first thing read.
 */
export function ThreadScroll({
  id,
  follow,
  pin,
  busy,
  children,
}: {
  id: string;
  follow: unknown;
  pin?: unknown;
  busy?: boolean;
  children: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const wasBusy = useRef(busy);
  useEffect(() => {
    const ended = wasBusy.current === true && busy === false;
    wasBusy.current = busy;
    const el = scroller.current;
    if (!ended || !el || !stick.current) return;
    // After the frame, so the answer's Markdown has its height.
    const frame = requestAnimationFrame(() => {
      const answers = el.querySelectorAll<HTMLElement>(".chat-msg-assistant");
      const answer = answers[answers.length - 1];
      if (!answer) return;
      const above = answer.getBoundingClientRect().top - el.getBoundingClientRect().top;
      if (above >= 0) return;
      stick.current = false;
      el.scrollTop += above - 12;
    });
    return () => cancelAnimationFrame(frame);
  }, [busy]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another conversation, or the reader's own message, starts at its end.
  useEffect(() => {
    stick.current = true;
  }, [id, pin]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow what arrives.
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [id, pin, follow]);
  // Content grows after it arrived (a streaming answer, Markdown, Mermaid, tool output, plan): no count
  // changes then. A child that takes another's place (the thread after "Loading…") is observed as it
  // arrives; observing an element twice is a no-op.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const growth = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    const observeChildren = () => {
      for (const child of el.children) growth.observe(child);
    };
    observeChildren();
    const arrivals = new MutationObserver(observeChildren);
    arrivals.observe(el, { childList: true });
    return () => {
      arrivals.disconnect();
      growth.disconnect();
    };
  }, []);
  return (
    <div
      ref={scroller}
      className="chat-scroll"
      onScroll={(event) => {
        const el = event.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
    >
      {children}
    </div>
  );
}

function RunThread({
  run,
  events,
  speaker,
  planShown,
}: {
  run: RunSummary;
  events: readonly StoredRunEvent[];
  speaker: Speaker;
  /** The plan shows above the thread or in the workflow panel: the `todo` tool's rows would repeat it. */
  planShown: boolean;
}) {
  const host: CardHost = { kind: "run", run };
  const index = indexEvents(events.map((stored) => stored.event));
  // The first model event names what the run uses; later ones are switches (fallback, account limit).
  const firstModelSeq = events.find((e) => e.event.kind === "model")?.seq;

  return (
    <ol className="chat-thread">
      {events.map(({ seq, event }) => {
        if (CARD_EVENTS[event.kind]) {
          return showsCard(event, index, planShown) ? (
            <li key={seq} className="chat-event" data-seq={seq}>
              <EventCard host={host} event={event} index={index} />
            </li>
          ) : null;
        }
        switch (event.kind) {
          case "message":
            return event.role === "user" ? (
              <UserMessage
                key={seq}
                text={event.text}
                {...(event.attachments ? { attachments: event.attachments } : {})}
              />
            ) : event.text === "" ? null : (
              <AgentMessage key={seq} id={String(seq)} text={event.text} speaker={speaker} />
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
                {seq === firstModelSeq
                  ? t("Using {model}", { model: event.model })
                  : t("Switched to {model}", { model: event.model })}{" "}
                · {event.reason}
              </li>
            ) : null;
          case "status":
            // `working` with a detail is an automatic retry after a temporary failure.
            return event.detail &&
              ["failed", "interrupted", "cancelled", "working"].includes(event.status) ? (
              <li key={seq} className="timeline-note">
                {event.detail}
              </li>
            ) : null;
          default:
            return null;
        }
      })}
      {speaker.error && (
        <li className="timeline-error" role="alert">
          {speaker.error}
        </li>
      )}
    </ol>
  );
}

/** What each failure class is called next to the failure. */
const FAILURE_LABEL: Record<FailureClass, string> = {
  auth: msg("Sign-in problem"),
  limit: msg("Limit reached"),
  timeout: msg("Timed out"),
  provider: msg("Provider trouble"),
  runtime: msg("Engine problem"),
  agent: msg("Agent stopped"),
  other: msg("Failed"),
};

/** The usual fix, shown next to the class. */
const FAILURE_FIX: Record<FailureClass, string> = {
  auth: msg("Sign in to the account again, or check its API key."),
  limit: msg("Wait for the limit to reset, or add another account for this provider."),
  timeout: msg("Try again; if it keeps timing out, split the task or pick a faster model."),
  provider: msg("The provider had trouble; try again shortly or switch the model."),
  runtime: msg("The engine or its process failed; check that it is installed and runs on its own."),
  agent: msg("The agent stopped before it finished; let it continue where it stopped."),
  other: msg("See the message; send a follow-up to try again."),
};

/**
 * The class of a chat's error and its usual fix, under the error row; chats keep no failure of their own.
 * `onContinue`, on the chat's last error while it rests: a button that lets a stopped agent go on.
 */
export function FailureHint({ message, onContinue }: { message: string; onContinue?: () => void }) {
  const failureClass = classifyFailure(message);
  return (
    <span className="failure-hint">
      <strong>{t(FAILURE_LABEL[failureClass])}</strong> · {t(FAILURE_FIX[failureClass])}
      {onContinue && failureClass === "agent" && (
        <button type="button" className="failure-continue" onClick={onContinue}>
          {t("Continue")}
        </button>
      )}
    </span>
  );
}

/** Above the composer while the run's last turn failed: what kind of failure, the usual fix, the retries. */
function FailureBanner({ failure, retrying }: { failure: RunFailure; retrying: boolean }) {
  const retries =
    failure.retries === 0
      ? undefined
      : retrying
        ? t("Retrying once on its own…")
        : failure.retries === 1
          ? t("Retried once on its own.")
          : t("Retried {count} times on its own.", { count: failure.retries });
  return (
    <div className="failure-banner" role="status" data-class={failure.class}>
      <strong className="failure-banner-class">{t(FAILURE_LABEL[failure.class])}</strong>
      <span>{t(FAILURE_FIX[failure.class])}</span>
      {retries && <span className="failure-banner-retries">{retries}</span>}
    </div>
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
    <aside className="raw-drawer" aria-label={t("Raw engine output")}>
      <div className="raw-head">
        <strong>{t("Raw engine output")}</strong>
        <span className="muted">{t("Live from now on, not stored")}</span>
        <button type="button" className="button button-secondary button-small" onClick={onClose}>
          {t("Close")}
        </button>
      </div>
      <div className="raw-body">
        {lines.length === 0 ? (
          <p className="muted">{t("Waiting for the next frame from the engine…")}</p>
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

function duration(seconds: number): string {
  return seconds < 60
    ? t("{n} s", { n: seconds })
    : t("{m} min {s} s", { m: Math.floor(seconds / 60), s: seconds % 60 });
}

const secondsSince = (iso: string, now: number): number =>
  Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));

/** How long the "finished" line stays after a turn ends. */
const FINISHED_SHOWN_MS = 12_000;

/**
 * The turn's state above the message box, outside the thread so it shows wherever the reader has
 * scrolled: working (since when, and since the last step once that is long, so a slow model does not
 * look like a hang), waiting for the user, and for a moment after the end, finished and how long it took.
 */
export function TurnStatus({
  status,
  since,
  lastStep,
  children,
}: {
  /** `waiting` is an approval or a question for the user. */
  status: "working" | "waiting" | "idle";
  /** When the turn started: the user's last message. */
  since: string | undefined;
  /** When the last event of the turn arrived. */
  lastStep?: string | undefined;
  /** Extra controls on the line while the turn is busy. */
  children?: ReactNode;
}) {
  const now = useNow(1000);
  const [finished, setFinished] = useState<number>();
  const started = useRef(since);
  const previous = useRef(status);
  if (status !== "idle") started.current = since;
  useEffect(() => {
    const ended = previous.current !== "idle" && status === "idle";
    previous.current = status;
    if (status !== "idle") {
      setFinished(undefined);
      return;
    }
    if (!ended) return;
    setFinished(started.current ? secondsSince(started.current, Date.now()) : 0);
    const timer = setTimeout(() => setFinished(undefined), FINISHED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [status]);

  if (status === "idle") {
    return finished === undefined ? null : (
      <output className="turn-status" data-status="idle">
        {/* The moment a turn ends: a check that pops once (ADR 0043). */}
        <span className="turn-done" aria-hidden="true">
          ✓
        </span>
        {finished > 0 ? t("Finished · took {elapsed}", { elapsed: duration(finished) }) : t("Finished")}
      </output>
    );
  }
  const quiet = lastStep ? secondsSince(lastStep, now) : 0;
  return (
    <output className="turn-status" data-status={status}>
      {status === "working" ? <WorkingWave /> : <StatusMark status={status} />}
      <strong>{status === "waiting" ? t("Waiting for you") : t("Working…")}</strong>
      {since && <span>{duration(secondsSince(since, now))}</span>}
      {status === "working" && quiet >= 20 && (
        <span className="muted">{t("{elapsed} since the last step", { elapsed: duration(quiet) })}</span>
      )}
      {children}
    </output>
  );
}

/**
 * A run as a conversation, the same as a chat: the thread, then the message box, which is always there
 * because a run takes the next message whenever its turn is over. Its title, place and status are in the
 * pane header; the raw engine output opens beside the thread.
 */
export function RunView({
  runId,
  rawOpen,
  onToggleRaw,
}: {
  runId: string;
  rawOpen: boolean;
  onToggleRaw: () => void;
}) {
  const { workspace, events, models, openRun } = useStore();
  const { go, open } = useNav();
  const run = workspace?.runs.find((r) => r.id === runId);
  const runEvents = events.get(runId);
  const plan = runEvents?.findLast((stored) => stored.event.kind === "todo")?.event;
  const speaker = useSpeaker();
  const [flowOpen, setFlowOpen] = useFlowOpen(`run:${runId}`);
  // The plan shows above the thread, or in the workflow panel while that is open.
  const planShown = plan?.kind === "todo" && plan.items.length > 0;
  const artifacts = useMemo(() => collectArtifacts((runEvents ?? []).map(({ event }) => event)), [runEvents]);
  const plainEvents = useMemo(() => (runEvents ?? []).map(({ event }) => event), [runEvents]);
  const files = useMemo(() => editedFiles(indexEvents(plainEvents)), [plainEvents]);
  const side = useSideColumn({
    conversation: `run:${runId}`,
    artifacts,
    files,
    plan: plan?.kind === "todo" ? plan.items : undefined,
    loaded: runEvents !== undefined,
    flowOpen,
    setFlowOpen,
    flow: run && (
      <WorkflowPanel
        host={{ kind: "run", run }}
        entries={runEvents ?? []}
        onClose={() => setFlowOpen(false)}
      />
    ),
  });

  useEffect(() => {
    openRun(runId);
  }, [runId, openRun]);

  if (!run) {
    return (
      <div className="chat-start">
        <p className="chat-welcome muted">
          {workspace ? t("This run is older than the 50 the service lists.") : t("Connecting…")}
        </p>
        {workspace && (
          <button type="button" className="button button-secondary" onClick={() => go({ page: "new" })}>
            {t("New chat")}
          </button>
        )}
      </div>
    );
  }

  const busy = isBusy(run.status);
  // Approvals and thinking reach Vidar's own engine on this computer only.
  const controlled = run.engine === "vidar" && run.machineId === undefined;
  // Claude Code on this computer takes the approval mode only (its thinking and profiles are its own).
  const approvable = controlled || (run.engine === "claude" && run.machineId === undefined);
  const runModel = models.find((m) => m.ref === run.model) ?? models.find((m) => m.id === run.model);
  const lastModel = runEvents?.findLast(({ event }) => event.kind === "model")?.event;
  const lastProvider = lastModel?.kind === "model" ? lastModel.provider : undefined;
  const answeredBy = lastModel?.kind === "model" ? lastModel.accountId : undefined;
  const turnStart =
    runEvents?.findLast(({ event }) => event.kind === "message" && event.role === "user")?.at ??
    run.updatedAt;
  return (
    <ChatPreview conversation={`run:${run.id}`} events={plainEvents} loaded={runEvents !== undefined}>
      <ChatDrawing conversation={`run:${run.id}`} events={plainEvents} loaded={runEvents !== undefined}>
        <ChatAgents conversation={`run:${run.id}`} events={plainEvents} loaded={runEvents !== undefined}>
          <FlowLayout panel={side.panel} focus={side.focus}>
            <div className="run-layout" data-raw={rawOpen ? "true" : undefined}>
              <div className="run-convo">
                <ThreadScroll
                  id={run.id}
                  follow={runEvents?.length ?? 0}
                  pin={
                    runEvents?.filter(({ event }) => event.kind === "message" && event.role === "user").length
                  }
                  busy={busy}
                >
                  {runEvents ? (
                    <RunThread run={run} events={runEvents} speaker={speaker} planShown={planShown} />
                  ) : (
                    <ol className="chat-thread">
                      <li className="muted">{t("Loading the conversation…")}</li>
                    </ol>
                  )}
                </ThreadScroll>
                <TurnStatus
                  status={run.status === "waiting" ? "waiting" : busy ? "working" : "idle"}
                  since={turnStart}
                  lastStep={runEvents?.at(-1)?.at ?? run.updatedAt}
                >
                  {!rawOpen && (
                    <button type="button" className="link-button" onClick={onToggleRaw}>
                      {t("Watch it write")}
                    </button>
                  )}
                </TurnStatus>
                {run.failure && <FailureBanner failure={run.failure} retrying={busy} />}
                {side.strip}
                <Composer
                  key={run.id}
                  conversation={`run:${run.id}`}
                  // The plan is the composer's top line while the side column is closed (ADR 0043).
                  {...(!side.open && planShown ? { plan: <Plan items={plan.items} compact /> } : {})}
                  cwd={run.cwd}
                  // Only Vidar's own agent takes pictures and files.
                  attach={run.engine === "vidar"}
                  // Vidar's own agent can go on with any provider's model from the next message.
                  withModel={controlled}
                  initialModel={controlled ? (run.modelRef ?? runModel?.ref ?? "") : ""}
                  initialAccountId={run.accountId ?? ""}
                  withControls={approvable}
                  leading={<FolderChip cwd={run.cwd} />}
                  usage={{
                    ...(run.contextTokens === undefined ? {} : { contextTokens: run.contextTokens }),
                    ...(run.contextBreakdown === undefined ? {} : { contextBreakdown: run.contextBreakdown }),
                    ...(run.model === undefined ? {} : { model: run.model }),
                    ...(lastProvider === undefined ? {} : { provider: lastProvider }),
                    ...(answeredBy === undefined ? {} : { answeredBy }),
                  }}
                  busy={busy}
                  stop={{ type: "run_stop", runId: run.id }}
                  queue={{
                    items: run.queued,
                    drop: (queuedId) => ({ type: "run_unqueue", runId: run.id, queuedId }),
                  }}
                  placeholder={t("Message the agent…")}
                  onSend={(text, model, accountId, controls, mode, attachments) => ({
                    type: "run_send",
                    runId: run.id,
                    text,
                    ...(attachments.length > 0 ? { attachments } : {}),
                    ...(controlled
                      ? { controls }
                      : approvable
                        ? { controls: { approvals: controls.approvals } }
                        : {}),
                    // Only a change goes along: the run keeps its model otherwise.
                    ...(controlled && model && model !== (run.modelRef ?? runModel?.ref) ? { model } : {}),
                    ...(controlled && accountId !== (run.accountId ?? "") ? { accountId } : {}),
                    ...(mode === undefined ? {} : { mode }),
                  })}
                  // Vidar's own agent holds its conversation, so it can be compacted and cleared like a chat's.
                  {...(controlled
                    ? {
                        commands: {
                          compact: { type: "run_compact", runId: run.id },
                          clear: { type: "run_clear", runId: run.id },
                          onNew: () => {
                            startLike({
                              folder: run.cwd,
                              model: run.modelRef ?? runModel?.ref ?? "",
                            });
                            open({ page: "new" }, "tab");
                          },
                        },
                      }
                    : {})}
                />
              </div>
              {rawOpen && <RawDrawer runId={runId} onClose={onToggleRaw} />}
            </div>
          </FlowLayout>
        </ChatAgents>
      </ChatDrawing>
    </ChatPreview>
  );
}
