/**
 * Settings › Jira (ADR 0019): connect one Jira Cloud site with an e-mail and an API token, see how syncing
 * goes, and give each Jira project the folder its tasks work in. The token goes to the service once and is
 * never shown again; the service keeps it in the OS credential store.
 */
import { JIRA_DEFAULT_INTERVAL_MINUTES, type JiraView } from "@cockpit/protocol";
import { useEffect, useState } from "react";
import { FolderInput } from "./FolderInput.tsx";
import { locale, msg, t } from "./i18n.tsx";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";
import { folderLabel, timeAgo, useAction, useNow } from "./ui.tsx";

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

export function JiraPage() {
  const { workspace } = useStore();
  if (!workspace) return null;
  const { jira } = workspace;
  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>Jira</h1>
          <p className="title-line">
            {t(
              "Issues assigned to you become tasks on the board. Jira owns their title, description and status; the folder, engine and model stay yours.",
            )}
          </p>
        </div>
      </div>
      <ConnectionSection jira={jira} />
      {jira.state !== "off" && <SyncSection jira={jira} />}
      {jira.state !== "off" && <FoldersSection jira={jira} />}
    </div>
  );
}
