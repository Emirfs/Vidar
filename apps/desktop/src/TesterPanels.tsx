/**
 * The tester bot's own tabs (ADR 0042), on its page under Bots, and a finding's panel on its card:
 * - Soul: its soul.md, drafted from the owner's history, edited and approved by the owner. It turns on only
 *   with an approved one.
 * - Test Vidar: the repository it runs from, its hours, check and daily cap; its test Vidar (start, stop,
 *   fresh sample data, newest main) and the look-only address of this Vidar.
 * - Findings: what it saw, newest first, each with its card.
 * - `FindingPanel`: on a finding's card, its pictures before and after, and Approve the fix / Not a problem.
 */
import type { BotView, FindingKind, FindingState, FindingView, TesterSettings } from "@vidar/protocol";
import { useState } from "react";
import { serviceHttp } from "./Artifacts.tsx";
import { locale, msg, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction } from "./ui.tsx";

export const FINDING_STATE_LABEL: Record<FindingState, string> = {
  open: msg("Waiting for you"),
  approved: msg("Approved"),
  fixing: msg("Being fixed"),
  fixed: msg("Fixed, to check"),
  verified: msg("Fixed"),
  rejected: msg("Not a problem"),
};

const FINDING_KIND_LABEL: Record<FindingKind, string> = {
  layout: msg("Layout"),
  error: msg("Error"),
  text: msg("Text"),
  speed: msg("Speed"),
  flow: msg("Flow"),
  other: msg("Other"),
};

export function TesterSoul({ bot }: { bot: BotView }) {
  const { request } = useStore();
  const approved = bot.soul?.text;
  const draft = bot.soul?.draft;
  const [text, setText] = useState<string>();
  const shown = text ?? draft ?? approved ?? "";
  const make = useAction(
    () => request({ type: "soul_draft", botId: bot.id }),
    () => setText(undefined),
  );
  const save = useAction(
    (approve: boolean) => request({ type: "soul_save", botId: bot.id, text: shown.trim(), approve }),
    () => setText(undefined),
  );
  const error = make.error ?? save.error;
  return (
    <section className="bots-form tester-soul">
      <p className="field-hint bots-form-wide">
        {t(
          "soul.md is who the tester stands in for: how you use Vidar, what you expect, what bothers you. Draft it from your history (your chats, imported sessions, memory and what you taught the bots), read it, change what is wrong and approve it. The tester turns on only with an approved one; it stays on this computer.",
        )}
      </p>
      <p className="bots-form-wide tester-soul-state">
        {draft !== undefined
          ? t("A draft waits for your approval.")
          : approved
            ? t("Approved: the tester works from this.")
            : t("No soul.md yet.")}
      </p>
      <label className="field bots-form-wide">
        <span className="field-label">soul.md</span>
        <textarea
          rows={18}
          className="mono"
          value={shown}
          placeholder={t("Draft it from your history, or write it yourself.")}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <div className="row-actions bots-form-wide">
        <button
          type="button"
          className="button button-secondary"
          disabled={make.busy}
          onClick={() => void make.trigger()}
        >
          {make.busy ? t("Reading your history…") : t("Draft from my history")}
        </button>
        <button
          type="button"
          className="button button-secondary"
          disabled={save.busy || !shown.trim()}
          onClick={() => void save.trigger(false)}
        >
          {t("Save as draft")}
        </button>
        <button
          type="button"
          className="button button-primary"
          disabled={save.busy || !shown.trim() || (text === undefined && draft === undefined)}
          onClick={() => void save.trigger(true)}
        >
          {t("Approve")}
        </button>
      </div>
      {error && (
        <p className="inline-error bots-form-wide" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

const ENV_STATE_LABEL = {
  off: msg("Off"),
  starting: msg("Starting…"),
  on: msg("Running"),
  failed: msg("Failed"),
} as const;

export function TesterSetup({ bot }: { bot: BotView }) {
  const { request, workspace } = useStore();
  const view = workspace?.tester;
  const round = useAction(() => request({ type: "tester_round" }));
  const [draft, setDraft] = useState<Partial<TesterSettings>>({});
  const save = useAction(
    (settings: TesterSettings) => request({ type: "tester_settings_set", ...settings }),
    () => setDraft({}),
  );
  const env = useAction((op: "start" | "stop" | "reset" | "update") => request({ type: "tester_env", op }));
  if (!view) return <p className="muted agent-quiet">{t("Connect to the Vidar service.")}</p>;
  const settings = { ...view.settings, ...draft };
  const changed = Object.keys(draft).length > 0;
  const number = (
    key: "fromHour" | "toHour" | "everyMinutes" | "dailyRounds",
    label: string,
    min: number,
    max: number,
  ) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        value={settings[key]}
        onChange={(event) => setDraft({ ...draft, [key]: Number(event.target.value) })}
      />
    </label>
  );
  const running = view.env.state === "on" || view.env.state === "starting";
  return (
    <>
      <section className="bots-form">
        {bot.enabled && view.waiting && (
          <p className="field-hint bots-form-wide tester-waiting">
            {view.waiting === "hours"
              ? t("Its check waits: it is outside its hours ({from}:00–{to}:00).", {
                  from: view.settings.fromHour,
                  to: view.settings.toHour,
                })
              : t("Its check waits: today's rounds are used up.")}
          </p>
        )}
        <div className="row-actions bots-form-wide">
          <button
            type="button"
            className="button button-primary"
            disabled={round.busy || !bot.enabled}
            title={bot.enabled ? undefined : t("Turn the tester on first")}
            onClick={() => void round.trigger()}
          >
            {t("Run a round now")}
          </button>
          {round.error && <span className="inline-error">{round.error}</span>}
        </div>
        <p className="field-hint bots-form-wide">
          {t(
            "The tester runs a test Vidar of its own from a working copy of Vidar's repository at origin/main, with sample data and a fake model, and changes things there. Your own Vidar it only looks at, through a page that cannot change anything.",
          )}
        </p>
        <label className="field bots-form-wide">
          <span className="field-label">{t("Vidar's repository folder")}</span>
          <input
            value={settings.repo}
            placeholder={t("e.g. C:\\code\\vidar")}
            onChange={(event) => setDraft({ ...draft, repo: event.target.value })}
          />
        </label>
        {number("fromHour", t("Checks from (hour)"), 0, 23)}
        {number("toHour", t("Until (hour)"), 1, 24)}
        {number("everyMinutes", t("Every (minutes)"), 15, 1440)}
        {number("dailyRounds", t("At most rounds a day"), 1, 50)}
        <p className="field-hint bots-form-wide">
          {t("{done} of {cap} rounds today. A merge to main or a message from you wakes it anyway.", {
            done: view.roundsToday,
            cap: view.settings.dailyRounds,
          })}
        </p>
        <div className="row-actions bots-form-wide">
          <button
            type="button"
            className="button button-primary"
            disabled={!changed || save.busy}
            onClick={() => void save.trigger(settings)}
          >
            {t("Save")}
          </button>
          {save.error && <span className="inline-error">{save.error}</span>}
        </div>
      </section>
      <section className="bots-form">
        <h3 className="agent-section-label bots-form-wide">{t("Test Vidar")}</h3>
        <p className="bots-form-wide tester-env-state" data-state={view.env.state}>
          <strong>{t(ENV_STATE_LABEL[view.env.state])}</strong>
          {view.env.head ? ` · main ${view.env.head}` : ""}
          {view.env.startedAt ? ` · ${t("started {time}", { time: timeAgo(view.env.startedAt) })}` : ""}
        </p>
        {view.env.error && <p className="inline-error bots-form-wide">{view.env.error}</p>}
        {view.env.webUrl && (
          <p className="field-hint bots-form-wide">
            {t("Its web app:")}{" "}
            <a href={view.env.webUrl} target="_blank" rel="noreferrer" className="mono">
              {view.env.webUrl}
            </a>
          </p>
        )}
        <div className="row-actions bots-form-wide">
          {running ? (
            <button
              type="button"
              className="button button-secondary"
              disabled={env.busy}
              onClick={() => void env.trigger("stop")}
            >
              {t("Stop")}
            </button>
          ) : (
            <button
              type="button"
              className="button button-primary"
              disabled={env.busy || !view.settings.repo}
              title={view.settings.repo ? undefined : t("Set the repository folder first")}
              onClick={() => void env.trigger("start")}
            >
              {t("Start")}
            </button>
          )}
          <button
            type="button"
            className="button button-secondary"
            disabled={env.busy || !view.settings.repo}
            onClick={() => void env.trigger("reset")}
          >
            {t("Fresh sample data")}
          </button>
          <button
            type="button"
            className="button button-secondary"
            disabled={env.busy || !view.settings.repo}
            onClick={() => void env.trigger("update")}
          >
            {t("Move to the newest main")}
          </button>
          {env.error && <span className="inline-error">{env.error}</span>}
        </div>
        {view.env.log.length > 0 && (
          <details className="bots-form-wide">
            <summary>{t("Latest output")}</summary>
            <pre className="tester-env-log mono">{view.env.log.slice(-30).join("\n")}</pre>
          </details>
        )}
        <h3 className="agent-section-label bots-form-wide">{t("Look-only page of this Vidar")}</h3>
        <p className="field-hint bots-form-wide">
          {view.lookUrl ? (
            <span className="mono tester-look">{view.lookUrl}</span>
          ) : (
            t("Build the web app (bun run --cwd apps/desktop build) to give the tester a look-only page.")
          )}
        </p>
      </section>
    </>
  );
}

function FindingRow({ finding }: { finding: FindingView }) {
  const { open } = useNav();
  return (
    <li className="finding-row" data-state={finding.state}>
      <button
        type="button"
        className="finding-row-main"
        disabled={!finding.taskId}
        onClick={(event) => finding.taskId && open({ page: "task", taskId: finding.taskId }, event)}
      >
        <span className="finding-state">{t(FINDING_STATE_LABEL[finding.state])}</span>
        <span className="finding-title">{finding.title}</span>
        <span className="muted finding-meta">
          {t(FINDING_KIND_LABEL[finding.kind])} ·{" "}
          {finding.place === "real" ? t("your Vidar") : t("test Vidar")}
          {finding.count > 1 ? ` · ${t("seen {count} times", { count: finding.count })}` : ""} ·{" "}
          {timeAgo(finding.lastSeen)}
        </span>
      </button>
    </li>
  );
}

export function TesterFindings() {
  const { workspace } = useStore();
  const findings = workspace?.findings ?? [];
  const [all, setAll] = useState(false);
  const shown = all ? findings : findings.filter((f) => f.state !== "verified" && f.state !== "rejected");
  return (
    <section className="tester-findings">
      <div className="row-actions">
        <label className="check">
          <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
          {t("Show fixed and rejected too")}
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="muted agent-quiet">
          {findings.length === 0
            ? t("No findings yet. Each one gets a card on the board with its pictures.")
            : t("Nothing waits: every finding is fixed or rejected.")}
        </p>
      ) : (
        <ul className="finding-list">
          {shown.map((finding) => (
            <FindingRow key={finding.id} finding={finding} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** A finding's card: what the tester saw, its pictures before and after a fix, and the owner's decision. */
export function FindingPanel({ findingId }: { findingId: string }) {
  const { workspace, request } = useStore();
  const { open } = useNav();
  const [note, setNote] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const decide = useAction(
    (decision: "approve" | "reject" | "fixed") =>
      request({
        type: "finding_decide",
        findingId,
        decision,
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    (ack) => {
      setNote("");
      setRejecting(false);
      // Approved: its fix's run opens beside the card.
      if (ack.createdId) open({ page: "run", runId: ack.createdId }, "right");
    },
  );
  const finding = workspace?.findings?.find((f) => f.id === findingId);
  if (!finding) return null;
  const origin = serviceHttp();
  const widths = [...new Set(finding.pictures.map((p) => p.width))].sort((a, b) => b - a);
  const picture = (when: "before" | "after", width: number) =>
    finding.pictures.find((p) => p.when === when && p.width === width);
  return (
    <section className="panel finding-panel" aria-label={t("Finding")}>
      <div className="panel-head">
        <h2 className="panel-title">{t("What the tester saw")}</h2>
        <span className="finding-state" data-state={finding.state}>
          {t(FINDING_STATE_LABEL[finding.state])}
        </span>
      </div>
      <dl className="details">
        <dt>{t("What is wrong")}</dt>
        <dd>{finding.what}</dd>
        <dt>{t("Expected")}</dt>
        <dd>{finding.expected}</dd>
        <dt>{t("Where")}</dt>
        <dd>
          {finding.place === "real" ? t("your Vidar") : t("test Vidar")} ·{" "}
          <span className="mono finding-page">{finding.page}</span> ·{" "}
          {finding.widths.map((w) => `${w} px`).join(", ")}
        </dd>
        {finding.journey && (
          <>
            <dt>{t("Journey")}</dt>
            <dd>{finding.journey}</dd>
          </>
        )}
        <dt>{t("Seen")}</dt>
        <dd title={new Date(finding.firstSeen).toLocaleString(locale())}>
          {finding.count > 1
            ? t("{count} times, last {time}", { count: finding.count, time: timeAgo(finding.lastSeen) })
            : timeAgo(finding.lastSeen)}
        </dd>
        {finding.branch && (
          <>
            <dt>{t("Fix")}</dt>
            <dd>
              <span className="mono">{finding.branch}</span>
              {finding.runId && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="link-button"
                    onClick={(event) => open({ page: "run", runId: finding.runId as string }, event)}
                  >
                    {t("Open its run")}
                  </button>
                </>
              )}
            </dd>
          </>
        )}
        {finding.note && (
          <>
            <dt>{t("Note")}</dt>
            <dd>{finding.note}</dd>
          </>
        )}
      </dl>
      {widths.map((width) => {
        const before = picture("before", width);
        const after = picture("after", width);
        return (
          <figure key={width} className="finding-pictures" data-phone={width <= 480 ? "" : undefined}>
            <figcaption className="muted">{t("{width} px wide", { width })}</figcaption>
            <div className="finding-picture-pair">
              {[before, after].map((p) =>
                p ? (
                  <a key={p.when} href={`${origin}${p.url}`} target="_blank" rel="noreferrer">
                    <span className="finding-picture-label">
                      {p.when === "before" ? t("Before") : t("After")}
                    </span>
                    <img
                      src={`${origin}${p.url}`}
                      alt={`${p.when === "before" ? t("Before") : t("After")} · ${width} px`}
                      loading="lazy"
                    />
                  </a>
                ) : null,
              )}
            </div>
          </figure>
        );
      })}
      {finding.state === "open" && (
        <div className="finding-decide">
          {rejecting && (
            <label className="field">
              <span className="field-label">{t("Why it is not a problem (the tester learns this)")}</span>
              <input value={note} onChange={(event) => setNote(event.target.value)} />
            </label>
          )}
          <div className="row-actions">
            {rejecting ? (
              <>
                <button
                  type="button"
                  className="button button-primary"
                  disabled={decide.busy}
                  onClick={() => void decide.trigger("reject")}
                >
                  {t("Not a problem")}
                </button>
                <button type="button" className="button button-secondary" onClick={() => setRejecting(false)}>
                  {t("Cancel")}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="button button-primary"
                  disabled={decide.busy}
                  onClick={() => void decide.trigger("approve")}
                >
                  {decide.busy ? t("Starting the fix…") : t("Approve the fix")}
                </button>
                <button type="button" className="button button-secondary" onClick={() => setRejecting(true)}>
                  {t("Not a problem…")}
                </button>
                <button
                  type="button"
                  className="button button-secondary"
                  disabled={decide.busy}
                  onClick={() => void decide.trigger("fixed")}
                >
                  {t("Fixed by hand")}
                </button>
              </>
            )}
          </div>
          {!rejecting && (
            <p className="field-hint">
              {t(
                "Approving starts Vidar's agent on a branch of its own from main; it opens a pull request and never merges it. After you merge, the tester checks it again and adds the after pictures.",
              )}{" "}
              {t(
                "Fixed it another way? Mark it fixed by hand once the fix is on main: the tester checks it on its next round.",
              )}
            </p>
          )}
        </div>
      )}
      {decide.error && (
        <p className="inline-error" role="alert">
          {decide.error}
        </p>
      )}
    </section>
  );
}
