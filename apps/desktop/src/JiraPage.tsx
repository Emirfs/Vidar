/**
 * The Jira board (ADR 0019): the owner's issues in columns named after their projects' own Jira statuses,
 * To Do → In Progress → Done. Dragging a card to another column moves the issue through the transition that
 * leads there; a card opens the issue in a side panel with its description, comments, the approvals waiting
 * on it, and its assignment (folder, repository, agent). The connection settings sit behind Connection:
 * one Jira Cloud site with an e-mail and an API token (sent to the service once, kept in the OS credential
 * store), how syncing goes, and each project's default folder. Every Jira task stays on the shared Board too.
 */
import {
  JIRA_DEFAULT_INTERVAL_MINUTES,
  type JiraView,
  type TaskJira,
  type TaskView,
  type WorkspaceState,
} from "@vidar/protocol";
import { useEffect, useState } from "react";
import { PRIORITY_RANK } from "./BoardPage.tsx";
import { FolderInput } from "./FolderInput.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import { CloseIcon, SettingsIcon, SyncIcon } from "./icons.tsx";
import {
  HandoffBadge,
  JiraApprovals,
  JiraAssignmentPanel,
  JiraIssuePanel,
  JiraTaskActions,
} from "./JiraTask.tsx";
import { JiraKey, type Point, useJiraMoveTo } from "./jira.tsx";
import { boardColumns, issueApprovals } from "./jiraBoard.ts";
import { IconButton } from "./keys.tsx";
import { useNav } from "./nav.tsx";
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
      <ErrorLine error={sync.error ?? save.error} />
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
        <span className="mono jira-folder-project">{project}</span>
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

/** What a dragged card carries: its task id. */
const ISSUE_TYPE = "application/x-vidar-jira-issue";

type Issue = TaskView & { jira: TaskJira };

function IssueCard({ view, selected, onOpen }: { view: Issue; selected: boolean; onOpen: () => void }) {
  const { workspace } = useStore();
  const { task, jira } = view;
  const agent = view.jiraAssignment?.agent;
  const repo = view.jiraAssignment?.repo;
  const latest = view.runs[0];
  const waiting = issueApprovals(view, workspace?.runs ?? []).length;
  return (
    <li>
      <button
        type="button"
        className="task-card jira-card"
        aria-pressed={selected}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData(ISSUE_TYPE, task.id);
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
        <span className="task-card-title">{task.title}</span>
        {(task.cwd || repo) && (
          <span className="jira-card-where">
            {task.cwd && (
              <span className="task-label" title={task.cwd}>
                {folderLabel(task.cwd, workspace?.homeDir)}
              </span>
            )}
            {repo && <span className="task-label mono">{repo}</span>}
          </span>
        )}
        <span className="task-card-foot">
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
        </span>
      </button>
    </li>
  );
}

/** The side panel of one issue: everything about it, and who works on it. */
function IssueDrawer({ view, onClose }: { view: Issue; onClose: () => void }) {
  const { open } = useNav();
  const [error, setError] = useState<string>();
  const { task, jira } = view;
  return (
    <aside
      className="jira-drawer"
      aria-label={t("{key}: {title}", { key: jira.key, title: task.title })}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <header className="jira-drawer-head">
        <JiraKey jira={jira} status />
        <button
          type="button"
          className="link-button"
          onClick={(event) => open({ page: "task", taskId: task.id }, event)}
        >
          {t("Open task")}
        </button>
        <IconButton label={t("Close")} className="jira-drawer-close" onClick={onClose}>
          <CloseIcon />
        </IconButton>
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

function JiraBoard({ workspace }: { workspace: WorkspaceState }) {
  const { request } = useStore();
  const { jira } = workspace;
  const moveTo = useJiraMoveTo();
  const [settingsOpen, setSettingsOpen] = useState(jira.state === "off");
  useEffect(() => {
    if (jira.state === "off") setSettingsOpen(true);
  }, [jira.state]);
  const [project, setProject] = useState("");
  const [selected, setSelected] = useState<string>();
  /** The column a card is dragged over. */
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
    void moveTo(taskId, view.jira.status, status, at, setError).then(() =>
      setMoved(({ [taskId]: _done, ...rest }) => rest),
    );
  };

  return (
    <div className="board-page jira-board-page" data-drawer={open ? "" : undefined}>
      <div className="title-row">
        <div>
          <h1>Jira</h1>
          <p className="title-line">
            {jira.state === "off"
              ? t("Connect Jira to see the issues assigned to you here, in Jira's own columns.")
              : plural(
                  issues.length,
                  "{count} issue assigned to you, in your projects' Jira statuses",
                  "{count} issues assigned to you, in your projects' Jira statuses",
                )}
          </p>
        </div>
        <div className="title-actions">
          {projects.length > 1 && (
            <select
              aria-label={t("Project")}
              value={project}
              onChange={(event) => setProject(event.target.value)}
            >
              <option value="">{t("All projects")}</option>
              {projects.map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </select>
          )}
          {jira.state !== "off" && (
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
          {jira.state !== "off" && <SyncSection jira={jira} />}
          {jira.state !== "off" && <FoldersSection jira={jira} />}
        </div>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {jira.state !== "off" && issues.length === 0 && (
        <p className="muted empty-line">{t("No issues are assigned to you right now.")}</p>
      )}
      {(columns.length > 0 || open) && (
        <div className="jira-board-body">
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
                        view={view}
                        selected={view.task.id === selected}
                        onOpen={() => setSelected(view.task.id === selected ? undefined : view.task.id)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          {open && <IssueDrawer key={open.task.id} view={open} onClose={() => setSelected(undefined)} />}
        </div>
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
