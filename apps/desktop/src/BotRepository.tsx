/**
 * The engineer bot's repository (ADR 0022 §8), on that bot's own page (Bots › the engineer › Repository):
 * its working copy on a `bot/<handle>` branch, the watcher that reads CI and pull requests with the user's
 * `gh`, and what the watcher saw last. It used to be the Field's Engineering tab; it is the engineer's job, so
 * it lives with the engineer.
 */
import type { BotView, EngineeringSettings } from "@vidar/protocol";
import { useState } from "react";
import { t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

export function BotRepository({ bot }: { bot: BotView }) {
  const { request, workspace } = useStore();
  const now = useNow(30_000);
  const view = workspace?.engineering;
  const [source, setSource] = useState("");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const save = useAction(
    (change: Partial<EngineeringSettings>) => request({ type: "engineering_settings_set", settings: change }),
    () => setDraft({}),
  );
  const link = useAction(
    () => request({ type: "engineering_link", botId: bot.id, source: source.trim() }),
    () => setSource(""),
  );
  const poll = useAction(() => request({ type: "engineering_poll" }));
  if (!view) return <p className="muted agent-quiet">{t("Connect to the Vidar service.")}</p>;
  const { settings } = view;
  const text = (key: "repository" | "branch", label: string, placeholder: string) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        value={draft[key] ?? settings[key]}
        placeholder={placeholder}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
        onBlur={() => {
          const value = draft[key]?.trim();
          if (value !== undefined && value !== settings[key]) void save.trigger({ [key]: value });
        }}
      />
    </label>
  );
  return (
    <>
      <section className="bots-form">
        <p className="field-hint bots-form-wide">
          {t(
            "The engineer bot gets a working copy of its own on a bot/<handle> branch: a worktree of a local git repository, or a clone of a GitHub repository, in its folder. Your own checkout is never touched.",
          )}
        </p>
        <label className="field bots-form-wide">
          <span className="field-label">{t("Repository: a local git folder or GitHub owner/name")}</span>
          <input
            value={source}
            placeholder={t("e.g. C:\\code\\firmware or acme/firmware")}
            onChange={(e) => setSource(e.target.value)}
          />
        </label>
        <div className="row-actions bots-form-wide">
          <button
            type="button"
            className="button button-primary"
            disabled={link.busy || !source.trim()}
            onClick={() => void link.trigger()}
          >
            {link.busy ? t("Setting up…") : t("Give it a working copy")}
          </button>
          {link.error && <span className="inline-error">{link.error}</span>}
        </div>
        {settings.workingCopy && (
          <p className="field-hint bots-form-wide">
            {t("Working copy: {path}", { path: settings.workingCopy })}
          </p>
        )}
      </section>
      <section className="bots-form">
        {!settings.enabled && (
          <p className="field-hint bots-form-wide health-off">
            {t(
              "The repository watcher is off. Once on, it uses your gh login to read CI and pull requests; a failing workflow opens an incident for the engineer.",
            )}
          </p>
        )}
        <label className="check bots-form-wide">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={save.busy}
            onChange={(event) => void save.trigger({ enabled: event.target.checked })}
          />
          {t("Watch the repository on GitHub")}
        </label>
        {text("repository", t("GitHub repository (owner/name)"), t("found from the working copy"))}
        {text("branch", t("Branch whose CI is watched (empty: the default)"), "main")}
        <label className="field">
          <span className="field-label">{t("Look every (minutes)")}</span>
          <input
            type="number"
            min={1}
            max={120}
            value={draft.pollMinutes ?? String(settings.pollMinutes)}
            onChange={(event) => setDraft({ ...draft, pollMinutes: event.target.value })}
            onBlur={() => {
              const value = Number.parseInt(draft.pollMinutes ?? "", 10);
              if (Number.isFinite(value) && value !== settings.pollMinutes)
                void save.trigger({ pollMinutes: value });
            }}
          />
        </label>
        <label className="check bots-form-wide">
          <input
            type="checkbox"
            checked={settings.issues}
            disabled={save.busy}
            onChange={(event) => void save.trigger({ issues: event.target.checked })}
          />
          {t(
            "Open a GitHub issue for an incident that lasts {hours} h or comes back 3 times, and close it when the incident is resolved (title, device and evidence only; keep the repository private)",
            { hours: settings.issueAfterHours },
          )}
        </label>
        <label className="check bots-form-wide">
          <input
            type="checkbox"
            checked={settings.jiraToEngineer}
            disabled={save.busy}
            onChange={(event) => void save.trigger({ jiraToEngineer: event.target.checked })}
          />
          {t("Hand Jira cards that come onto the board to the engineer bot")}
        </label>
        <div className="row-actions bots-form-wide">
          <button
            type="button"
            className="button button-secondary"
            disabled={poll.busy || !settings.enabled || !settings.repository}
            onClick={() => void poll.trigger()}
          >
            {poll.busy ? t("Looking…") : t("Look now")}
          </button>
          {view.lastPollAt && (
            <span className="muted">{t("Last look {ago}", { ago: timeAgo(view.lastPollAt, now) })}</span>
          )}
          {(save.error ?? poll.error ?? view.error) && (
            <span className="inline-error">{save.error ?? poll.error ?? view.error}</span>
          )}
        </div>
      </section>
      {(view.ci.length > 0 || view.pullRequests.length > 0) && (
        <section>
          <span className="agent-section-label">
            {view.branch ? t("CI on {branch}", { branch: view.branch }) : t("CI")}
          </span>
          <ol className="incident-log">
            {view.ci.map((run) => (
              <li key={run.workflow}>
                <span className="incident-log-who" data-ok={run.conclusion === "success" || undefined}>
                  {run.conclusion ?? run.status}
                </span>
                <a className="incident-log-text" href={run.url} target="_blank" rel="noreferrer">
                  {run.workflow}
                </a>
                <span className="muted">{timeAgo(run.at, now)}</span>
              </li>
            ))}
          </ol>
          {view.pullRequests.length > 0 && (
            <>
              <span className="agent-section-label">{t("Bot pull requests")}</span>
              <ol className="incident-log">
                {view.pullRequests.map((pr) => (
                  <li key={pr.number}>
                    <span className="incident-log-who">{pr.state.toLowerCase()}</span>
                    <a className="incident-log-text" href={pr.url} target="_blank" rel="noreferrer">
                      #{pr.number} {pr.title}
                    </a>
                    <span className="muted">{pr.branch}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </section>
      )}
    </>
  );
}
