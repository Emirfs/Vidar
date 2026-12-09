/**
 * Bots (ADR 0022): the user's named teammates. One line under the title counts them: how many work on their
 * own, how many are busy now and how many need the user. "At work" (ADR 0037) is every bot on one board, what
 * each does now and how far it is, with its controls (`BotsAtWork.tsx`). "Team" is the list of bots (leads
 * first, their bots under them) beside the chosen bot: on or off, its goal, then three tabs: Live (what it does
 * now and its plan), History (its decision log) and Setup (its job and settings, the cards handed to it, what
 * the user taught it and the recipes it saved); the engineer also has its repository (`BotRepository.tsx`).
 * "Add a bot" opens the one form that makes bots, with the model they start on.
 */
import type { BotRole, BotState, BotView, GithubPost, GithubWake, ModelView } from "@vidar/protocol";
import { useEffect, useMemo, useState } from "react";
import { BotRepository } from "./BotRepository.tsx";
import { BotProgressLines, BotsAtWork, needsYou } from "./BotsAtWork.tsx";
import { botProgress, distinctModels } from "./botWork.ts";
import { LAST_CHAT_MODEL_KEY } from "./Composer.tsx";
import {
  AgentTodo,
  type ConversationRef,
  DecisionLog,
  DeviceNotebook,
  LiveThinking,
  ProtocolCards,
  useTimeline,
} from "./DeviceAgentPanel.tsx";
import { requestOpenDevice } from "./DevicesPage.tsx";
import { GoalForm, GoalReview, goalLabel } from "./GoalCard.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import { BotIcon } from "./icons.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { TesterFindings, TesterSetup, TesterSoul } from "./TesterPanels.tsx";
import { PRIORITY_LABEL, TASK_STATUS_LABEL, timeAgo, useAction, useNow } from "./ui.tsx";

const ROLE_LABEL: Record<BotRole, string> = {
  lead: msg("Team lead"),
  technician: msg("Field technician"),
  infra: msg("Infrastructure"),
  engineer: msg("Firmware engineer"),
  field_ops: msg("Field operations"),
  device: msg("Device agent"),
  custom: msg("Custom"),
  tester: msg("Tester"),
};

export const STATE_LABEL: Record<BotState, string> = {
  off: msg("Off"),
  listening: msg("Listening"),
  thinking: msg("Thinking"),
  acting: msg("Acting"),
  waiting: msg("Waiting for you"),
  paused: msg("Paused"),
  slowed: msg("Slowed down"),
  offline: msg("Waiting for the board to come online"),
  queued: msg("Waiting for a free turn"),
  retrying: msg("Trying again after an error"),
  stuck: msg("Stopped after errors"),
};

export const TRIGGER_LABEL: Record<NonNullable<BotView["lastTrigger"]>, string> = {
  event: msg("a board event"),
  goal: msg("its goal"),
  interval: msg("its check"),
  agent: msg("a message from an agent"),
  card: msg("a card"),
  phone: msg("your phone"),
  finding: msg("a health check"),
  schedule: msg("a routine"),
  github: "GitHub",
  retry: msg("a retry after an error"),
  merge: msg("a merge to main"),
};

/** What can wake a bot on GitHub (ADR 0034), in the order the page lists them. */
const GITHUB_WAKES: readonly { wake: GithubWake; label: string }[] = [
  { wake: "mention", label: msg("A mention of {mention} from the repository's people") },
  { wake: "pull_request", label: msg("A new pull request, or one marked ready for review") },
  { wake: "issue", label: msg("A new issue") },
];

export function BotStateBadge({ bot }: { bot: BotView }) {
  const until = bot.slowedUntil
    ? ` · ${t("until {time}", { time: new Date(bot.slowedUntil).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) })}`
    : "";
  return (
    <span className="agent-state" data-state={bot.state}>
      <span className="agent-state-dot" aria-hidden="true" />
      {t(STATE_LABEL[bot.state])}
      {until}
      {bot.pending > 0 ? ` · ${t("{count} waiting", { count: bot.pending })}` : ""}
    </span>
  );
}

/** The model a new bot or team starts with: the last chat's, else the first offered. */
function useDefaultModel(models: readonly ModelView[]): string {
  return useMemo(() => {
    const last = localStorage.getItem(LAST_CHAT_MODEL_KEY);
    const offered = distinctModels(models);
    return last && offered.some((m) => m.ref === last) ? last : (offered[0]?.ref ?? "");
  }, [models]);
}

function ModelSelect({
  value,
  onChange,
  label = t("Model"),
}: {
  value: string;
  onChange: (model: string) => void;
  label?: string;
}) {
  const { models } = useStore();
  const offered = distinctModels(models, value);
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {!offered.some((m) => m.ref === value) && (
          <option value={value}>{value || t("Choose a model")}</option>
        )}
        {offered.map((m) => (
          <option key={m.ref} value={m.ref}>
            {m.name} · {m.provider}
          </option>
        ))}
      </select>
    </label>
  );
}

/** What "Add a bot" opens: the model new bots start on, the ready-made teams and the form for one new bot. */
function AddBots({ onCreated, onClose }: { onCreated: (botId: string) => void; onClose?: () => void }) {
  const { request, models, workspace } = useStore();
  const fallback = useDefaultModel(models);
  const [model, setModel] = useState("");
  const chosen = model || fallback;
  const [draft, setDraft] = useState({
    name: "",
    handle: "",
    role: "custom" as BotRole,
    job: "",
    leadId: "",
  });
  const team = useAction(
    () => request({ type: "bot_team_create", team: "field_ops", model: chosen }),
    (ack) => ack.createdId && onCreated(ack.createdId),
  );
  const githubTeam = useAction(
    () => request({ type: "bot_team_create", team: "github", model: chosen }),
    (ack) => ack.createdId && onCreated(ack.createdId),
  );
  const testerBot = useAction(
    () => request({ type: "bot_tester_create", model: chosen }),
    (ack) => ack.createdId && onCreated(ack.createdId),
  );
  const create = useAction(
    () =>
      request({
        type: "bot_create",
        bot: {
          name: draft.name.trim(),
          handle: draft.handle.trim().toLowerCase(),
          role: draft.role,
          job: draft.job.trim(),
          instructions: "",
          model: chosen,
          ...(draft.leadId ? { leadId: draft.leadId } : {}),
        },
      }),
    (ack) => {
      setDraft({ name: "", handle: "", role: "custom", job: "", leadId: "" });
      if (ack.createdId) onCreated(ack.createdId);
    },
  );
  const bots = workspace?.bots ?? [];
  const hasTeam = bots.some((b) => b.handle === "lead");
  const hasTester = bots.some((b) => b.role === "tester");
  const hasGithubTeam = bots.some(
    (b) => b.handle === "reviewer" || b.handle === "triage" || b.handle === "contrib",
  );
  const teams = !hasTeam || !hasGithubTeam || (!hasTester && workspace?.tester);
  return (
    <section className="panel bots-add" aria-label={t("Add a bot")}>
      <ModelSelect value={chosen} onChange={setModel} label={t("Model for new bots")} />
      {teams && (
        <div className="row-actions bots-add-teams">
          {!hasTeam && (
            <button
              type="button"
              className="button button-primary"
              disabled={team.busy || !chosen}
              onClick={() => void team.trigger()}
            >
              {t("Set up the field operations team")}
            </button>
          )}
          {!hasGithubTeam && (
            <button
              type="button"
              className="button button-secondary"
              disabled={githubTeam.busy || !chosen}
              onClick={() => void githubTeam.trigger()}
            >
              {t("Set up the GitHub team")}
            </button>
          )}
          {!hasTester && workspace?.tester && (
            <button
              type="button"
              className="button button-secondary"
              disabled={testerBot.busy || !chosen}
              onClick={() => void testerBot.trigger()}
            >
              {t("Add the tester")}
            </button>
          )}
        </div>
      )}
      {!hasTeam && (
        <p className="field-hint">
          {t(
            "A lead (@lead) and four specialists: field technician (@tech), infrastructure (@infra), firmware engineer (@engineer) and field operations (@fieldops). They start off; turn each on when its job reads right.",
          )}
        </p>
      )}
      {!hasGithubTeam && (
        <p className="field-hint">
          {t(
            "The GitHub team works as Vidar's own app: a pull request reviewer (@reviewer), an issue triager (@triage) and a contributor (@contrib). They start off and ask before posting; give each its repositories on its page.",
          )}
        </p>
      )}
      {!hasTester && workspace?.tester && (
        <p className="field-hint">
          {t(
            "The tester (@tester) uses Vidar the way you do, from a soul.md drafted from your history: it tries every screen at desktop and phone width, files what is wrong as a card with pictures, and checks fixes after you merge them. It starts off.",
          )}
        </p>
      )}
      <form
        className="bots-form"
        onSubmit={(event) => {
          event.preventDefault();
          void create.trigger();
        }}
      >
        <h2 className="panel-title bots-form-wide">
          {teams ? t("Or make one of your own") : t("A bot of your own")}
        </h2>
        <label className="field">
          <span className="field-label">{t("Name")}</span>
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">{t("Handle")}</span>
          <input
            value={draft.handle}
            placeholder={t("e.g. support")}
            onChange={(e) => setDraft({ ...draft, handle: e.target.value })}
          />
        </label>
        <label className="field">
          <span className="field-label">{t("Role")}</span>
          <select
            value={draft.role}
            onChange={(e) => setDraft({ ...draft, role: e.target.value as BotRole })}
          >
            {(Object.keys(ROLE_LABEL) as BotRole[])
              // A device bot is made with its device, on the Devices page.
              .filter((role) => role !== "device")
              .map((role) => (
                <option key={role} value={role}>
                  {t(ROLE_LABEL[role])}
                </option>
              ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">{t("Lead")}</span>
          <select value={draft.leadId} onChange={(e) => setDraft({ ...draft, leadId: e.target.value })}>
            <option value="">{t("None")}</option>
            {bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field bots-form-wide">
          <span className="field-label">{t("Job")}</span>
          <textarea
            rows={5}
            value={draft.job}
            placeholder={t("What it owns, what it does on its own, when it must ask.")}
            onChange={(e) => setDraft({ ...draft, job: e.target.value })}
          />
        </label>
        <div className="row-actions bots-form-wide">
          <button
            type="submit"
            className="button button-primary"
            disabled={
              create.busy || !draft.name.trim() || !draft.handle.trim() || !draft.job.trim() || !chosen
            }
          >
            {t("Add")}
          </button>
          {onClose && (
            <button type="button" className="button button-secondary" onClick={onClose}>
              {t("Cancel")}
            </button>
          )}
        </div>
      </form>
      {(team.error || githubTeam.error || testerBot.error || create.error) && (
        <p className="inline-error" role="alert">
          {team.error ?? githubTeam.error ?? testerBot.error ?? create.error}
        </p>
      )}
    </section>
  );
}

/** The team as a list: leads, and the bots they lead under them. */
function BotList({ bots, selected }: { bots: readonly BotView[]; selected: string | undefined }) {
  const { go } = useNav();
  const depth = (bot: BotView) => {
    let level = 0;
    for (let at = bot.leadId; at && level < 5; at = bots.find((b) => b.id === at)?.leadId) level++;
    return level;
  };
  return (
    <ul className="bot-list" aria-label={t("Bots")}>
      {bots.map((bot) => (
        <li key={bot.id}>
          <button
            type="button"
            className="bot-list-item"
            aria-current={bot.id === selected ? "true" : undefined}
            style={{ paddingLeft: `${10 + depth(bot) * 18}px` }}
            onClick={() => go({ page: "bots", botId: bot.id })}
          >
            <span className="bot-list-icon" aria-hidden="true">
              <BotIcon />
            </span>
            <span className="bot-list-text">
              <span className="bot-list-name">{bot.name}</span>
              <span className="muted bot-list-meta">
                @{bot.handle}
                {bot.cards > 0 ? ` · ${plural(bot.cards, "{count} card", "{count} cards")}` : ""}
              </span>
            </span>
            <BotStateBadge bot={bot} />
          </button>
        </li>
      ))}
    </ul>
  );
}

type BotTab =
  | "live"
  | "history"
  | "setup"
  | "repository"
  | "notebook"
  | "protocols"
  | "soul"
  | "tester"
  | "findings";

function BotControls({ bot }: { bot: BotView }) {
  const { request } = useStore();
  const now = useNow(5_000);
  const set = useAction(
    (change: {
      enabled?: boolean;
      paused?: boolean;
      goal?: string | null;
      criteria?: string[];
      test?: boolean;
    }) => request({ type: "bot_set", botId: bot.id, ...change }),
  );
  const retry = useAction(() => request({ type: "bot_retry", botId: bot.id }));
  return (
    <div className="agent-controls">
      <div className="agent-controls-row">
        <label className="switch-row">
          <input
            type="checkbox"
            checked={bot.enabled}
            disabled={set.busy}
            onChange={(event) => void set.trigger({ enabled: event.target.checked })}
          />
          <span>{t("Works on its own")}</span>
        </label>
        <BotStateBadge bot={bot} />
        {bot.enabled && (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={set.busy}
            onClick={() => void set.trigger({ paused: !bot.paused })}
          >
            {bot.paused ? t("Resume") : t("Pause")}
          </button>
        )}
        {bot.lastWakeAt && bot.lastTrigger && (
          <span className="muted">
            {t("Last woke {ago} for {reason}", {
              ago: timeAgo(bot.lastWakeAt, now),
              reason: t(TRIGGER_LABEL[bot.lastTrigger]),
            })}
          </span>
        )}
      </div>
      <BotProgressLines progress={botProgress(bot, now)} />
      {bot.failure && (
        <div className="row-actions">
          <button
            type="button"
            className="button button-primary button-small"
            disabled={retry.busy}
            onClick={() => void retry.trigger()}
          >
            {t("Retry now")}
          </button>
          {retry.error && <span className="inline-error">{retry.error}</span>}
        </div>
      )}
      {!bot.enabled && (
        <p className="field-hint">
          {t("While it is off, cards handed to it wait; messages from you or other agents still reach it.")}
        </p>
      )}
      {bot.goal && (
        <div className="agent-goal" data-state={bot.goalState}>
          <span className="agent-goal-label">{goalLabel(bot)}</span>
          <span className="agent-goal-text">{bot.goal}</span>
          <button
            type="button"
            className="link-button"
            disabled={set.busy}
            onClick={() => void set.trigger({ goal: null })}
          >
            {t("Clear")}
          </button>
          <GoalReview botId={bot.id} goal={bot} />
        </div>
      )}
      <GoalForm
        busy={set.busy}
        submitLabel={t("Start")}
        placeholder={bot.goal ? t("Give it a new goal…") : t("Give it a goal it works on until done")}
        onStart={(start) => set.trigger(start)}
      />
      {set.error && <p className="inline-error">{set.error}</p>}
    </div>
  );
}

/** The bot's job and settings, saved together. */
function BotJob({ bot, bots }: { bot: BotView; bots: readonly BotView[] }) {
  const { request, workspace, models } = useStore();
  const initial = useMemo(
    () => ({
      name: bot.name,
      handle: bot.handle,
      job: bot.job,
      instructions: bot.instructions,
      model: bot.model,
      accountId: bot.accountId ?? "",
      leadId: bot.leadId ?? "",
      interval: bot.intervalMinutes ? String(bot.intervalMinutes) : "",
      workspace: bot.workspace,
      mail: [...(bot.mailAccounts ?? [])].sort(),
      githubRepos: [...(bot.github?.repositories ?? [])].sort(),
      githubWakes: [...(bot.github?.wakes ?? [])].sort(),
      githubPost: bot.github?.post ?? ("ask" as GithubPost),
    }),
    [bot],
  );
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial), [initial]);
  const provider = models.find((m) => m.ref === form.model)?.provider ?? form.model.split("/")[0];
  const accounts = workspace?.accounts.filter((a) => a.provider === provider) ?? [];
  const mailAccounts = workspace?.mail.accounts ?? [];
  const githubApp = workspace?.github.app;
  const githubRepos = [
    ...new Set([
      ...(workspace?.github.installations ?? []).flatMap((i) => i.repositories),
      ...form.githubRepos,
    ]),
  ].sort();
  const githubBefore = JSON.stringify([
    [...(bot.github?.repositories ?? [])].sort(),
    [...(bot.github?.wakes ?? [])].sort(),
    bot.github?.post ?? "ask",
  ]);
  const githubNow = JSON.stringify([form.githubRepos, form.githubWakes, form.githubPost]);
  const { open } = useNav();
  const save = useAction(() => {
    const minutes = Number.parseInt(form.interval, 10);
    return request({
      type: "bot_set",
      botId: bot.id,
      ...(form.name.trim() !== bot.name ? { name: form.name.trim() } : {}),
      ...(form.handle.trim() !== bot.handle ? { handle: form.handle.trim().toLowerCase() } : {}),
      ...(form.job.trim() !== bot.job ? { job: form.job.trim() } : {}),
      ...(form.instructions !== bot.instructions ? { instructions: form.instructions } : {}),
      ...(form.model !== bot.model ? { model: form.model } : {}),
      ...(form.accountId !== (bot.accountId ?? "") ? { accountId: form.accountId } : {}),
      ...(form.leadId !== (bot.leadId ?? "") ? { leadId: form.leadId || null } : {}),
      ...(form.workspace.trim() !== bot.workspace ? { workspace: form.workspace.trim() } : {}),
      ...(JSON.stringify(form.mail) !== JSON.stringify([...(bot.mailAccounts ?? [])].sort())
        ? { mailAccounts: form.mail }
        : {}),
      // No repository and nothing that wakes it: the bot leaves GitHub (ADR 0034).
      ...(githubNow !== githubBefore
        ? {
            github:
              form.githubRepos.length === 0 && form.githubWakes.length === 0
                ? null
                : { repositories: form.githubRepos, wakes: form.githubWakes, post: form.githubPost },
          }
        : {}),
      intervalMinutes: Number.isFinite(minutes) && minutes > 0 ? minutes : null,
    });
  });
  const changed = JSON.stringify(form) !== JSON.stringify(initial);
  return (
    <form
      className="bots-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save.trigger();
      }}
    >
      <label className="field">
        <span className="field-label">{t("Name")}</span>
        <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      </label>
      <label className="field">
        <span className="field-label">{t("Handle (@ from your phone and other agents)")}</span>
        <input value={form.handle} onChange={(e) => setForm({ ...form, handle: e.target.value })} />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">
          {t("Job: what it owns, what it does on its own, when it must ask")}
        </span>
        <textarea rows={12} value={form.job} onChange={(e) => setForm({ ...form, job: e.target.value })} />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">{t("Also keep in mind")}</span>
        <textarea
          rows={3}
          value={form.instructions}
          onChange={(e) => setForm({ ...form, instructions: e.target.value })}
        />
      </label>
      <ModelSelect value={form.model} onChange={(model) => setForm({ ...form, model, accountId: "" })} />
      <label className="field">
        <span className="field-label">{t("Account")}</span>
        <select value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>
          <option value="">{t("Automatic")}</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Lead")}</span>
        <select value={form.leadId} onChange={(e) => setForm({ ...form, leadId: e.target.value })}>
          <option value="">{t("None")}</option>
          {bots
            .filter((b) => b.id !== bot.id)
            .map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Look over its job every … minutes (empty: never)")}</span>
        <input
          type="number"
          min={1}
          max={1440}
          value={form.interval}
          onChange={(e) => setForm({ ...form, interval: e.target.value })}
        />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">{t("Folder it works in")}</span>
        <input value={form.workspace} onChange={(e) => setForm({ ...form, workspace: e.target.value })} />
      </label>
      <fieldset className="field bots-form-wide">
        <legend className="field-label">{t("Mail accounts it may use")}</legend>
        {mailAccounts.length === 0 ? (
          <span className="field-hint">
            {t("No mail account yet. Add one in Settings › Mail accounts.")}{" "}
            <button type="button" className="link-button" onClick={(event) => open({ page: "mail" }, event)}>
              {t("Open")}
            </button>
          </span>
        ) : (
          mailAccounts.map((account) => (
            <label key={account.id} className="check">
              <input
                type="checkbox"
                checked={form.mail.includes(account.id)}
                onChange={(e) =>
                  setForm({
                    ...form,
                    mail: (e.target.checked
                      ? [...form.mail, account.id]
                      : form.mail.filter((id) => id !== account.id)
                    ).sort(),
                  })
                }
              />
              {account.label} · {account.address}
            </label>
          ))
        )}
        <span className="field-hint">
          {t(
            "It reads, sorts and drafts in these mailboxes on its own; sending, and trash other than clear spam, wait for your approval.",
          )}
        </span>
      </fieldset>
      <fieldset className="field bots-form-wide">
        <legend className="field-label">{t("GitHub repositories it works on")}</legend>
        {!githubApp ? (
          <span className="field-hint">
            {t("Vidar's GitHub App is not set up yet. Set it up in Settings › GitHub.")}{" "}
            <button
              type="button"
              className="link-button"
              onClick={(event) => open({ page: "github" }, event)}
            >
              {t("Open")}
            </button>
          </span>
        ) : githubRepos.length === 0 ? (
          <span className="field-hint">
            {t("The app is not installed on any repository yet. Install it from Settings › GitHub.")}{" "}
            <button
              type="button"
              className="link-button"
              onClick={(event) => open({ page: "github" }, event)}
            >
              {t("Open")}
            </button>
          </span>
        ) : (
          githubRepos.map((repo) => (
            <label key={repo} className="check">
              <input
                type="checkbox"
                checked={form.githubRepos.includes(repo)}
                onChange={(e) =>
                  setForm({
                    ...form,
                    githubRepos: (e.target.checked
                      ? [...form.githubRepos, repo]
                      : form.githubRepos.filter((r) => r !== repo)
                    ).sort(),
                  })
                }
              />
              {repo}
            </label>
          ))
        )}
        {githubApp && (
          <>
            <span className="field-label">{t("What wakes it on GitHub")}</span>
            {GITHUB_WAKES.map(({ wake, label }) => (
              <label key={wake} className="check">
                <input
                  type="checkbox"
                  checked={form.githubWakes.includes(wake)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      githubWakes: (e.target.checked
                        ? [...form.githubWakes, wake]
                        : form.githubWakes.filter((w) => w !== wake)
                      ).sort(),
                    })
                  }
                />
                {t(label, { mention: `@${githubApp.slug}` })}
              </label>
            ))}
            <label className="check">
              <input
                type="checkbox"
                checked={form.githubPost === "ask"}
                onChange={(e) => setForm({ ...form, githubPost: e.target.checked ? "ask" : "own" })}
              />
              {t("Ask me before it posts (comments, reviews, labels, issues, pushes, pull requests, merges)")}
            </label>
            <span className="field-hint">
              {t(
                "It acts as {login}, never as you. Approving a pull request always waits for you; a merge still needs GitHub's branch protection and required checks to pass.",
                { login: githubApp.botLogin },
              )}
            </span>
          </>
        )}
      </fieldset>
      <div className="row-actions bots-form-wide">
        <button type="submit" className="button button-primary" disabled={save.busy || !changed}>
          {t("Save")}
        </button>
        {changed && (
          <button type="button" className="button button-secondary" onClick={() => setForm(initial)}>
            {t("Discard")}
          </button>
        )}
        {save.error && <span className="inline-error">{save.error}</span>}
      </div>
    </form>
  );
}

function BotCards({ bot }: { bot: BotView }) {
  const { workspace } = useStore();
  const { open } = useNav();
  const cards = (workspace?.tasks ?? []).filter((t) => t.task.botId === bot.id);
  if (cards.length === 0)
    return (
      <p className="muted agent-quiet">
        {t("No cards. On the Board, hand a card to {name} and move it to To do; it takes it from there.", {
          name: bot.name,
        })}
      </p>
    );
  return (
    <ul className="bot-cards">
      {cards.map(({ task }) => (
        <li key={task.id}>
          <button
            type="button"
            className="bot-card"
            onClick={(event) => open({ page: "task", taskId: task.id }, event)}
          >
            <span className="bot-card-status" data-status={task.status}>
              {t(TASK_STATUS_LABEL[task.status])}
            </span>
            <span className="bot-card-title">{task.title}</span>
            <span className="muted">{t(PRIORITY_LABEL[task.priority])}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function BotLessons({ bot }: { bot: BotView }) {
  const { request } = useStore();
  const remove = useAction((lessonId: string) =>
    request({ type: "bot_lesson_remove", botId: bot.id, lessonId }),
  );
  if (bot.lessons.length === 0)
    return (
      <p className="muted agent-quiet">
        {t(
          'Nothing yet. When you correct it ("that is not important", "don\'t restart it, call me"), it writes the rule down here and follows it from then on.',
        )}
      </p>
    );
  return (
    <ul className="bot-lessons">
      {bot.lessons.map((lesson) => (
        <li key={lesson.id}>
          <span>{lesson.text}</span>
          <span className="muted">{new Date(lesson.at).toLocaleDateString(locale())}</span>
          <button
            type="button"
            className="link-button"
            disabled={remove.busy}
            onClick={() => void remove.trigger(lesson.id)}
          >
            {t("Forget")}
          </button>
        </li>
      ))}
      {remove.error && <li className="inline-error">{remove.error}</li>}
    </ul>
  );
}

function BotRecipes({ bot }: { bot: BotView }) {
  if (bot.skills.length === 0)
    return (
      <p className="muted agent-quiet">
        {t(
          "No recipes yet. When a job works, it saves the steps as a recipe in {folder} and follows it next time.",
          { folder: bot.workspace },
        )}
      </p>
    );
  return (
    <ul className="bot-lessons">
      {bot.skills.map((skill) => (
        <li key={skill.name}>
          <span>
            <strong>{skill.name}</strong> {skill.description}
          </span>
          <span className="muted">
            {skill.uses === 0
              ? t("not used yet")
              : t("worked {successes} of {uses}", { successes: skill.successes, uses: skill.uses })}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The Setup tab: the job and settings, then the cards handed to the bot, what it was taught and its recipes. */
function BotSetup({ bot, bots }: { bot: BotView; bots: readonly BotView[] }) {
  return (
    <div className="bot-setup">
      <section className="bot-setup-section" aria-label={t("Job")}>
        <BotJob bot={bot} bots={bots} />
      </section>
      <section className="bot-setup-section">
        <h3 className="bot-setup-heading">
          {bot.cards > 0 ? t("Cards ({count})", { count: bot.cards }) : t("Cards")}
        </h3>
        <BotCards bot={bot} />
      </section>
      <section className="bot-setup-section">
        <h3 className="bot-setup-heading">
          {bot.lessons.length > 0 ? t("Taught ({count})", { count: bot.lessons.length }) : t("Taught")}
        </h3>
        <BotLessons bot={bot} />
      </section>
      <section className="bot-setup-section">
        <h3 className="bot-setup-heading">
          {bot.skills.length > 0 ? t("Recipes ({count})", { count: bot.skills.length }) : t("Recipes")}
        </h3>
        <BotRecipes bot={bot} />
      </section>
    </div>
  );
}

function BotDetail({ bot, bots }: { bot: BotView; bots: readonly BotView[] }) {
  const { request, workspace } = useStore();
  const { open, go } = useNav();
  // A device bot (ADR 0032) is its device's agent: its notebook and protocol cards are the device's.
  const device = bot.deviceId ? workspace?.devices.list.find((d) => d.id === bot.deviceId) : undefined;
  const target = useMemo<ConversationRef | undefined>(
    () => (bot.chatId ? { kind: "chat", id: bot.chatId } : undefined),
    [bot.chatId],
  );
  const items = useTimeline(target);
  const [tab, setTab] = useState<BotTab>("live");
  const [confirming, setConfirming] = useState(false);
  const remove = useAction(
    () => request({ type: "bot_remove", botId: bot.id }),
    () => go({ page: "bots" }),
  );
  const lead = bots.find((b) => b.id === bot.leadId);
  const openFindings = (workspace?.findings ?? []).filter((f) => f.state === "open").length;
  const tabs: [BotTab, string][] = [
    ["live", t("Live")],
    ["history", t("History")],
    ["setup", t("Setup")],
    ...(bot.role === "engineer" ? ([["repository", t("Repository")]] as [BotTab, string][]) : []),
    ...(bot.role === "tester"
      ? ([
          ["soul", bot.soul?.draft !== undefined ? `${t("Soul")} ●` : t("Soul")],
          ["tester", t("Test Vidar")],
          ["findings", openFindings > 0 ? t("Findings ({count})", { count: openFindings }) : t("Findings")],
        ] as [BotTab, string][])
      : []),
    ...(device
      ? ([
          ["notebook", device.notesRevision > 0 ? `${t("Notebook")} ●` : t("Notebook")],
          [
            "protocols",
            device.protocolCards > 0
              ? t("Protocols ({count})", { count: device.protocolCards })
              : t("Protocols"),
          ],
        ] as [BotTab, string][])
      : []),
  ];
  return (
    <section className="panel bot-detail" aria-label={bot.name}>
      <header className="bot-detail-head">
        <span className="bot-detail-icon" aria-hidden="true">
          <BotIcon />
        </span>
        <div>
          <h2 className="panel-title">{bot.name}</h2>
          <p className="muted">
            @{bot.handle} · {t(ROLE_LABEL[bot.role])}
            {lead ? ` · ${t("reports to {name}", { name: lead.name })}` : ""}
          </p>
        </div>
        <div className="row-actions">
          {device && (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={(event) => {
                requestOpenDevice(device.id);
                open({ page: "devices" }, event);
              }}
            >
              {t("Open the device")}
            </button>
          )}
          {bot.chatId && (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={(event) => open({ page: "chat", chatId: bot.chatId as string }, event)}
            >
              {t("Open its conversation")}
            </button>
          )}
          {bot.deviceId ? null : confirming ? (
            <>
              <button
                type="button"
                className="button button-primary button-small"
                disabled={remove.busy}
                onClick={() => void remove.trigger()}
              >
                {t("Remove {name}", { name: bot.name })}
              </button>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => setConfirming(false)}
              >
                {t("Keep")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setConfirming(true)}
            >
              {t("Remove")}
            </button>
          )}
        </div>
      </header>
      {remove.error && <p className="inline-error">{remove.error}</p>}
      <BotControls bot={bot} />
      <div className="segmented agent-tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <label key={id} className="segment">
            <input type="radio" name={`bot-tab-${bot.id}`} checked={tab === id} onChange={() => setTab(id)} />
            {label}
          </label>
        ))}
      </div>
      {tab === "live" && (
        <>
          <LiveThinking target={target} />
          <span className="agent-section-label">{t("Plan")}</span>
          <AgentTodo items={items} />
        </>
      )}
      {tab === "history" && <DecisionLog items={items} />}
      {tab === "setup" && <BotSetup bot={bot} bots={bots} />}
      {tab === "repository" && <BotRepository bot={bot} />}
      {tab === "soul" && <TesterSoul bot={bot} />}
      {tab === "tester" && <TesterSetup bot={bot} />}
      {tab === "findings" && <TesterFindings />}
      {tab === "notebook" && device && <DeviceNotebook device={device} />}
      {tab === "protocols" && device && <ProtocolCards device={device} />}
    </section>
  );
}

/** The bots counted on one line: how many work on their own, are busy now, wait for a turn and need the user. */
function BotsSummary({ bots }: { bots: readonly BotView[] }) {
  const { workspace } = useStore();
  const chats = useMemo(
    () => new Map((workspace?.chats ?? []).map((chat) => [chat.id, chat])),
    [workspace?.chats],
  );
  const busy = bots.filter((bot) => bot.turn).length;
  const waiting = bots.filter((bot) => bot.state === "queued" || bot.state === "retrying").length;
  const attention = bots.filter((bot) =>
    needsYou(bot, bot.chatId ? chats.get(bot.chatId) : undefined),
  ).length;
  return (
    <p className="title-line bots-summary">
      <span>{plural(bots.length, "{count} bot", "{count} bots")}</span>
      <span>{t("{n} work on their own", { n: bots.filter((b) => b.enabled).length })}</span>
      <span>{t("{n} busy now", { n: busy })}</span>
      {waiting > 0 && <span>{t("{n} waiting for a turn or a retry", { n: waiting })}</span>}
      <span data-alert={attention > 0 ? "true" : undefined}>{t("{n} need you", { n: attention })}</span>
    </p>
  );
}

export function BotsPage({ botId }: { botId: string | undefined }) {
  const { workspace, connection } = useStore();
  const { go } = useNav();
  const bots = workspace?.bots ?? [];
  const [adding, setAdding] = useState(false);
  // No bot chosen: the board of every bot at work; a chosen one: the team beside its page.
  const selected = botId ? (bots.find((b) => b.id === botId) ?? bots[0]) : undefined;
  // With no bot yet, the form is the page; once there are bots it opens from "Add a bot".
  const showAdd = workspace !== undefined && (adding || bots.length === 0);
  return (
    <div className="canvas-inner bots-page">
      <div className="title-row">
        <div>
          <h1>{t("Bots")}</h1>
          {workspace && bots.length > 0 ? (
            <BotsSummary bots={bots} />
          ) : (
            <p className="title-line" data-about={workspace ? "" : undefined}>
              {!workspace
                ? connection.state === "connected"
                  ? t("Loading bots…")
                  : t("Connect to the Vidar service to see your bots.")
                : t(
                    "Teammates that hold a job and work in your place: hand them cards, write to them from your phone as @handle, and follow what they do here.",
                  )}
            </p>
          )}
        </div>
        {bots.length > 0 && (
          <div className="title-actions">
            <button
              type="button"
              className="button button-secondary"
              aria-expanded={adding}
              onClick={() => setAdding((on) => !on)}
            >
              {t("Add a bot")}
            </button>
          </div>
        )}
      </div>
      {showAdd && (
        <AddBots
          onCreated={(id) => {
            setAdding(false);
            go({ page: "bots", botId: id });
          }}
          {...(bots.length > 0 ? { onClose: () => setAdding(false) } : {})}
        />
      )}
      {bots.length > 0 && (
        <div className="segmented bots-view" role="radiogroup" aria-label={t("Bots view")}>
          <label className="segment">
            <input type="radio" name="bots-view" checked={!selected} onChange={() => go({ page: "bots" })} />
            {t("At work")}
          </label>
          <label className="segment">
            <input
              type="radio"
              name="bots-view"
              checked={selected !== undefined}
              onChange={() => go({ page: "bots", botId: (bots[0] as BotView).id })}
            />
            {t("Team")}
          </label>
        </div>
      )}
      {bots.length > 0 && !selected && <BotsAtWork bots={bots} />}
      {bots.length > 0 && selected && (
        <div className="bots-layout">
          <BotList bots={bots} selected={selected.id} />
          <BotDetail key={selected.id} bot={selected} bots={bots} />
        </div>
      )}
    </div>
  );
}
