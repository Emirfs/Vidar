/**
 * The GitHub page: the owner's pull requests on their way to the installed app (`PrTimeline.tsx`), and
 * Vidar's own GitHub App (ADR 0034), so bots review, triage and contribute as `<slug>[bot]` rather than in
 * the owner's name. The app is made in one click through GitHub's manifest flow (or an app made by hand is
 * pasted in); its private key goes to the service once and stays in the OS credential store. Installing it
 * on repositories happens on GitHub. Which bot works on which repository is set on its page.
 */
import type { GithubView } from "@vidar/protocol";
import { useEffect, useState } from "react";
import { LoginFlow } from "./AccountDialog.tsx";
import { msg, t } from "./i18n.tsx";
import { PrTimeline } from "./PrTimeline.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span className="inline-error" role="alert">
      {error}
    </span>
  ) : null;
}

/** GitHub's manifest flow in progress, in a dialog like a model account's sign-in. */
function CreateDialog({ loginId, onClose }: { loginId: string; onClose: () => void }) {
  return (
    <div className="palette-layer">
      <button type="button" className="palette-backdrop" aria-label={t("Close")} tabIndex={-1} />
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="github-create-title">
        <h2 id="github-create-title" className="dialog-title">
          {t("Make Vidar's GitHub App")}
        </h2>
        <LoginFlow loginId={loginId} onClose={onClose} />
      </div>
    </div>
  );
}

function SetUpSection() {
  const { request } = useStore();
  const [loginId, setLoginId] = useState<string>();
  const [name, setName] = useState("Vidar");
  const [organization, setOrganization] = useState("");
  const [pasting, setPasting] = useState(false);
  const [appId, setAppId] = useState("");
  const [key, setKey] = useState("");
  const create = useAction(
    () =>
      request({
        type: "github_app_create",
        name: name.trim(),
        ...(organization.trim() ? { organization: organization.trim() } : {}),
      }),
    (ack) => {
      if (ack.createdId) setLoginId(ack.createdId);
    },
  );
  const paste = useAction(
    () => request({ type: "github_app_set", appId: Number(appId), privateKey: key }),
    () => {
      setKey("");
      setPasting(false);
    },
  );
  const id = Number(appId);
  return (
    <section className="panel" aria-labelledby="github-setup-title">
      <div className="panel-head">
        <h2 className="panel-title" id="github-setup-title">
          {t("Vidar's GitHub App")}
        </h2>
        <span className="account-status" data-tone="negative">
          {t("Not set")}
        </span>
      </div>
      <p className="field-hint">
        {t(
          "Your browser opens GitHub with the app filled in: it may read and write code, issues and pull requests, and read checks. Pick a name GitHub accepts (app names are unique on GitHub), create it, then install it on the repositories Vidar may work on.",
        )}
      </p>
      <form
        className="cloud-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && !create.busy) void create.trigger();
        }}
      >
        <label className="field">
          <span className="field-label">{t("App name")}</span>
          <input value={name} maxLength={34} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">{t("Organisation (optional)")}</span>
          <input
            value={organization}
            spellCheck={false}
            placeholder={t("Empty: your own account")}
            onChange={(e) => setOrganization(e.target.value)}
          />
        </label>
        <div className="row-actions">
          <button type="submit" className="button button-primary" disabled={!name.trim() || create.busy}>
            {t("Make it on GitHub")}
          </button>
          <button type="button" className="button button-secondary" onClick={() => setPasting(!pasting)}>
            {t("Use an app I made")}
          </button>
        </div>
        <ErrorLine error={create.error} />
      </form>
      {pasting && (
        <form
          className="cloud-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (id > 0 && key.trim() && !paste.busy) void paste.trigger();
          }}
        >
          <label className="field">
            <span className="field-label">{t("App ID")}</span>
            <input
              value={appId}
              inputMode="numeric"
              onChange={(e) => setAppId(e.target.value.replace(/\D/g, ""))}
            />
          </label>
          <label className="field">
            <span className="field-label">{t("Private key")}</span>
            <textarea
              rows={6}
              value={key}
              spellCheck={false}
              autoComplete="off"
              placeholder="-----BEGIN RSA PRIVATE KEY-----"
              onChange={(e) => setKey(e.target.value)}
            />
            <span className="field-hint">
              {t("Kept in this computer's credential store and never shown again.")}
            </span>
          </label>
          <div className="row-actions">
            <button
              type="submit"
              className="button button-primary"
              disabled={!(id > 0) || !key.trim() || paste.busy}
            >
              {t("Save")}
            </button>
          </div>
          <ErrorLine error={paste.error} />
        </form>
      )}
      {loginId && <CreateDialog loginId={loginId} onClose={() => setLoginId(undefined)} />}
    </section>
  );
}

function AppSection({ github }: { github: GithubView }) {
  const { request } = useStore();
  const [confirming, setConfirming] = useState(false);
  const refresh = useAction(() => request({ type: "github_refresh" }));
  const remove = useAction(() => request({ type: "github_app_remove" }));
  const app = github.app;
  if (!app) return null;
  return (
    <section className="panel" aria-labelledby="github-app-title">
      <div className="panel-head">
        <h2 className="panel-title" id="github-app-title">
          {app.name}
        </h2>
        <span className="account-status">{t("Set")}</span>
      </div>
      <p className="field-hint">
        {t("Bots act on GitHub as {login}; people mention them as {mention}.", {
          login: app.botLogin,
          mention: `@${app.slug}`,
        })}
        {app.owner ? ` ${t("It belongs to {owner}.", { owner: app.owner })}` : ""}
      </p>
      <div className="row-actions">
        <a
          className="button button-primary"
          href={`${app.htmlUrl}/installations/new`}
          target="_blank"
          rel="noreferrer"
        >
          {t("Install on repositories")}
        </a>
        <a className="button button-secondary" href={app.htmlUrl} target="_blank" rel="noreferrer">
          {t("Open on GitHub")}
        </a>
        <button
          type="button"
          className="button button-secondary"
          disabled={refresh.busy}
          onClick={() => void refresh.trigger()}
        >
          {t("Refresh")}
        </button>
        {confirming ? (
          <>
            <button
              type="button"
              className="button button-danger"
              disabled={remove.busy}
              onClick={() => void remove.trigger()}
            >
              {t("Forget the app")}
            </button>
            <button type="button" className="button button-secondary" onClick={() => setConfirming(false)}>
              {t("Cancel")}
            </button>
          </>
        ) : (
          <button type="button" className="button button-secondary" onClick={() => setConfirming(true)}>
            {t("Remove")}
          </button>
        )}
      </div>
      {confirming && (
        <p className="field-hint">
          {t(
            "Vidar forgets the app and deletes its key here. The app stays on GitHub until you delete it there.",
          )}
        </p>
      )}
      <ErrorLine error={refresh.error ?? remove.error ?? github.error} />
      <h3 className="panel-subtitle">{t("Installed on")}</h3>
      {github.installations.length === 0 ? (
        <p className="muted empty-line">
          {t("Not installed anywhere yet. Install it on GitHub, then refresh.")}
        </p>
      ) : (
        <ul className="account-list">
          {github.installations.map((installation) => (
            <li key={installation.id} className="account-row github-installation">
              <div className="account-text">
                <span className="account-label">{installation.account}</span>
                <span className="muted">
                  {installation.selection === "all"
                    ? t("every repository ({count})", { count: installation.repositories.length })
                    : installation.repositories.join(", ") || t("no repository")}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {github.lastPollAt && (
        <p className="field-hint">
          {t("Last looked at the bots' repositories {at}.", {
            at: new Date(github.lastPollAt).toLocaleString(),
          })}
        </p>
      )}
    </section>
  );
}

function WakeSettings({ github }: { github: GithubView }) {
  const { request } = useStore();
  const [minutes, setMinutes] = useState(String(github.settings.pollMinutes));
  const [users, setUsers] = useState(github.settings.allowedUsers.join(", "));
  useEffect(() => {
    setMinutes(String(github.settings.pollMinutes));
    setUsers(github.settings.allowedUsers.join(", "));
  }, [github.settings]);
  const logins = users
    .split(/[\s,]+/)
    .map((u) => u.replace(/^@/, "").trim())
    .filter(Boolean);
  const pollMinutes = Number.parseInt(minutes, 10);
  const valid = pollMinutes >= 1 && pollMinutes <= 60;
  const save = useAction(() => request({ type: "github_settings_set", pollMinutes, allowedUsers: logins }));
  return (
    <section className="panel" aria-labelledby="github-wakes-title">
      <div className="panel-head">
        <h2 className="panel-title" id="github-wakes-title">
          {t("What wakes bots")}
        </h2>
      </div>
      <p className="field-hint">
        {t(
          "Vidar looks at each bot's repositories every few minutes, with no open port. New pull requests and issues wake the bots that watch for them; a mention wakes them only from the repository's owner, members and collaborators, and the logins below.",
        )}
      </p>
      <form
        className="cloud-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !save.busy) void save.trigger();
        }}
      >
        <label className="field">
          <span className="field-label">{t("Look every (minutes)")}</span>
          <input value={minutes} inputMode="numeric" onChange={(e) => setMinutes(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">{t("Others whose mentions count")}</span>
          <input
            value={users}
            spellCheck={false}
            placeholder="octocat, hubot"
            onChange={(e) => setUsers(e.target.value)}
          />
        </label>
        <div className="row-actions">
          <button type="submit" className="button button-primary" disabled={!valid || save.busy}>
            {t("Save")}
          </button>
        </div>
        <ErrorLine error={save.error} />
      </form>
    </section>
  );
}

const TABS = [
  ["prs", msg("My pull requests")],
  ["app", msg("Vidar's app")],
] as const;
type Tab = (typeof TABS)[number][0];
const TAB_KEY = "vidar.github.tab";

export function GithubPage() {
  const { workspace } = useStore();
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem(TAB_KEY) === "app" ? "app" : "prs"));
  if (!workspace) return null;
  const { github } = workspace;
  const choose = (next: Tab) => {
    setTab(next);
    localStorage.setItem(TAB_KEY, next);
  };
  return (
    <div className="canvas-inner github-page">
      <div className="title-row">
        <h1>{t("GitHub")}</h1>
        <div className="segmented" role="tablist">
          {TABS.map(([id, label]) => (
            <label key={id} className="segment">
              <input type="radio" name="github-tab" checked={tab === id} onChange={() => choose(id)} />
              {t(label)}
            </label>
          ))}
        </div>
      </div>
      {tab === "prs" ? (
        <PrTimeline />
      ) : github.app ? (
        <>
          <AppSection github={github} />
          <WakeSettings github={github} />
        </>
      ) : (
        <SetUpSection />
      )}
    </div>
  );
}
