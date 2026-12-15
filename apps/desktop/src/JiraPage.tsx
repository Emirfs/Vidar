/**
 * The Jira board (ADR 0019): Jira Software's own board of a project, read from Jira when the page opens and
 * after every sync: its columns in its order, the active sprint's issues (only the owner's by default), the
 * sprint's name and dates above, and the backlog folded below, never in the columns. Dragging a card to a
 * column moves the issue through a transition into one of that column's statuses; a card opens the issue in
 * a side panel with its description and comments, and, for an issue with a Jira task, the approvals
 * waiting on it and its assignment (folder, repository, agent); Back, Esc or the pane's Back return to the
 * board where it was scrolled. The project, the "only mine" switch and the last board read are kept while
 * the window lives, so coming back from an issue's task finds the board as it was. A site without Jira
 * Software, or a project without a board, gets the owner's issues by status instead. The connection
 * settings sit behind Connection: one Jira Cloud site with an e-mail and an API token (sent to the service
 * once, kept in the OS credential store), how syncing goes, and each project's default folder.
 */
import {
  JIRA_DEFAULT_INTERVAL_MINUTES,
  type JiraBoardColumn,
  type JiraBoardInfo,
  type JiraBoardIssue,
  type JiraBoardView,
  type JiraSprint,
  type JiraView,
  type TaskJira,
  type TaskView,
  type WorkspaceState,
} from "@vidar/protocol";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { PRIORITY_RANK } from "./BoardPage.tsx";
import { FolderInput } from "./FolderInput.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import { BackIcon, ChevronIcon, SettingsIcon, SyncIcon } from "./icons.tsx";
import {
  HandoffBadge,
  JiraApprovals,
  JiraAssignmentPanel,
  JiraIssuePanel,
  JiraTaskActions,
} from "./JiraTask.tsx";
import { JiraKey, type Point, pointBelow, useJiraMoveTo, useTransitionEntries } from "./jira.tsx";
import { boardColumns, issueApprovals, placeIssues } from "./jiraBoard.ts";
import { IconButton } from "./keys.tsx";
import { useMenu } from "./menu.tsx";
import { PaneFocusContext, useNav, usePaneBack } from "./nav.tsx";
import { restoreScroll } from "./paneHistory.ts";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";
import { folderLabel, STATUS_LABEL, StatusMark, timeAgo, useAction, useNow } from "./ui.tsx";

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span className="inline-error" role="alert">
      {error}
    </span>
  ) : null;
}

const STATUS: Record<JiraView["state"], { text: string; tone?: string }> = {
  off: { text: msg("Not connected") },
  ok: { text: msg("Connected") },
  syncing: { text: msg("Syncing…") },
  error: { text: msg("Sync failed"), tone: "negative" },
};

function ConnectionSection({ jira }: { jira: JiraView }) {
  const { request } = useStore();
  const connected = jira.state !== "off";
  const [site, setSite] = useState(jira.site ?? "");
  const [email, setEmail] = useState(jira.email ?? "");
  const [token, setToken] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [tested, setTested] = useState<string>();
  // The stored connection replaces what was typed whenever it changes (here or in another window).
  useEffect(() => setSite(jira.site ?? ""), [jira.site]);
  useEffect(() => setEmail(jira.email ?? ""), [jira.email]);

  const connect = useAction(
    () =>
      request({
        type: "jira_connect",
        site: site.trim(),
        email: email.trim(),
        ...(token.trim() ? { token: token.trim() } : {}),
      }),
    () => setToken(""),
  );
  const importFile = useAction(() => request({ type: "jira_import_token_file", site: site.trim() }));
  const test = useAction(
    () => request({ type: "jira_test" }),
    (ack) => setTested(ack.text ?? t("Jira answered.")),
  );
  const remove = useAction(
    () => request({ type: "jira_remove" }),
    () => {
      setConfirming(false);
      setTested(undefined);
    },
  );
  const busy = connect.busy || importFile.busy;
  const ready = Boolean(site.trim() && email.trim() && (connected || token.trim()));
  const status = STATUS[jira.state];

  return (
    <section className="panel" aria-labelledby="jira-connection-title">
      <div className="panel-head">
        <h2 className="panel-title" id="jira-connection-title">
          {t("Connection")}
        </h2>
        <span className="account-status" data-tone={status.tone}>
          {t(status.text)}
          {jira.account ? ` · ${jira.account}` : ""}
        </span>
      </div>
      <form
        className="cloud-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !busy) void connect.trigger();
        }}
      >
        <label className="field">
          <span className="field-label">{t("Site")}</span>
          <input
            type="url"
            value={site}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://your-team.atlassian.net"
            onChange={(event) => setSite(event.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">{t("E-mail")}</span>
          <input
            type="email"
            value={email}
            autoComplete="off"
            spellCheck={false}
            placeholder={t("The e-mail of your Atlassian account")}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">{t("API token")}</span>
          <input
            type="password"
            value={token}
            autoComplete="off"
            spellCheck={false}
            placeholder={
              connected ? t("A token is stored; type a new one to replace it") : t("Your API token")
            }
            onChange={(event) => setToken(event.target.value)}
          />
          <span className="field-hint">
            {t(
              "Create one at id.atlassian.com › Security › API tokens. It is kept in this computer's credential store and never shown again.",
            )}
          </span>
        </label>
        <div className="row-actions jira-actions">
          <button type="submit" className="button button-primary" disabled={!ready || busy}>
            {connect.busy ? t("Checking with Jira…") : connected ? t("Save") : t("Connect")}
          </button>
          {!servedRemotely && (
            <button
              type="button"
              className="button button-secondary"
              disabled={!site.trim() || busy}
              title={t(
                "Reads the e-mail (first line) and the token (second line) from that file on this computer",
              )}
              onClick={() => void importFile.trigger()}
            >
              {importFile.busy ? t("Importing…") : t("Import from ~/.jira_token.txt")}
            </button>
          )}
          {connected && (
            <button
              type="button"
              className="button button-secondary"
              disabled={test.busy}
              onClick={() => void test.trigger()}
            >
              {test.busy ? t("Testing…") : t("Test connection")}
            </button>
          )}
          {connected &&
            (confirming ? (
              <>
                <button
                  type="button"
                  className="button button-primary"
                  disabled={remove.busy}
                  onClick={() => void remove.trigger()}
                >
                  {t("Disconnect Jira")}
                </button>
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => setConfirming(false)}
                >
                  {t("Keep")}
                </button>
              </>
            ) : (
              <button type="button" className="button button-secondary" onClick={() => setConfirming(true)}>
                {t("Disconnect")}
              </button>
            ))}
        </div>
        {confirming && (
          <p className="field-hint">
            {t("Disconnecting stops syncing and deletes the stored token. Jira tasks stay on the board.")}
          </p>
        )}
        {tested && (
          <p className="field-hint" role="status">
            {tested}
          </p>
        )}
        <ErrorLine error={connect.error ?? importFile.error ?? test.error ?? remove.error} />
      </form>
    </section>
  );
}

function SyncSection({ jira }: { jira: JiraView }) {
  const { request } = useStore();
  const now = useNow(30_000);
  const [every, setEvery] = useState(String(jira.intervalMinutes));
  useEffect(() => setEvery(String(jira.intervalMinutes)), [jira.intervalMinutes]);
  const minutes = Number(every);
  const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440;
  const sync = useAction(() => request({ type: "jira_sync" }));
  const save = useAction(() => request({ type: "jira_set_interval", intervalMinutes: minutes }));
  const setAsk = useAction((ask: boolean) => request({ type: "jira_set_ask", ask }));

  return (
    <section className="panel" aria-labelledby="jira-sync-title">
      <div className="panel-head">
        <h2 className="panel-title" id="jira-sync-title">
          {t("Sync")}
        </h2>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={sync.busy || jira.state === "syncing"}
          onClick={() => void sync.trigger()}
        >
          {jira.state === "syncing" ? t("Syncing…") : t("Sync now")}
        </button>
      </div>
      <p className="field-hint">
        {jira.lastSyncAt ? (
          <span title={new Date(jira.lastSyncAt).toLocaleString(locale())}>
            {t("Last synced {time}.", { time: timeAgo(jira.lastSyncAt, now) })}
          </span>
        ) : (
          t("Not synced yet.")
        )}{" "}
        {t("Scope: issues assigned to you that are not done, plus those done in the last 14 days.")}
      </p>
      {jira.state === "error" && jira.error && (
        <p className="inline-error" role="alert">
          {jira.error}
        </p>
      )}
      <form
        className="token-form jira-interval"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && minutes !== jira.intervalMinutes) void save.trigger();
        }}
      >
        <label className="field">
          <span className="field-label">{t("Sync every (minutes)")}</span>
          <input
            type="number"
            min={1}
            max={1440}
            value={every}
            placeholder={String(JIRA_DEFAULT_INTERVAL_MINUTES)}
            onChange={(event) => setEvery(event.target.value)}
          />
        </label>
        <button
          type="submit"
          className="button button-secondary"
          disabled={!valid || minutes === jira.intervalMinutes || save.busy}
        >
          {t("Save")}
        </button>
      </form>
      <label className="check">
        <input
          type="checkbox"
          checked={jira.ask}
          disabled={setAsk.busy}
          onChange={(event) => void setAsk.trigger(event.target.checked)}
        />
        {t("Ask before writing to Jira")}
      </label>
      <p className="field-hint">
        {jira.ask
          ? t(
              "Agents' comments, transitions, assignments and edits wait for your approval, with exactly what changes.",
            )
          : t(
              "Agents comment, move, assign and edit your issues without asking. Each write shows in their chat and on the issue, where you can take it back. Nothing deletes or archives an issue.",
            )}
      </p>
      <ErrorLine error={sync.error ?? save.error ?? setAsk.error} />
    </section>
  );
}

function ProjectFolderRow({ project, folder }: { project: string; folder: string | undefined }) {
  const { workspace, request } = useStore();
  const home = workspace?.homeDir;
  const stored = folder ? folderLabel(folder, home) : "";
  const [value, setValue] = useState(stored);
  useEffect(() => setValue(stored), [stored]);
  const typed = value.trim();
  const save = useAction(() =>
    request({ type: "jira_project_folder", project, ...(typed ? { folder: typed } : {}) }),
  );
  return (
    <li className="jira-folder-row">
      <form
        className="jira-folder-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (typed !== stored) void save.trigger();
        }}
      >
        <span className="num jira-folder-project">{project}</span>
        <FolderInput
          value={value}
          onChange={setValue}
          placeholder={t("No default folder")}
          aria-label={t("Default folder of {project}", { project })}
        />
        <button
          type="submit"
          className="button button-secondary button-small"
          disabled={typed === stored || save.busy}
        >
          {typed || !stored ? t("Save") : t("Remove")}
        </button>
      </form>
      <ErrorLine error={save.error} />
    </li>
  );
}

function FoldersSection({ jira }: { jira: JiraView }) {
  const projects = [...new Set([...jira.projects, ...Object.keys(jira.projectFolders)])].sort((a, b) =>
    a.localeCompare(b),
  );
  return (
    <section className="panel" aria-labelledby="jira-folders-title">
      <div className="panel-head">
        <h2 className="panel-title" id="jira-folders-title">
          {t("Project folders")}
        </h2>
      </div>
      <p className="field-hint">
        {t(
          "The folder a Jira project's tasks work in: the repository the agent reads and changes. Tasks without a folder take it; a task with its own keeps it (change it in the task). Clear a folder to remove the mapping.",
        )}
      </p>
      {projects.length === 0 ? (
        <p className="muted empty-line">
          {t("The projects of your issues appear here after the first sync.")}
        </p>
      ) : (
        <ul className="jira-folders">
          {projects.map((project) => (
            <ProjectFolderRow key={project} project={project} folder={jira.projectFolders[project]} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** What a dragged card carries: the issue key (Jira Software board) or the task id (board by status). */
const ISSUE_TYPE = "application/x-vidar-jira-issue";

type Issue = TaskView & { jira: TaskJira };

/** The Jira task of a board issue, when one mirrors it. */
const taskOf = (tasks: readonly TaskView[], issue: JiraBoardIssue): Issue | undefined =>
  issue.taskId === undefined
    ? undefined
    : tasks.find((view): view is Issue => view.task.id === issue.taskId && view.jira !== undefined);

/** A card's foot for an issue with a Jira task: its agent or latest run, and what waits for approval. */
function TaskFoot({ view }: { view: Issue }) {
  const { workspace } = useStore();
  const agent = view.jiraAssignment?.agent;
  const latest = view.runs[0];
  const waiting = issueApprovals(view, workspace?.runs ?? []).length;
  return (
    <>
      {agent ? (
        <HandoffBadge agent={agent} />
      ) : latest ? (
        <span className="task-card-run" data-status={latest.status}>
          <StatusMark status={latest.status} />
          {t(STATUS_LABEL[latest.status])}
        </span>
      ) : (
        <span className="muted">{t("No agent yet")}</span>
      )}
      {waiting > 0 && (
        <span className="pill pill-warning">
          {plural(waiting, "{count} to approve", "{count} to approve")}
        </span>
      )}
    </>
  );
}

/** Where an issue's task works: its folder and repository. */
function TaskWhere({ view }: { view: Issue }) {
  const { workspace } = useStore();
  const { task } = view;
  const repo = view.jiraAssignment?.repo;
  if (!task.cwd && !repo) return null;
  return (
    <span className="jira-card-where">
      {task.cwd && (
        <span className="task-label" title={task.cwd}>
          {folderLabel(task.cwd, workspace?.homeDir)}
        </span>
      )}
      {repo && <span className="task-label num">{repo}</span>}
    </span>
  );
}

function IssueCard({
  jira,
  title,
  view,
  dragId,
  selected,
  onOpen,
}: {
  jira: Pick<TaskJira, "key" | "status" | "issueType" | "priority" | "assignee">;
  title: string;
  /** The issue's Jira task, if it has one. */
  view: Issue | undefined;
  dragId: string;
  selected: boolean;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="task-card jira-card"
        aria-pressed={selected}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData(ISSUE_TYPE, dragId);
          event.dataTransfer.effectAllowed = "move";
        }}
        onClick={onOpen}
      >
        <span className="task-card-jira">
          <JiraKey jira={jira} />
          <span className="task-card-jira-meta">
            {jira.issueType}
            {jira.priority ? ` · ${jira.priority}` : ""}
          </span>
        </span>
        <span className="task-card-title">{title}</span>
        {view && <TaskWhere view={view} />}
        <span className="task-card-foot">
          {view ? (
            <TaskFoot view={view} />
          ) : (
            <span className="muted">{jira.assignee ?? t("unassigned")}</span>
          )}
        </span>
      </button>
    </li>
  );
}

/**
 * Which issue a board has open in its drawer, and the way back: closing scrolls the pane back to where the
 * board was when the issue opened (a narrow pane shows the drawer in the board's place). `close` keeps its
 * identity, so the pane's Back can hold it.
 */
function useOpenIssue() {
  const [selected, setSelected] = useState<string>();
  const body = useRef<HTMLDivElement>(null);
  const scrolledTo = useRef(0);
  const close = useCallback(() => {
    setSelected(undefined);
    const scroller = body.current?.closest<HTMLElement>(".pane-scroll");
    if (scroller) restoreScroll(scroller, scrolledTo.current);
  }, []);
  const toggle = (key: string) => {
    if (key === selected) return close();
    const scroller = body.current?.closest<HTMLElement>(".pane-scroll");
    if (selected === undefined) scrolledTo.current = scroller?.scrollTop ?? 0;
    setSelected(key);
    // In a narrow pane the drawer takes the board's place: show it from its top, Back first.
    requestAnimationFrame(() => {
      const drawer = body.current?.querySelector(".jira-drawer");
      if (drawer && scroller && drawer.getBoundingClientRect().top < scroller.getBoundingClientRect().top)
        drawer.scrollIntoView({ block: "start" });
    });
  };
  return { selected, toggle, close, body };
}

/** A drawer's way back to the board: this button, Esc in the focused pane, and the pane's own Back. */
function DrawerBack({ onClose }: { onClose: () => void }) {
  const focused = useContext(PaneFocusContext);
  usePaneBack(onClose);
  useEffect(() => {
    if (!focused) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest("[role=dialog], [role=menu], .palette")) return;
      // A comment being written keeps its text: Esc there does not close the issue.
      if ((target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) && target.value)
        return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused, onClose]);
  return (
    <button
      type="button"
      className="button button-secondary jira-drawer-back"
      title={t("Back to the board")}
      onClick={onClose}
    >
      <BackIcon />
      {t("Back")}
      <kbd>Esc</kbd>
    </button>
  );
}

/** The side panel of an issue with a Jira task: everything about it, and who works on it. */
function IssueDrawer({ view, onClose }: { view: Issue; onClose: () => void }) {
  const { open } = useNav();
  const [error, setError] = useState<string>();
  const { task, jira } = view;
  return (
    <aside className="jira-drawer" aria-label={t("{key}: {title}", { key: jira.key, title: task.title })}>
      <header className="jira-drawer-head">
        <DrawerBack onClose={onClose} />
        <JiraKey jira={jira} status />
        <button
          type="button"
          className="link-button"
          onClick={(event) => open({ page: "task", taskId: task.id }, event)}
        >
          {t("Open task")}
        </button>
      </header>
      <h2 className="jira-drawer-title">{task.title}</h2>
      <div className="row-actions jira-actions">
        <JiraTaskActions taskId={task.id} jira={jira} column={task.status} onError={setError} />
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <JiraApprovals view={view} />
      <JiraAssignmentPanel view={view} />
      <JiraIssuePanel
        key={task.id}
        taskId={task.id}
        jira={jira}
        runs={view.runs}
        fallback={task.description}
      />
    </aside>
  );
}

/**
 * The side panel of a board issue without a Jira task (not assigned to the owner): the issue, its
 * transitions and comments; no assignment, since Vidar keeps no task for it.
 */
function BoardIssueDrawer({
  issue,
  onClose,
  onMoved,
}: {
  issue: JiraBoardIssue;
  onClose: () => void;
  onMoved: () => void;
}) {
  const { request } = useStore();
  const menu = useMenu();
  const entries = useTransitionEntries();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const ref = { key: issue.key };
  const status = async (event: React.MouseEvent<HTMLButtonElement>) => {
    const at = pointBelow(event.currentTarget);
    setError(undefined);
    setBusy(true);
    const ack = await request({ type: "jira_transitions", ...ref });
    setBusy(false);
    if (!ack.ok) setError(ack.error ?? t("Jira's transitions could not be read."));
    else {
      const found = entries(ref, ack.transitions ?? [], setError, onMoved);
      menu.at(at, found.length > 0 ? found : [{ label: t("Jira allows no transition now"), run: () => {} }]);
    }
  };
  return (
    <aside className="jira-drawer" aria-label={t("{key}: {title}", { key: issue.key, title: issue.summary })}>
      <header className="jira-drawer-head">
        <DrawerBack onClose={onClose} />
        <JiraKey jira={issue} status />
      </header>
      <h2 className="jira-drawer-title">{issue.summary}</h2>
      <div className="row-actions jira-actions">
        <button
          type="button"
          className="button button-secondary jira-status-button"
          aria-haspopup="menu"
          disabled={busy}
          onClick={(event) => void status(event)}
        >
          {issue.status}
          <ChevronIcon />
        </button>
        <button
          type="button"
          className="button button-secondary"
          onClick={() => void request({ type: "open_external", url: issue.url })}
        >
          {t("Open in Jira")}
        </button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <p className="field-hint">{t("Only issues assigned to you get a task here and can go to an agent.")}</p>
      <JiraIssuePanel key={issue.key} jira={issue} />
    </aside>
  );
}

/** "Sprint 2 · 1–14 Dec": each active sprint's name and dates. */
function sprintLine(sprints: readonly JiraSprint[]): string {
  const day = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short" });
  return sprints
    .map((sprint) =>
      sprint.startDate && sprint.endDate
        ? `${sprint.name} · ${day.formatRange(new Date(sprint.startDate), new Date(sprint.endDate))}`
        : sprint.name,
    )
    .join(" · ");
}

/** The board's backlog, folded until opened; read from Jira when opened, never part of the columns. */
function Backlog({
  boardId,
  mine,
  reload,
  selected,
  onOpen,
  onLoaded,
}: {
  boardId: number;
  mine: boolean;
  /** Changes when the board was read again. */
  reload: number;
  selected: string | undefined;
  onOpen: (issue: JiraBoardIssue) => void;
  onLoaded: (issues: JiraBoardIssue[]) => void;
}) {
  const { request } = useStore();
  const [open, setOpen] = useState(false);
  const [issues, setIssues] = useState<JiraBoardIssue[]>();
  const [error, setError] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reload` reads the backlog again with the board.
  useEffect(() => {
    if (!open) return;
    let current = true;
    void request({ type: "jira_backlog", boardId, mine }).then((ack) => {
      if (!current) return;
      if (ack.ok && ack.jiraBacklog) {
        setIssues(ack.jiraBacklog);
        onLoaded(ack.jiraBacklog);
        setError(undefined);
      } else setError(ack.error ?? t("The backlog could not be read."));
    });
    return () => {
      current = false;
    };
  }, [open, boardId, mine, reload, request, onLoaded]);
  return (
    <details className="panel jira-backlog" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="panel-head">
        <h2 className="panel-title">{t("Backlog")}</h2>
        {issues && <span className="num muted">{issues.length}</span>}
      </summary>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {open && !issues && !error && <p className="muted empty-line">{t("Reading Jira…")}</p>}
      {issues?.length === 0 && <p className="muted empty-line">{t("The backlog is empty.")}</p>}
      {issues && issues.length > 0 && (
        <ul className="jira-backlog-list">
          {issues.map((issue) => (
            <li key={issue.key}>
              <button
                type="button"
                className="jira-backlog-row"
                aria-pressed={selected === issue.key}
                onClick={() => onOpen(issue)}
              >
                <JiraKey jira={issue} />
                <span className="jira-backlog-title">{issue.summary}</span>
                <span className="muted jira-backlog-meta">
                  {issue.status}
                  {issue.mine ? "" : ` · ${issue.assignee ?? t("unassigned")}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** A Jira Software board: its columns in its order, the sprint's line above, the backlog below. */
function AgileBoard({
  board,
  mine,
  reload,
  onMoved,
}: {
  board: JiraBoardView & { board: JiraBoardInfo };
  mine: boolean;
  reload: number;
  /** A transition went through: the board is read again. */
  onMoved: () => Promise<void>;
}) {
  const { workspace } = useStore();
  const moveTo = useJiraMoveTo();
  const { selected, toggle, close, body } = useOpenIssue();
  const [backlog, setBacklog] = useState<JiraBoardIssue[]>([]);
  const [over, setOver] = useState<string>();
  /** Moves sent but not yet read back, so a dropped card does not jump back meanwhile. */
  const [moved, setMoved] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const tasks = workspace?.tasks ?? [];
  const columns = placeIssues(board.columns, board.issues, moved);
  const issue = [...board.issues, ...backlog].find((known) => known.key === selected);
  const view = issue && taskOf(tasks, issue);

  const drop = (key: string, column: JiraBoardColumn, at: Point) => {
    const found = board.issues.find((known) => known.key === key);
    if (!found || column.statusIds.includes(found.statusId) || moved[key] === column.name) return;
    setError(undefined);
    setMoved((current) => ({ ...current, [key]: column.name }));
    const ref = found.taskId === undefined ? { key } : { taskId: found.taskId };
    const settle = () => setMoved(({ [key]: _done, ...rest }) => rest);
    // Applied: the card waits in its new column until the board is read back. Refused, or several
    // transitions to choose from: it goes back now, and a chosen one reads the board again.
    let applied = false;
    const done = () => {
      applied = true;
      void onMoved().then(settle);
    };
    void moveTo(ref, found.status, column, at, setError, done).then(() => {
      if (!applied) settle();
    });
  };

  return (
    <>
      {board.board.type !== "kanban" && (
        <p className="jira-sprint-line muted">
          {board.sprints.length > 0
            ? sprintLine(board.sprints)
            : t("No active sprint on {board}.", { board: board.board.name })}
        </p>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div ref={body} className="jira-board-body" data-drawer={issue ? "" : undefined}>
        <div className="jira-board-main">
          <div className="board">
            {columns.map(({ column, issues }) => (
              <section
                key={column.name}
                className="board-column"
                aria-label={column.name}
                data-over={over === column.name || undefined}
                onDragOver={(event) => {
                  if (!event.dataTransfer.types.includes(ISSUE_TYPE)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setOver(column.name);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined);
                }}
                onDrop={(event) => {
                  setOver(undefined);
                  const key = event.dataTransfer.getData(ISSUE_TYPE);
                  if (!key) return;
                  event.preventDefault();
                  drop(key, column, { x: event.clientX, y: event.clientY });
                }}
              >
                <header className="board-column-head">
                  <span className="jira-column-name">{column.name}</span>
                  <span className="num muted">{issues.length}</span>
                </header>
                <ul className="board-cards">
                  {issues.map((card) => (
                    <IssueCard
                      key={card.key}
                      jira={card}
                      title={card.summary}
                      view={taskOf(tasks, card)}
                      dragId={card.key}
                      selected={card.key === selected}
                      onOpen={() => toggle(card.key)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <Backlog
            boardId={board.board.id}
            mine={mine}
            reload={reload}
            selected={selected}
            onOpen={(found) => toggle(found.key)}
            onLoaded={setBacklog}
          />
        </div>
        {issue &&
          (view ? (
            <IssueDrawer key={view.task.id} view={view} onClose={close} />
          ) : (
            <BoardIssueDrawer key={issue.key} issue={issue} onClose={close} onMoved={() => void onMoved()} />
          ))}
      </div>
    </>
  );
}

/**
 * The board by status, for a site without Jira Software or a project without a board: the owner's Jira
 * tasks in columns named after their projects' statuses, To Do → In Progress → Done.
 */
function StatusBoard({ workspace, project }: { workspace: WorkspaceState; project: string }) {
  const { jira } = workspace;
  const moveTo = useJiraMoveTo();
  const { selected, toggle, close, body } = useOpenIssue();
  const [over, setOver] = useState<string>();
  /** Moves sent but not yet in the state, so a dropped card does not jump back meanwhile. */
  const [moved, setMoved] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();

  const issues = workspace.tasks.filter((view): view is Issue => view.jira?.inScope === true);
  const projects = [...new Set([...jira.projects, ...issues.map((view) => view.jira.project)])].sort();
  const shown = issues
    .filter((view) => !project || view.jira.project === project)
    .sort(
      (a, b) =>
        PRIORITY_RANK[a.task.priority] - PRIORITY_RANK[b.task.priority] ||
        b.jira.updated.localeCompare(a.jira.updated),
    );
  const columns = boardColumns(
    jira.statuses,
    project ? [project] : projects,
    shown.map((view) => view.jira),
  );
  const statusOf = (view: Issue) => moved[view.task.id] ?? view.jira.status;
  // The panel stays on an issue that left the board meanwhile (done long ago, assigned elsewhere).
  const open = workspace.tasks.find(
    (view): view is Issue => view.task.id === selected && view.jira !== undefined,
  );

  const drop = (taskId: string, status: string, at: Point) => {
    const view = issues.find((v) => v.task.id === taskId);
    if (!view || statusOf(view) === status) return;
    setError(undefined);
    setMoved((current) => ({ ...current, [taskId]: status }));
    void moveTo({ taskId }, view.jira.status, { name: status }, at, setError).then(() =>
      setMoved(({ [taskId]: _done, ...rest }) => rest),
    );
  };

  return (
    <>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {issues.length === 0 && (
        <p className="muted empty-line">{t("No issues are assigned to you right now.")}</p>
      )}
      {(columns.length > 0 || open) && (
        <div ref={body} className="jira-board-body" data-drawer={open ? "" : undefined}>
          <div className="board">
            {columns.map((column) => {
              const cards = shown.filter((view) => statusOf(view) === column.name);
              return (
                <section
                  key={column.name}
                  className="board-column"
                  aria-label={column.name}
                  data-category={column.category}
                  data-over={over === column.name || undefined}
                  onDragOver={(event) => {
                    if (!event.dataTransfer.types.includes(ISSUE_TYPE)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setOver(column.name);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined);
                  }}
                  onDrop={(event) => {
                    setOver(undefined);
                    const taskId = event.dataTransfer.getData(ISSUE_TYPE);
                    if (!taskId) return;
                    event.preventDefault();
                    drop(taskId, column.name, { x: event.clientX, y: event.clientY });
                  }}
                >
                  <header className="board-column-head">
                    <span className="jira-column-name">{column.name}</span>
                    <span className="num muted">{cards.length}</span>
                  </header>
                  <ul className="board-cards">
                    {cards.map((view) => (
                      <IssueCard
                        key={view.task.id}
                        jira={view.jira}
                        title={view.task.title}
                        view={view}
                        dragId={view.task.id}
                        selected={view.task.id === selected}
                        onOpen={() => toggle(view.task.id)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          {open && <IssueDrawer key={open.task.id} view={open} onClose={close} />}
        </div>
      )}
    </>
  );
}

/** The board as last seen in this window, so the page comes back to it (from an issue's task, say). */
let kept: { project: string; mine: boolean; board?: JiraBoardView } = { project: "", mine: true };

function JiraBoard({ workspace }: { workspace: WorkspaceState }) {
  const { request } = useStore();
  const { jira } = workspace;
  const connected = jira.state !== "off";
  const [settingsOpen, setSettingsOpen] = useState(!connected);
  useEffect(() => {
    if (jira.state === "off") setSettingsOpen(true);
  }, [jira.state]);
  /** The project asked for; empty: the service's first (the board by status: every project). */
  const [project, setProject] = useState(kept.project);
  const [mine, setMine] = useState(kept.mine);
  const [board, setBoard] = useState(kept.board);
  useEffect(() => {
    kept = { project, mine, ...(board ? { board } : {}) };
  }, [project, mine, board]);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<string>();
  const asked = useRef(0);

  const load = useCallback(async () => {
    const id = ++asked.current;
    const ack = await request({ type: "jira_board", mine, ...(project ? { project } : {}) });
    if (id !== asked.current) return;
    if (ack.ok && ack.jiraBoard) {
      setBoard(ack.jiraBoard);
      setReload((n) => n + 1);
      setError(undefined);
    } else setError(ack.error ?? t("Jira's board could not be read."));
  }, [request, mine, project]);
  // Read again after every sync and whenever one of the owner's issues changes status.
  const changed = workspace.tasks
    .flatMap((view) => (view.jira ? [`${view.jira.key}:${view.jira.status}`] : []))
    .join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `lastSyncAt` and `changed` read the board again.
  useEffect(() => {
    if (connected) void load();
  }, [connected, load, jira.lastSyncAt, changed]);

  const projects =
    board?.projects ?? [...new Set([...jira.projects, ...Object.keys(jira.projectFolders)])].sort();
  const agile = board?.agile === true && board.board !== undefined;
  const chooseBoard = async (boardId: number) => {
    if (!board?.project) return;
    const ack = await request({ type: "jira_board_set", project: board.project, boardId });
    if (ack.ok) await load();
    else setError(ack.error ?? t("The board could not be chosen."));
  };

  return (
    <div className="board-page jira-board-page">
      <div className="title-row">
        <h1>Jira</h1>
        <div className="title-actions">
          {connected && projects.length > 1 && (
            <select
              aria-label={t("Project")}
              value={project || (agile ? (board?.project ?? "") : "")}
              onChange={(event) => setProject(event.target.value)}
            >
              {!agile && <option value="">{t("All projects")}</option>}
              {projects.map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </select>
          )}
          {agile && board && board.boards.length > 1 && (
            <select
              aria-label={t("Jira board")}
              value={board.board?.id}
              onChange={(event) => void chooseBoard(Number(event.target.value))}
            >
              {board.boards.map((known) => (
                <option key={known.id} value={known.id}>
                  {known.name}
                </option>
              ))}
            </select>
          )}
          {agile && (
            <button
              type="button"
              className="chip jira-mine"
              aria-pressed={mine}
              onClick={() => setMine((now) => !now)}
            >
              {t("Only mine")}
            </button>
          )}
          {connected && (
            <IconButton
              label={
                jira.state === "syncing"
                  ? t("Syncing Jira…")
                  : jira.state === "error"
                    ? t("Sync Jira (the last sync failed: {error})", {
                        error: jira.error ?? t("unknown error"),
                      })
                    : t("Sync Jira")
              }
              className="jira-sync"
              disabled={jira.state === "syncing"}
              onClick={() =>
                void request({ type: "jira_sync" }).then((ack) => {
                  if (!ack.ok) setError(ack.error ?? t("Jira could not sync."));
                })
              }
            >
              <SyncIcon />
            </IconButton>
          )}
          <button
            type="button"
            className="button button-secondary jira-settings-toggle"
            aria-expanded={settingsOpen}
            data-problem={jira.state === "error" || undefined}
            onClick={() => setSettingsOpen((now) => !now)}
          >
            <SettingsIcon />
            {t("Connection")}
          </button>
        </div>
      </div>
      {settingsOpen && (
        <div className="jira-settings">
          <ConnectionSection jira={jira} />
          {connected && <SyncSection jira={jira} />}
          {connected && <FoldersSection jira={jira} />}
        </div>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {connected && board === undefined && !error && <p className="muted empty-line">{t("Reading Jira…")}</p>}
      {connected && board && agile && (
        <AgileBoard
          key={board.board?.id}
          board={board as JiraBoardView & { board: JiraBoardInfo }}
          mine={mine}
          reload={reload}
          onMoved={load}
        />
      )}
      {connected && board && !agile && (
        <>
          <p className="jira-sprint-line muted">
            {board.agile
              ? t("No Jira board found: issues are shown by status.")
              : t("This Jira site has no Jira Software: issues are shown by status.")}
          </p>
          <StatusBoard workspace={workspace} project={project} />
        </>
      )}
    </div>
  );
}

export function JiraPage() {
  const { workspace } = useStore();
  if (!workspace) return null;
  if (workspace.team.me.role !== "owner")
    return <p className="muted empty-line">{t("Jira is the owner's account: only they see its board.")}</p>;
  return <JiraBoard workspace={workspace} />;
}
