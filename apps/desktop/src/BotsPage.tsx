/**
 * Bots (ADR 0022): the user's named teammates. The left column is the team (leads first, their bots under
 * them); the right is the chosen bot: on or off, its goal, what it does now and why it woke, its job and
 * settings, the cards handed to it, what the user taught it and the recipes it saved.
 */
import type { BotRole, BotState, BotView, ModelView } from "@cockpit/protocol";
import { useEffect, useMemo, useState } from "react";
import { LAST_CHAT_MODEL_KEY } from "./Composer.tsx";
import {
  AgentTodo,
  type ConversationRef,
  DecisionLog,
  LiveThinking,
  useTimeline,
} from "./DeviceAgentPanel.tsx";
import { BotIcon } from "./icons.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

const ROLE_LABEL: Record<BotRole, string> = {
  lead: "Team lead",
  technician: "Field technician",
  infra: "Infrastructure",
  engineer: "Firmware engineer",
  field_ops: "Field operations",
  custom: "Custom",
};

const STATE_LABEL: Record<BotState, string> = {
  off: "Off",
  listening: "Listening",
  thinking: "Thinking",
  acting: "Acting",
  waiting: "Waiting for you",
  paused: "Paused",
  slowed: "Slowed down",
};

const TRIGGER_LABEL: Record<NonNullable<BotView["lastTrigger"]>, string> = {
  event: "a board event",
  goal: "its goal",
  interval: "its check",
  agent: "a message from an agent",
  card: "a card",
  phone: "your phone",
  finding: "a health check",
  schedule: "a routine",
  github: "GitHub",
};

export function BotStateBadge({ bot }: { bot: BotView }) {
  const until = bot.slowedUntil
    ? ` · until ${new Date(bot.slowedUntil).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`
    : "";
  return (
    <span className="agent-state" data-state={bot.state}>
      <span className="agent-state-dot" aria-hidden="true" />
      {STATE_LABEL[bot.state]}
      {until}
      {bot.pending > 0 ? ` · ${bot.pending} waiting` : ""}
    </span>
  );
}

/** The model a new bot or team starts with: the last chat's, else the first offered. */
function useDefaultModel(models: readonly ModelView[]): string {
  return useMemo(() => {
    const last = localStorage.getItem(LAST_CHAT_MODEL_KEY);
    return last && models.some((m) => m.ref === last) ? last : (models[0]?.ref ?? "");
  }, [models]);
}

function ModelSelect({
  value,
  onChange,
  label = "Model",
}: {
  value: string;
  onChange: (model: string) => void;
  label?: string;
}) {
  const { models } = useStore();
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {!models.some((m) => m.ref === value) && <option value={value}>{value || "Choose a model"}</option>}
        {models.map((m) => (
          <option key={m.ref} value={m.ref}>
            {m.name} · {m.provider}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The team setup and the form for one new bot. */
function AddBots({ onCreated }: { onCreated: (botId: string) => void }) {
  const { request, models, workspace } = useStore();
  const fallback = useDefaultModel(models);
  const [model, setModel] = useState("");
  const chosen = model || fallback;
  const [adding, setAdding] = useState(false);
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
      setAdding(false);
      setDraft({ name: "", handle: "", role: "custom", job: "", leadId: "" });
      if (ack.createdId) onCreated(ack.createdId);
    },
  );
  const bots = workspace?.bots ?? [];
  const hasTeam = bots.some((b) => b.handle === "lead");
  return (
    <section className="panel bots-add">
      <ModelSelect value={chosen} onChange={setModel} label="Model for new bots" />
      <div className="row-actions">
        {!hasTeam && (
          <button
            type="button"
            className="button button-primary"
            disabled={team.busy || !chosen}
            onClick={() => void team.trigger()}
          >
            Set up the field operations team
          </button>
        )}
        <button type="button" className="button button-secondary" onClick={() => setAdding((on) => !on)}>
          {adding ? "Cancel" : "Add a bot"}
        </button>
      </div>
      {!hasTeam && (
        <p className="field-hint">
          A lead (@lead) and four specialists: field technician (@tech), infrastructure (@infra), firmware
          engineer (@engineer) and field operations (@fieldops). They start off; turn each on when its job
          reads right.
        </p>
      )}
      {adding && (
        <form
          className="bots-form"
          onSubmit={(event) => {
            event.preventDefault();
            void create.trigger();
          }}
        >
          <label className="field">
            <span className="field-label">Name</span>
            <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Handle</span>
            <input
              value={draft.handle}
              placeholder="e.g. support"
              onChange={(e) => setDraft({ ...draft, handle: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Role</span>
            <select
              value={draft.role}
              onChange={(e) => setDraft({ ...draft, role: e.target.value as BotRole })}
            >
              {(Object.keys(ROLE_LABEL) as BotRole[]).map((role) => (
                <option key={role} value={role}>
                  {ROLE_LABEL[role]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Lead</span>
            <select value={draft.leadId} onChange={(e) => setDraft({ ...draft, leadId: e.target.value })}>
              <option value="">None</option>
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field bots-form-wide">
            <span className="field-label">Job</span>
            <textarea
              rows={5}
              value={draft.job}
              placeholder="What it owns, what it does on its own, when it must ask."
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
              Add
            </button>
          </div>
        </form>
      )}
      {(team.error || create.error) && (
        <p className="inline-error" role="alert">
          {team.error ?? create.error}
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
    <ul className="bot-list" aria-label="Bots">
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
                {bot.cards > 0 ? ` · ${bot.cards} card${bot.cards === 1 ? "" : "s"}` : ""}
              </span>
            </span>
            <BotStateBadge bot={bot} />
          </button>
        </li>
      ))}
    </ul>
  );
}

type BotTab = "live" | "log" | "job" | "cards" | "taught" | "recipes";

function BotControls({ bot }: { bot: BotView }) {
  const { request } = useStore();
  const now = useNow(30_000);
  const [goal, setGoal] = useState("");
  const set = useAction((change: { enabled?: boolean; paused?: boolean; goal?: string | null }) =>
    request({ type: "bot_set", botId: bot.id, ...change }),
  );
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
          <span>Works on its own</span>
        </label>
        <BotStateBadge bot={bot} />
        {bot.enabled && (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={set.busy}
            onClick={() => void set.trigger({ paused: !bot.paused })}
          >
            {bot.paused ? "Resume" : "Pause"}
          </button>
        )}
        {bot.lastWakeAt && bot.lastTrigger && (
          <span className="muted">
            Last woke {timeAgo(bot.lastWakeAt, now)} for {TRIGGER_LABEL[bot.lastTrigger]}
          </span>
        )}
      </div>
      {!bot.enabled && (
        <p className="field-hint">
          While it is off, cards handed to it wait; messages from you or other agents still reach it.
        </p>
      )}
      {bot.goal && (
        <div className="agent-goal" data-state={bot.goalState}>
          <span className="agent-goal-label">{bot.goalState === "done" ? "Goal done" : "Goal"}</span>
          <span className="agent-goal-text">{bot.goal}</span>
          {bot.goalSummary && <MarkdownText className="agent-goal-summary" text={bot.goalSummary} />}
          <button
            type="button"
            className="link-button"
            disabled={set.busy}
            onClick={() => void set.trigger({ goal: null })}
          >
            Clear
          </button>
        </div>
      )}
      <form
        className="agent-goal-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (goal.trim()) void set.trigger({ goal: goal.trim() }).then(() => setGoal(""));
        }}
      >
        <input
          type="text"
          value={goal}
          placeholder={bot.goal ? "Give it a new goal…" : "Give it a goal it works on until done"}
          aria-label="Goal"
          onChange={(event) => setGoal(event.target.value)}
        />
        <button type="submit" className="button button-small" disabled={set.busy || !goal.trim()}>
          Start
        </button>
      </form>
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
    }),
    [bot],
  );
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial), [initial]);
  const provider = models.find((m) => m.ref === form.model)?.provider ?? form.model.split("/")[0];
  const accounts = workspace?.accounts.filter((a) => a.provider === provider) ?? [];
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
        <span className="field-label">Name</span>
        <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      </label>
      <label className="field">
        <span className="field-label">Handle (@ from your phone and other agents)</span>
        <input value={form.handle} onChange={(e) => setForm({ ...form, handle: e.target.value })} />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">Job: what it owns, what it does on its own, when it must ask</span>
        <textarea rows={12} value={form.job} onChange={(e) => setForm({ ...form, job: e.target.value })} />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">Also keep in mind</span>
        <textarea
          rows={3}
          value={form.instructions}
          onChange={(e) => setForm({ ...form, instructions: e.target.value })}
        />
      </label>
      <ModelSelect value={form.model} onChange={(model) => setForm({ ...form, model, accountId: "" })} />
      <label className="field">
        <span className="field-label">Account</span>
        <select value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>
          <option value="">Automatic</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Lead</span>
        <select value={form.leadId} onChange={(e) => setForm({ ...form, leadId: e.target.value })}>
          <option value="">None</option>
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
        <span className="field-label">Look over its job every … minutes (empty: never)</span>
        <input
          type="number"
          min={1}
          max={1440}
          value={form.interval}
          onChange={(e) => setForm({ ...form, interval: e.target.value })}
        />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">Folder it works in</span>
        <input value={form.workspace} onChange={(e) => setForm({ ...form, workspace: e.target.value })} />
      </label>
      <div className="row-actions bots-form-wide">
        <button type="submit" className="button button-primary" disabled={save.busy || !changed}>
          Save
        </button>
        {changed && (
          <button type="button" className="button button-secondary" onClick={() => setForm(initial)}>
            Discard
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
        No cards. On the Board, hand a card to {bot.name} and move it to To do; it takes it from there.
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
              {task.status.replace("_", " ")}
            </span>
            <span className="bot-card-title">{task.title}</span>
            <span className="muted">{task.priority}</span>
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
        Nothing yet. When you correct it ("that is not important", "don't restart it, call me"), it writes the
        rule down here and follows it from then on.
      </p>
    );
  return (
    <ul className="bot-lessons">
      {bot.lessons.map((lesson) => (
        <li key={lesson.id}>
          <span>{lesson.text}</span>
          <span className="muted">{new Date(lesson.at).toLocaleDateString()}</span>
          <button
            type="button"
            className="link-button"
            disabled={remove.busy}
            onClick={() => void remove.trigger(lesson.id)}
          >
            Forget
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
        No recipes yet. When a job works, it saves the steps as a recipe in {bot.workspace} and follows it
        next time.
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
            {skill.uses === 0 ? "not used yet" : `worked ${skill.successes} of ${skill.uses}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

function BotDetail({ bot, bots }: { bot: BotView; bots: readonly BotView[] }) {
  const { request } = useStore();
  const { open, go } = useNav();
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
  const tabs: [BotTab, string][] = [
    ["live", "Live"],
    ["log", "Decision log"],
    ["job", "Job"],
    ["cards", bot.cards > 0 ? `Cards (${bot.cards})` : "Cards"],
    ["taught", bot.lessons.length > 0 ? `Taught (${bot.lessons.length})` : "Taught"],
    ["recipes", bot.skills.length > 0 ? `Recipes (${bot.skills.length})` : "Recipes"],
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
            @{bot.handle} · {ROLE_LABEL[bot.role]}
            {lead ? ` · reports to ${lead.name}` : ""}
          </p>
        </div>
        <div className="row-actions">
          {bot.chatId && (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={(event) => open({ page: "chat", chatId: bot.chatId as string }, event)}
            >
              Open its conversation
            </button>
          )}
          {confirming ? (
            <>
              <button
                type="button"
                className="button button-primary button-small"
                disabled={remove.busy}
                onClick={() => void remove.trigger()}
              >
                Remove {bot.name}
              </button>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => setConfirming(false)}
              >
                Keep
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setConfirming(true)}
            >
              Remove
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
          <span className="agent-section-label">Plan</span>
          <AgentTodo items={items} />
        </>
      )}
      {tab === "log" && <DecisionLog items={items} />}
      {tab === "job" && <BotJob bot={bot} bots={bots} />}
      {tab === "cards" && <BotCards bot={bot} />}
      {tab === "taught" && <BotLessons bot={bot} />}
      {tab === "recipes" && <BotRecipes bot={bot} />}
    </section>
  );
}

export function BotsPage({ botId }: { botId: string | undefined }) {
  const { workspace, connection } = useStore();
  const { go } = useNav();
  const bots = workspace?.bots ?? [];
  const selected = bots.find((b) => b.id === botId) ?? bots[0];
  return (
    <div className="canvas-inner bots-page">
      <div className="title-row">
        <div>
          <h1>Bots</h1>
          <p className="title-line">
            {!workspace
              ? connection.state === "connected"
                ? "Loading bots…"
                : "Connect to the cockpit service to see your bots."
              : bots.length === 0
                ? "Teammates that hold a job and work in your place: hand them cards, write to them from your phone as @handle, and follow what they do here."
                : `${bots.length} bot${bots.length === 1 ? "" : "s"}, ${bots.filter((b) => b.enabled).length} working on their own.`}
          </p>
        </div>
      </div>
      <AddBots onCreated={(id) => go({ page: "bots", botId: id })} />
      {bots.length > 0 && (
        <div className="bots-layout">
          <BotList bots={bots} selected={selected?.id} />
          {selected && <BotDetail key={selected.id} bot={selected} bots={bots} />}
        </div>
      )}
    </div>
  );
}
