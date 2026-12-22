/**
 * The Crew page's side (`CrewPage.tsx`): the conversation and the chosen bot, as two views of the right panel
 * (on a phone, the page's Conversation view). The conversation is every message the owner's agents wrote each
 * other, filtered to a pair when a line on the map is clicked, with what waits for the owner pinned above the
 * line to write in: the bots' questions and approvals with their buttons, and the messages Vidar holds (Let
 * through / Stop). The bot panel is the bot's face, model and state; Message, Give a goal, Sleep or Wake and
 * its quick settings; its goal with progress and plan, its last steps, what of it waits, its last messages, and
 * the rest of its setup folded (`BotMore`).
 */
import {
  type BotHours,
  type BotView,
  botRestsUntil,
  NIGHT_HOURS,
  OFFICE_HOURS,
  type TalkThread,
  type TodoItem,
  toolInputLine,
} from "@vidar/protocol";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { BotMore } from "./BotSetup.tsx";
import { clockTime, formatSpan } from "./botWork.ts";
import {
  type CrewAsk,
  type CrewEdge,
  type CrewMessage,
  type CrewModel,
  crewModel,
  ME,
  pairKey,
} from "./crewMap.ts";
import { filterPair, focusCard, hoverPair, selectBot, useCrew } from "./crewState.ts";
import { type ConversationRef, type TimelineItem, useTimeline } from "./DeviceAgentPanel.tsx";
import { botHue, Face, type FaceSize, type Mood } from "./Face.tsx";
import { GoalForm, GoalReview } from "./GoalCard.tsx";
import { AskBody } from "./Home.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import { ArrowUpIcon, CrewIcon, MoonIcon, PenIcon, SettingsIcon, SunIcon, TargetIcon } from "./icons.tsx";
import { offeredModels } from "./offeredModels.ts";
import { showPanelView } from "./panelViews.ts";
import { type Request, useStore } from "./store.tsx";
import { stopwatch, useAction, useNow } from "./ui.tsx";

/** The crew's views in the right panel. */
export const CREW_TALK = "crew/talk";
export const CREW_BOT = "crew/bot";

/** The crew's model, kept fresh as the workspace changes and as time makes lines stop being live. */
export function useCrewModel(): CrewModel | undefined {
  const { workspace } = useStore();
  const now = useNow(15_000);
  return useMemo(() => (workspace ? crewModel(workspace, now) : undefined), [workspace, now]);
}

/** How a bot reads on the map: its tone (colour) and a word or two. */
export type Tone = "work" | "wait" | "idle" | "sleep" | "err";

const TONE_MOOD: Record<Tone, Mood> = {
  work: "busy",
  wait: "waiting",
  idle: "awake",
  sleep: "asleep",
  err: "waiting",
};

export function botStatus(bot: BotView, model: CrewModel, now: number): { tone: Tone; word: string } {
  if (model.edges.some((edge) => edge.kind === "held" && edge.from === bot.id))
    return { tone: "wait", word: t("waiting for your OK") };
  if (bot.state === "waiting" || model.asks.some((ask) => ask.bot.id === bot.id))
    return { tone: "wait", word: t("waiting for you") };
  if (bot.state === "offline") return { tone: "err", word: t("box offline") };
  if (bot.state === "stuck") return { tone: "err", word: t("stuck") };
  if (bot.state === "retrying") return { tone: "err", word: t("trying again") };
  if (bot.turn || bot.state === "thinking" || bot.state === "acting")
    return { tone: "work", word: bot.turn?.plan?.current ?? t("working") };
  if (bot.state === "off") return { tone: "sleep", word: t("asleep") };
  if (bot.state === "paused") return { tone: "sleep", word: t("paused") };
  if (bot.state === "queued") return { tone: "idle", word: t("waiting its turn") };
  if (bot.state === "slowed") return { tone: "idle", word: t("slowed down") };
  if (botRestsUntil(bot.hours, new Date(now)) !== undefined) return { tone: "idle", word: t("off hours") };
  return { tone: "idle", word: t("idle") };
}

/** A bot's face in its colour and mood on the map, or the owner's round initial. */
export function NodeFace({
  id,
  model,
  size,
  now,
}: {
  id: string;
  model: CrewModel;
  size: FaceSize;
  now: number;
}) {
  const { workspace } = useStore();
  const bot = model.nodes.find((node) => node.id === id)?.bot;
  if (!bot)
    return (
      <span className="crew-me" data-size={size}>
        {t("You").slice(0, 1)}
      </span>
    );
  const { tone } = botStatus(bot, model, now);
  return (
    <Face
      hue={botHue(bot, workspace?.devices.list ?? [])}
      mood={bot.state === "offline" ? "offline" : TONE_MOOD[tone]}
      seed={bot.id}
      size={size}
    />
  );
}

/** The chosen bot's face for its panel tab, kept live. */
export function CrewBotTabFace({ botId }: { botId: string }) {
  const model = useCrewModel();
  const now = useNow(15_000);
  return model ? <NodeFace id={botId} model={model} size="xs" now={now} /> : null;
}

const nameOf = (id: string, model: CrewModel) =>
  id === ME ? t("You") : (model.nodes.find((node) => node.id === id)?.bot?.name ?? id);

/** "tech → engineer", each with their face. */
function Who({ from, to, model, now }: { from: string; to: string; model: CrewModel; now: number }) {
  return (
    <span className="crew-who">
      <NodeFace id={from} model={model} size="xs" now={now} />
      <b>{nameOf(from, model)}</b>
      <span className="crew-arrow">→</span>
      <NodeFace id={to} model={model} size="xs" now={now} />
      <b>{nameOf(to, model)}</b>
    </span>
  );
}

const STATE_TAG: Partial<Record<CrewMessage["message"]["state"], [string, string]>> = {
  pending: [msg("on its way"), ""],
  held: [msg("held"), "wait"],
  dropped: [msg("stopped"), "no"],
};

function MessageRow({ line, model, now }: { line: CrewMessage; model: CrewModel; now: number }) {
  const tag = STATE_TAG[line.message.state];
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hovering only lights the pair's line on the map.
    <div
      className="crew-msg"
      data-mine={line.from === ME || undefined}
      data-state={line.message.state}
      onMouseEnter={() => hoverPair(line.pair)}
      onMouseLeave={() => hoverPair(undefined)}
    >
      <time className="num">{clockTime(line.message.at)}</time>
      <div className="crew-msg-body">
        <div className="crew-msg-head">
          <Who from={line.from} to={line.to} model={model} now={now} />
          {tag && (
            <span className="crew-tag" data-tone={tag[1] || undefined}>
              {t(tag[0])}
            </span>
          )}
        </div>
        <div className="crew-msg-text">{line.message.text}</div>
      </div>
    </div>
  );
}

function dayLabel(iso: string, now: number): string {
  const day = new Date(iso).toDateString();
  if (day === new Date(now).toDateString()) return t("Today");
  if (day === new Date(now - 86_400_000).toDateString()) return t("Yesterday");
  return new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "long" });
}

/** How many messages the conversation shows at most, the latest. */
const SHOWN_MESSAGES = 150;

/** A held thread's card: who wrote to whom, what waits, Let through and Stop. */
function HeldCard({ thread, model, now }: { thread: TalkThread; model: CrewModel; now: number }) {
  const { request } = useStore();
  const edge = model.edges.find((e) => e.threads.includes(thread.key));
  const waiting = thread.messages.filter((m) => m.kind === "message" && m.state === "held");
  const first = waiting[0];
  const resume = useAction(() => request({ type: "talk_resume", thread: thread.key }));
  const drop = useAction(() => request({ type: "talk_drop", thread: thread.key }));
  const from = edge?.from ?? ME;
  const to = edge?.to ?? ME;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hovering only lights the pair's line on the map.
    <div
      className="crew-card"
      data-card={`talk:${thread.key}`}
      onMouseEnter={() => edge && hoverPair(edge.key)}
      onMouseLeave={() => hoverPair(undefined)}
    >
      <div className="crew-msg-head">
        <Who from={from} to={to} model={model} now={now} />
        <span className="crew-tag" data-tone="wait">
          {thread.held?.reason === "rate" ? t("too fast") : t("long without you")}
        </span>
      </div>
      <div className="crew-card-row">
        <div className="crew-card-text">
          {first?.text ?? t("Vidar holds this conversation.")}
          {waiting.length > 1 && (
            <span className="crew-more-count">
              {" "}
              {plural(waiting.length - 1, "+{count} more", "+{count} more")}
            </span>
          )}
        </div>
        <div className="crew-card-buttons">
          <button
            type="button"
            className="button button-small crew-warn"
            disabled={resume.busy || drop.busy}
            onClick={() => void resume.trigger()}
          >
            {t("Let through")}
          </button>
          <button
            type="button"
            className="button button-small button-secondary"
            disabled={resume.busy || drop.busy}
            onClick={() => void drop.trigger()}
          >
            {t("Stop")}
          </button>
        </div>
      </div>
      {(resume.error ?? drop.error) && (
        <span className="inline-error" role="alert">
          {resume.error ?? drop.error}
        </span>
      )}
    </div>
  );
}

const askKey = (ask: CrewAsk) =>
  `ask:${ask.bot.id}:${ask.kind === "question" ? ask.question.questionId : ask.approval.approvalId}`;

/** A bot's question or approval, answered in place (`AskBody`). */
function AskCard({ ask, model, now }: { ask: CrewAsk; model: CrewModel; now: number }) {
  const pair = pairKey(ask.bot.id, ME);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hovering only lights the pair's line on the map.
    <div
      className="crew-card"
      data-card={askKey(ask)}
      onMouseEnter={() => hoverPair(pair)}
      onMouseLeave={() => hoverPair(undefined)}
    >
      <div className="crew-msg-head">
        <Who from={ask.bot.id} to={ME} model={model} now={now} />
        <span className="crew-tag" data-tone="wait">
          {ask.kind === "question" ? t("question") : t("approval")}
        </span>
      </div>
      <div className="crew-ask">
        {ask.kind === "question" ? (
          <AskBody
            ask={{ source: "chat", item: ask.chat, kind: "question", question: ask.question }}
            who={ask.bot.name}
          />
        ) : (
          <AskBody
            ask={{ source: "chat", item: ask.chat, kind: "approval", approval: ask.approval }}
            who={ask.bot.name}
          />
        )}
      </div>
    </div>
  );
}

/** Scrolls a pinned card into view and flashes it when the map asks for it. */
function useFocusCard(root: RefObject<HTMLElement | null>): void {
  const { focus } = useCrew();
  useEffect(() => {
    if (!focus) return;
    const card = root.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(focus.key)}"]`);
    if (!card) return;
    card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    card.classList.remove("crew-flash");
    void card.offsetWidth;
    card.classList.add("crew-flash");
  }, [focus, root]);
}

/** The conversation: the filter, the messages by day, what waits for you, and the line to write in. */
export function CrewTalk() {
  const model = useCrewModel();
  const crew = useCrew();
  const now = useNow(30_000);
  const root = useRef<HTMLDivElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  useFocusCard(root);
  const edge = model?.edges.find((e) => e.key === crew.filter);
  const lines = useMemo(
    () =>
      (model?.messages ?? [])
        .filter((line) => !crew.filter || line.pair === crew.filter)
        .slice(-SHOWN_MESSAGES),
    [model, crew.filter],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new line or another filter scrolls to the latest.
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [lines.length, crew.filter]);
  if (!model) return null;
  const [a, b] = crew.filter?.split("|") ?? [];
  const asks = model.asks.filter((ask) => !crew.filter || pairKey(ask.bot.id, ME) === crew.filter);
  const held = model.held.filter((thread) => !edge || edge.threads.includes(thread.key));
  const waiting = asks.length + held.length;
  let day = "";
  return (
    <div className="crew-side" ref={root}>
      {crew.filter && a && b && (
        <div className="crew-filter">
          <NodeFace id={a} model={model} size="xs" now={now} />
          <b>{nameOf(a, model)}</b>
          <span className="crew-arrow">↔</span>
          <NodeFace id={b} model={model} size="xs" now={now} />
          <b>{nameOf(b, model)}</b>
          <span className="crew-filter-count">
            {plural(edge?.count ?? lines.length, "{count} message", "{count} messages")}
          </span>
          <button
            type="button"
            className="crew-filter-clear"
            aria-label={t("Show every message")}
            onClick={() => filterPair(undefined)}
          >
            ✕
          </button>
        </div>
      )}
      <div className="crew-feed" ref={feed}>
        {lines.length === 0 && <p className="crew-empty">{t("No message yet.")}</p>}
        {lines.map((line) => {
          const label = dayLabel(line.message.at, now);
          const head = label !== day;
          day = label;
          return (
            <div key={`${line.message.thread}:${line.message.id}`}>
              {head && <div className="crew-day">{label}</div>}
              <MessageRow line={line} model={model} now={now} />
            </div>
          );
        })}
      </div>
      {waiting > 0 && (
        <div className="crew-pinned">
          <div className="crew-pinned-head">
            <i className="crew-dot" />
            {t("Waiting for you")}
            <span className="num">{waiting}</span>
          </div>
          {asks.map((ask) => (
            <AskCard key={askKey(ask)} ask={ask} model={model} now={now} />
          ))}
          {held.map((thread) => (
            <HeldCard key={thread.key} thread={thread} model={model} now={now} />
          ))}
        </div>
      )}
      <CrewComposer model={model} edge={edge} />
    </div>
  );
}

/** A handle named with @ in the text. */
const MENTION = /(^|\s)@([a-z0-9][a-z0-9-]{0,31})\b/i;

/**
 * The line to write in, as the owner: to the chosen bot, into the filtered pair's thread, or to the bot the
 * text names with @.
 */
function CrewComposer({
  model,
  bot,
  edge,
  inputRef,
}: {
  model: CrewModel;
  bot?: BotView;
  edge?: CrewEdge | undefined;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const { request } = useStore();
  const [text, setText] = useState("");
  const [shake, setShake] = useState(0);
  const send = useAction(
    (params: Extract<Request, { type: "talk_send" }>) => request(params),
    () => setText(""),
  );
  const now = useNow(60_000);
  const bots = model.nodes.flatMap((node) => (node.bot ? [node.bot] : []));
  // A pair of two bots: the owner writes into their thread, to the one who wrote last.
  const pairBot = edge ? bots.find((b) => b.id === (edge.from === ME ? edge.to : edge.from)) : undefined;
  const target = bot ?? pairBot;
  const intoThread = !bot && edge && edge.from !== ME && edge.to !== ME ? edge.threads[0] : undefined;
  const submit = () => {
    const body = text.trim();
    if (!body) return;
    if (target) {
      void send.trigger({
        type: "talk_send",
        to: target.handle,
        text: body,
        ...(intoThread ? { thread: intoThread } : {}),
      });
      return;
    }
    const named = MENTION.exec(body);
    const to = named ? bots.find((b) => b.handle === named[2]?.toLowerCase()) : undefined;
    if (!to) {
      setShake((n) => n + 1);
      return;
    }
    void send.trigger({ type: "talk_send", to: to.handle, text: body.replace(MENTION, "$1").trim() || body });
  };
  return (
    <div className="crew-compose">
      <div className="composer crew-composer">
        <textarea
          key={shake}
          ref={inputRef}
          className="crew-input"
          data-shake={shake > 0 || undefined}
          rows={1}
          value={text}
          placeholder={
            target ? t("Write to {name}", { name: target.name }) : t("Write to the crew with @bot")
          }
          aria-label={target ? t("Write to {name}", { name: target.name }) : t("Write to the crew with @bot")}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="crew-compose-row">
          <span className="crew-to">
            {target ? (
              <>
                <NodeFace id={target.id} model={model} size="xs" now={now} />
                {target.name}
              </>
            ) : (
              <>
                <CrewIcon />
                {t("Crew")}
              </>
            )}
          </span>
          {send.error && (
            <span className="inline-error" role="alert">
              {send.error}
            </span>
          )}
          {shake > 0 && !target && <span className="crew-hint">{t("Name a bot with @ first.")}</span>}
          <button
            type="button"
            className="crew-send"
            aria-label={t("Send")}
            disabled={send.busy || !text.trim()}
            onClick={submit}
          >
            <ArrowUpIcon />
          </button>
        </div>
      </div>
    </div>
  );
}

/** A choice of a few as segments, of many as a list. */
function Choice({
  label,
  value,
  options,
  onChange,
  busy,
}: {
  label: string;
  value: string;
  options: readonly (readonly [string, string, string?])[];
  onChange: (value: string) => void;
  busy: boolean;
}) {
  if (options.length > 3)
    return (
      <select
        className="crew-select"
        aria-label={label}
        value={value}
        disabled={busy}
        onChange={(event) => onChange(event.target.value)}
      >
        {!options.some(([id]) => id === value) && <option value={value}>{value}</option>}
        {options.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    );
  return (
    <fieldset className="crew-seg" aria-label={label}>
      {options.map(([id, name, hint]) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === value}
          title={hint}
          disabled={busy}
          onClick={() => id !== value && onChange(id)}
        >
          {name}
        </button>
      ))}
    </fieldset>
  );
}

/** The bot's quick settings: model, account, working hours, and whether boxes and mail ask first. */
function QuickSettings({ bot }: { bot: BotView }) {
  const { request, models, workspace } = useStore();
  const set = useAction((change: Omit<Extract<Request, { type: "bot_set" }>, "type" | "botId">) =>
    request({ type: "bot_set", botId: bot.id, ...change }),
  );
  const providerOf = (ref: string) => models.find((m) => m.ref === ref)?.provider ?? ref.split("/")[0];
  const provider = providerOf(bot.model);
  const accounts = workspace?.accounts.filter((a) => a.provider === provider) ?? [];
  const hours: readonly (readonly [BotHours, string, string?])[] = [
    ["always", t("Always")],
    ["office", t("Office hours"), t("Weekdays {from}:00–{to}:00", OFFICE_HOURS)],
    ["night", t("At night"), t("{from}:00–{to}:00", NIGHT_HOURS)],
  ];
  return (
    <div className="crew-sets">
      <span>{t("Model")}</span>
      <Choice
        label={t("Model")}
        value={bot.model}
        busy={set.busy}
        options={offeredModels(models, bot.model).map((m) => [m.ref, m.name] as const)}
        // Another provider's model leaves this provider's account: back to the rotation.
        onChange={(model) =>
          void set.trigger({ model, ...(providerOf(model) !== provider ? { accountId: "" } : {}) })
        }
      />
      <span>{t("Account")}</span>
      <Choice
        label={t("Account")}
        value={bot.accountId ?? ""}
        busy={set.busy}
        options={[["", t("Rotation")], ...accounts.map((a) => [a.id, a.label] as const)]}
        onChange={(accountId) => void set.trigger({ accountId })}
      />
      <span>{t("Works")}</span>
      <Choice
        label={t("Works")}
        value={bot.hours ?? "always"}
        busy={set.busy}
        options={hours}
        onChange={(value) => void set.trigger({ hours: value as BotHours })}
      />
      <span>{t("Boxes, mail")}</span>
      <Choice
        label={t("Boxes, mail")}
        value={bot.askFirst ? "ask" : "own"}
        busy={set.busy}
        options={[
          ["ask", t("Ask"), t("Box commands and mail changes wait for your approval")],
          ["own", t("Without asking"), t("It sends mail only with your approval either way")],
        ]}
        onChange={(value) => void set.trigger({ askFirst: value === "ask" })}
      />
      {set.error && (
        <span className="inline-error crew-sets-error" role="alert">
          {set.error}
        </span>
      )}
    </div>
  );
}

/** A tool call of the bot, live or from its history. */
interface Step {
  key: string;
  name: string;
  input: string;
  at: string;
  ok?: boolean;
  ms?: number;
}

/** The last three tool calls in a conversation's history, with how each ended. */
function lastSteps(items: readonly TimelineItem[]): Step[] {
  const results = new Map<string, boolean>();
  const steps: Step[] = [];
  for (const item of items) {
    const event = item.event;
    if (event?.kind === "tool_result") results.set(event.callId, event.ok);
    else if (event?.kind === "tool_call")
      steps.push({ key: event.callId, name: event.name, input: toolInputLine(event.input), at: item.at });
  }
  return steps.slice(-3).map((step) => {
    const ok = results.get(step.key);
    return ok === undefined ? step : { ...step, ok };
  });
}

function StepLine({ step, now }: { step: Step; now: number }) {
  const running = step.ok === undefined;
  return (
    <div className="crew-step" data-running={running || undefined}>
      {running ? (
        <i className="crew-pulse" />
      ) : (
        <span className="crew-ok" data-failed={!step.ok || undefined}>
          {step.ok ? "✓" : "✕"}
        </span>
      )}
      <b>{step.name}</b>
      <span className="crew-step-input" title={step.input}>
        {step.input}
      </span>
      <span className="crew-step-end num">
        {running
          ? stopwatch(now - Date.parse(step.at))
          : step.ms !== undefined
            ? formatSpan(step.ms)
            : clockTime(step.at)}
      </span>
    </div>
  );
}

const PLAN_MARK: Record<TodoItem["status"], string> = {
  done: "done",
  in_progress: "now",
  pending: "todo",
  dropped: "dropped",
  untried: "todo",
};

/** The chosen bot. */
export function CrewBot({ botId }: { botId: string }) {
  const model = useCrewModel();
  const { workspace, request, models } = useStore();
  const now = useNow(1_000);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [goalOpen, setGoalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useFocusCard(root);
  const bot = workspace?.bots.find((b) => b.id === botId);
  const target = useMemo<ConversationRef | undefined>(
    () => (bot?.chatId ? { kind: "chat", id: bot.chatId } : undefined),
    [bot?.chatId],
  );
  const items = useTimeline(target);
  const set = useAction((change: Omit<Extract<Request, { type: "bot_set" }>, "type" | "botId">) =>
    request({ type: "bot_set", botId, ...change }),
  );
  const retry = useAction(() => request({ type: "bot_retry", botId }));
  if (!model || !bot || !workspace) return null;
  const status = botStatus(bot, model, now);
  const chat = bot.chatId ? workspace.chats.find((c) => c.id === bot.chatId) : undefined;
  const sleeping = !bot.enabled || bot.paused;
  const todo = items.findLast((item) => item.event?.kind === "todo")?.event;
  const plan = todo?.kind === "todo" ? todo.items.filter((item) => item.status !== "dropped") : [];
  const progress = bot.turn?.plan?.total
    ? bot.turn.plan
    : plan.length > 0
      ? { done: plan.filter((item) => item.status === "done").length, total: plan.length }
      : undefined;
  const steps: Step[] = chat?.turn?.steps.length
    ? chat.turn.steps.map((step) => ({ ...step, key: step.at + step.name }))
    : lastSteps(items);
  const asks = model.asks.filter((ask) => ask.bot.id === bot.id);
  const held = model.held.filter((thread) =>
    model.edges.some(
      (edge) => edge.threads.includes(thread.key) && (edge.from === bot.id || edge.to === bot.id),
    ),
  );
  const mine = model.messages.filter((line) => line.from === bot.id || line.to === bot.id);
  const account = workspace.accounts.find((a) => a.id === bot.accountId)?.label ?? t("rotation");
  const modelName = models.find((m) => m.ref === bot.model)?.name ?? bot.model.split("/").slice(1).join("/");
  return (
    <div className="crew-side" ref={root}>
      <div className="crew-bot">
        <div className="crew-bot-head">
          <NodeFace id={bot.id} model={model} size="large" now={now} />
          <div className="crew-bot-name">
            <b>{bot.name}</b>
            <span>
              {modelName} · {account}
            </span>
          </div>
          <span className="crew-pill num" data-tone={status.tone}>
            {status.tone !== "sleep" && status.tone !== "idle" && <i className="crew-dot" />}
            {status.tone === "work" && bot.turn
              ? stopwatch(now - Date.parse(bot.turn.startedAt))
              : status.word}
          </span>
        </div>
        <div className="crew-acts">
          {sleeping && (
            <button
              type="button"
              className="button button-small button-primary"
              disabled={set.busy}
              onClick={() => void set.trigger({ enabled: true, paused: false })}
            >
              <SunIcon />
              {t("Wake")}
            </button>
          )}
          <button
            type="button"
            className="button button-small button-secondary"
            onClick={() => input.current?.focus()}
          >
            <PenIcon />
            {t("Message")}
          </button>
          <button
            type="button"
            className="button button-small button-secondary"
            aria-pressed={goalOpen}
            onClick={() => setGoalOpen((open) => !open)}
          >
            <TargetIcon />
            {t("Give a goal")}
          </button>
          {!sleeping && (
            <button
              type="button"
              className="button button-small button-secondary"
              disabled={set.busy}
              onClick={() => void set.trigger({ enabled: false })}
            >
              <MoonIcon />
              {t("Put to sleep")}
            </button>
          )}
          <button
            type="button"
            className="crew-gear"
            aria-label={t("Settings")}
            aria-pressed={settingsOpen}
            onClick={() => setSettingsOpen((open) => !open)}
          >
            <SettingsIcon />
          </button>
        </div>
        {set.error && (
          <span className="inline-error" role="alert">
            {set.error}
          </span>
        )}
        {goalOpen && (
          <GoalForm
            busy={set.busy}
            submitLabel={t("Give")}
            placeholder={t("A goal for {name}", { name: bot.name })}
            onStart={(start) => set.trigger(start).then(() => setGoalOpen(false))}
            onCancel={() => setGoalOpen(false)}
          />
        )}
        {settingsOpen && <QuickSettings bot={bot} />}
        {bot.goal ? (
          <div className="crew-goal" data-state={bot.goalState}>
            <div className="crew-goal-head">
              <TargetIcon />
              <b title={bot.goal}>{bot.goal}</b>
              {bot.goalCriteria?.length ? (
                <span className="crew-ref">
                  {plural(bot.goalCriteria.length, "{count} criterion", "{count} criteria")}
                </span>
              ) : null}
            </div>
            {progress && progress.total > 0 && bot.goalState !== "done" && (
              <div className="crew-prog num">
                <span className="crew-bar">
                  <i style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
                </span>
                {progress.done}/{progress.total}
              </div>
            )}
            {plan.length > 0 && bot.goalState !== "done" && (
              <ol className="crew-plan">
                {plan.map((item, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a plan is replaced whole; positions are its identity.
                  <li key={index} data-mark={PLAN_MARK[item.status]}>
                    <i>{item.status === "done" ? "✓" : ""}</i>
                    {item.text}
                  </li>
                ))}
              </ol>
            )}
            {(bot.goalState === "review" || bot.goalState === "stuck") && (
              <GoalReview botId={bot.id} goal={bot} />
            )}
          </div>
        ) : (
          <div className="crew-goal" data-none="">
            <TargetIcon />
            {t("No goal")}
          </div>
        )}
        {bot.failure && (
          <div className="crew-failure">
            <span>{bot.failure.message}</span>
            <button
              type="button"
              className="button button-small button-primary"
              disabled={retry.busy}
              onClick={() => void retry.trigger()}
            >
              {t("Retry now")}
            </button>
          </div>
        )}
        {steps.length > 0 && (
          <Block label={t("Last steps")}>
            {steps.map((step) => (
              <StepLine key={step.key} step={step} now={now} />
            ))}
          </Block>
        )}
        {asks.length + held.length > 0 && (
          <Block label={t("Waiting for you")} tone="wait">
            {asks.map((ask) => (
              <AskCard key={askKey(ask)} ask={ask} model={model} now={now} />
            ))}
            {held.map((thread) => (
              <HeldCard key={thread.key} thread={thread} model={model} now={now} />
            ))}
          </Block>
        )}
        {mine.length > 0 && (
          <Block
            label={t("Talk")}
            more={
              <button
                type="button"
                className="crew-link"
                onClick={() => {
                  filterPair((mine.at(-1) as CrewMessage).pair);
                  showPanelView(CREW_TALK);
                }}
              >
                {t("All")}
              </button>
            }
          >
            <div className="crew-mini">
              {mine.slice(-3).map((line) => (
                <MessageRow
                  key={`${line.message.thread}:${line.message.id}`}
                  line={line}
                  model={model}
                  now={now}
                />
              ))}
            </div>
          </Block>
        )}
        <details className="crew-more">
          <summary>{t("More")}</summary>
          <BotMore
            bot={bot}
            bots={workspace.bots}
            onRemoved={() => {
              selectBot(undefined);
              showPanelView(CREW_TALK);
            }}
          />
        </details>
      </div>
      <CrewComposer model={model} bot={bot} inputRef={input} />
    </div>
  );
}

function Block({
  label,
  tone,
  more,
  children,
}: {
  label: string;
  tone?: "wait";
  more?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="crew-block">
      <div className="crew-block-head" data-tone={tone}>
        {label}
        {more}
      </div>
      {children}
    </section>
  );
}

/** Opens the pinned card of a held line or of a bot's question. */
export function openCard(key: string): void {
  focusCard(key);
  showPanelView(CREW_TALK);
}

/** The pinned card a line's badge opens. */
export function cardOf(edge: CrewEdge, model: CrewModel): string | undefined {
  if (edge.kind === "held") return edge.threads[0] ? `talk:${edge.threads[0]}` : undefined;
  if (edge.kind !== "ask") return undefined;
  const ask = model.asks.find((a) => a.bot.id === edge.from);
  return ask ? askKey(ask) : undefined;
}
