/**
 * Home (ADR 0045): where the app starts, as cards in three lanes (`HomeCards`). Waiting for you: what a
 * conversation's agent asks with its buttons in place (approvals, questions, Jira comment drafts), goals in
 * review, held agent conversations, stopped bots, open incidents, box faults, budgets, a downloaded update.
 * Working: each conversation whose agent works now, with its live thinking, its last steps and its plan.
 * Done: those that answered lately. The side panel shows compact cards; the Home page the full board, with
 * the owner's day in one line folded over its flow.
 */
import {
  type BotView,
  type BudgetView,
  type ChatSummary,
  type DeviceSummary,
  type Incident,
  isBusy,
  type LiveTurn,
  type PaneView,
  type PendingApproval,
  type PendingQuestion,
  type RunSummary,
  type TalkThread,
  type TurnStep,
  type WorkspaceState,
} from "@vidar/protocol";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { ApprovalButtons } from "./ApprovalButtons.tsx";
import { clockTime, formatSpan } from "./botWork.ts";
import { DayFlow, dayLine, dayOf } from "./DayFlow.tsx";
import { faultTitle } from "./DeviceFaults.tsx";
import { deviceHue } from "./DeviceIdentity.tsx";
import { botHue, boxState, Face } from "./Face.tsx";
import { formatDuration } from "./format.ts";
import { msg, plural, t } from "./i18n.tsx";
import { ArrowUpIcon } from "./icons.tsx";
import { useNav } from "./nav.tsx";
import { budgetScopeLabel, money } from "./SpendPage.tsx";
import { type Request, useStore, useStream } from "./store.tsx";
import { useRestartToUpdate } from "./UpdatePrompt.tsx";
import { UsageBars } from "./UsageBars.tsx";
import { useAction, useNow } from "./ui.tsx";
import { type UpdateState, useUpdate } from "./updater.ts";

type Source = { source: "run"; item: RunSummary } | { source: "chat"; item: ChatSummary };

/** One thing that waits for you; Home draws each kind with its own buttons. */
export type Waiting =
  | (Source & { kind: "approval"; approval: PendingApproval })
  | (Source & { kind: "question"; question: PendingQuestion })
  | { kind: "goal"; bot: BotView }
  | { kind: "talk"; thread: TalkThread }
  | { kind: "stuck"; bot: BotView }
  | { kind: "incident"; incident: Incident }
  | { kind: "fault"; device: DeviceSummary }
  | { kind: "budget"; budget: BudgetView }
  | { kind: "update"; version: string };

const waitingKey = (item: Waiting): string => {
  switch (item.kind) {
    case "approval":
      return `approval:${item.item.id}:${item.approval.approvalId}`;
    case "question":
      return `question:${item.item.id}:${item.question.questionId}`;
    case "goal":
    case "stuck":
      return `${item.kind}:${item.bot.id}`;
    case "talk":
      return `talk:${item.thread.key}`;
    case "incident":
      return `incident:${item.incident.id}`;
    case "fault":
      return `fault:${item.device.id}`;
    case "budget":
      return `budget:${item.budget.budget.id}`;
    case "update":
      return "update";
  }
};

/**
 * Everything that waits for you, the loudest first: what an agent asks (you may answer only your own
 * conversations, the owner any), goals in review, held conversations, stopped bots, the field, money and
 * the app. The status bar, the sidebar and the window title count it.
 */
export function waitingFor(workspace: WorkspaceState | undefined, update: UpdateState): Waiting[] {
  if (!workspace) return [];
  const me = workspace.team.me;
  const mine = (ownerUserId: string) => me.role === "owner" || ownerUserId === me.userId;
  const sources: Source[] = [
    ...workspace.runs
      .filter((run) => mine(run.ownerUserId))
      .map((item) => ({ source: "run" as const, item })),
    ...workspace.chats
      .filter((chat) => mine(chat.ownerUserId))
      .map((item) => ({ source: "chat" as const, item })),
  ];
  const asks: Waiting[] = sources.flatMap((from) => [
    ...from.item.pendingApprovals.map((approval) => ({ ...from, kind: "approval" as const, approval })),
    ...from.item.pendingQuestions.map((question) => ({ ...from, kind: "question" as const, question })),
  ]);
  const bots = workspace.bots;
  return [
    ...asks,
    ...bots.filter((bot) => bot.goalState === "review").map((bot) => ({ kind: "goal" as const, bot })),
    ...workspace.talk.threads
      .filter((thread) => thread.held)
      .map((thread) => ({ kind: "talk" as const, thread })),
    ...bots.filter((bot) => bot.state === "stuck").map((bot) => ({ kind: "stuck" as const, bot })),
    ...workspace.field.incidents
      .filter((incident) => incident.status !== "resolved")
      .map((incident) => ({ kind: "incident" as const, incident })),
    ...workspace.devices.list
      .filter((device) => (device.info?.faults?.length ?? 0) > 0)
      .map((device) => ({ kind: "fault" as const, device })),
    ...workspace.budgets
      .filter((budget) => budget.state !== "ok")
      .map((budget) => ({ kind: "budget" as const, budget })),
    ...(update.phase === "ready" ? [{ kind: "update" as const, version: update.version }] : []),
  ];
}

/** How many things wait for you, for the badges and the window title. */
export function useWaitingCount(): number {
  const { workspace } = useStore();
  const update = useUpdate();
  return waitingFor(workspace, update).length;
}

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean) ?? "";

/** The rest of a text after its first line, as one line. */
const afterFirstLine = (text: string) => {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.slice(1).join(" ");
};

/** A `jira_comment` approval's issue and text ("Comment on ABC-1:\n\nText"). */
const JIRA_DRAFT = /^Comment on ([A-Z][A-Z0-9]*-\d+):\s*([\s\S]*)$/;

/** How long a finished conversation stays in the Done lane. */
const DONE_FOR_MS = 12 * 3_600_000;
/** How many finished conversations each variant shows, the latest first. */
const DONE_SHOWN: Record<HomeVariant, number> = { panel: 3, board: 8 };

/** The side panel's compact cards, or the full board on the Home page. */
export type HomeVariant = "panel" | "board";

type Conversation = Source;
type Ask = Extract<Waiting, { kind: "approval" | "question" }>;
type Other = Exclude<Waiting, Ask>;

/** A card in the waiting lane: a conversation with what it asks, or one of the other things that wait. */
type WaitingCard = { kind: "asks"; conversation: Conversation; asks: Ask[] } | { kind: "other"; item: Other };

interface Lanes {
  waiting: WaitingCard[];
  working: Conversation[];
  done: Conversation[];
}

const conversationKey = ({ source, item }: Conversation) => `${source}:${item.id}`;

const isAsk = (item: Waiting): item is Ask => item.kind === "approval" || item.kind === "question";

const working = ({ source, item }: Conversation) =>
  source === "run" ? isBusy(item.status) : item.status !== "idle";

/**
 * Home's three lanes: what waits for you (a conversation's asks gathered on one card, then the other kinds),
 * the conversations whose agent works now, and those that answered lately.
 */
function lanesOf(
  workspace: WorkspaceState,
  waiting: readonly Waiting[],
  variant: HomeVariant,
  now: number,
): Lanes {
  const cards: WaitingCard[] = [];
  const asking = new Map<string, Ask[]>();
  for (const item of waiting) {
    if (!isAsk(item)) {
      cards.push({ kind: "other", item });
      continue;
    }
    const key = conversationKey(item);
    const asks = asking.get(key);
    if (asks) asks.push(item);
    else {
      const gathered = [item];
      asking.set(key, gathered);
      cards.push({
        kind: "asks",
        conversation: { source: item.source, item: item.item } as Conversation,
        asks: gathered,
      });
    }
  }
  const me = workspace.team.me;
  const mine = (ownerUserId: string) => me.role === "owner" || ownerUserId === me.userId;
  const conversations: Conversation[] = [
    ...workspace.chats
      .filter((chat) => mine(chat.ownerUserId))
      .map((item) => ({ source: "chat" as const, item })),
    ...workspace.runs
      .filter((run) => mine(run.ownerUserId))
      .map((item) => ({ source: "run" as const, item })),
  ].filter((conversation) => !asking.has(conversationKey(conversation)));
  const answeredAt = ({ item }: Conversation) => Date.parse(item.lastAnswer?.at ?? "") || 0;
  return {
    waiting: cards,
    working: conversations
      .filter(working)
      .sort((a, b) => Date.parse(b.item.updatedAt) - Date.parse(a.item.updatedAt)),
    done: conversations
      .filter((conversation) => !working(conversation) && now - answeredAt(conversation) < DONE_FOR_MS)
      .sort((a, b) => answeredAt(b) - answeredAt(a))
      .slice(0, DONE_SHOWN[variant]),
  };
}

/** Who a conversation is on its card: its bot or box by name and colour, else the conversation itself. */
interface Who {
  name: string;
  /** What the conversation is about, under the name. */
  about: string;
  hue?: number;
}

function whoOf({ source, item }: Conversation, workspace: WorkspaceState): Who {
  const devices = workspace.devices.list;
  if (source === "chat") {
    const bot = workspace.bots.find((b) => b.chatId === item.id);
    if (bot) return { name: bot.name, about: item.title, hue: botHue(bot, devices) };
    const device = devices.find((d) => d.chatId === item.id);
    if (device) return { name: device.label, about: item.title, hue: deviceHue(devices, device.id) };
    return { name: item.title, about: item.model.split("/").slice(1).join("/") || item.model };
  }
  return { name: item.title, about: item.model ?? item.engine };
}

/** "0:42", "12:05", "1:02:09": a turn's time so far, ticking. */
function stopwatch(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(seconds % 60)}` : `${m}:${pad(seconds % 60)}`;
}

type Lane = "wait" | "work" | "done";

function Pill({ lane, children }: { lane: Lane; children: ReactNode }) {
  return (
    <span className="hc-pill num" data-lane={lane}>
      {lane === "done" ? <span>✓</span> : <i className="hc-dot" />}
      {children}
    </span>
  );
}

/** A card's head: face, name, what it is about and its time; a click opens where it lives. */
function CardHead({
  face,
  name,
  about,
  pill,
  open,
}: {
  face: ReactNode;
  name: string;
  about?: string;
  pill?: ReactNode;
  open?: PaneView;
}) {
  const nav = useNav();
  const body = (
    <>
      {face}
      <span className="hc-who">
        <b title={name}>{name}</b>
        {about && <span title={about}>{about}</span>}
      </span>
      {pill}
    </>
  );
  return open ? (
    <button type="button" className="hc-head" onClick={(event) => nav.open(open, event)}>
      {body}
    </button>
  ) : (
    <div className="hc-head">{body}</div>
  );
}

/** A button that sends one request and shows the service's refusal beside the card's buttons. */
function ActionButton({ label, send, primary }: { label: string; send: () => Request; primary?: boolean }) {
  const { request } = useStore();
  const action = useAction(() => request(send()));
  return (
    <>
      <button
        type="button"
        className={`button button-small ${primary ? "button-primary" : "button-secondary"}`}
        disabled={action.busy}
        onClick={() => void action.trigger()}
      >
        {label}
      </button>
      {action.error && (
        <span className="inline-error" role="alert">
          {action.error}
        </span>
      )}
    </>
  );
}

function OpenButton({ label, view }: { label: string; view: PaneView }) {
  const nav = useNav();
  return (
    <button type="button" className="button button-small button-secondary" onClick={(e) => nav.open(view, e)}>
      {label}
    </button>
  );
}

/** A question's options as buttons, and a line of your own words when it takes them. */
function QuestionAnswer({
  answer,
  question,
}: {
  answer: (text: string) => Request;
  question: PendingQuestion;
}) {
  const { request } = useStore();
  const [text, setText] = useState("");
  const send = useAction((reply: string) => request(answer(reply)));
  return (
    <form
      className="hc-buttons"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) void send.trigger(text.trim());
      }}
    >
      {question.options.slice(0, 4).map((option) => (
        <button
          key={option}
          type="button"
          className="button button-small button-secondary"
          disabled={send.busy}
          onClick={() => void send.trigger(option)}
        >
          {option}
        </button>
      ))}
      {question.allowText && (
        <input
          className="hc-answer-input"
          value={text}
          placeholder={t("Your answer")}
          aria-label={t("Your answer")}
          disabled={send.busy}
          onChange={(event) => setText(event.target.value)}
        />
      )}
      {send.error && (
        <span className="inline-error" role="alert">
          {send.error}
        </span>
      )}
    </form>
  );
}

/**
 * What a conversation asks: a line of context (the ask's own, else `fallback`), the question in bold, and its
 * answers in place.
 */
function AskBody({ ask, who, fallback }: { ask: Ask; who: string; fallback?: string }) {
  const id = ask.item.id;
  if (ask.kind === "question") {
    const { question } = ask;
    const answer = (text: string): Request =>
      ask.source === "run"
        ? { type: "run_reply_question", runId: id, questionId: question.questionId, answer: text }
        : { type: "chat_reply_question", chatId: id, questionId: question.questionId, answer: text };
    const detail = afterFirstLine(question.question) || fallback;
    return (
      <>
        {detail && <div className="hc-context">{detail}</div>}
        <div className="hc-question">{firstLine(question.question)}</div>
        <QuestionAnswer question={question} answer={answer} />
      </>
    );
  }
  const { approval } = ask;
  const answer = (allow: boolean): Request =>
    ask.source === "run"
      ? { type: "run_answer", runId: id, approvalId: approval.approvalId, allow }
      : { type: "chat_answer", chatId: id, approvalId: approval.approvalId, allow };
  const draft = approval.tool === "jira_comment" ? JIRA_DRAFT.exec(approval.summary) : null;
  const detail = draft
    ? (draft[2] ?? "").replace(/\s+/g, " ").trim()
    : afterFirstLine(approval.summary) || fallback || approval.tool;
  return (
    <>
      {detail && <div className="hc-context">{detail}</div>}
      <div className="hc-question">
        {draft
          ? t("{who} wants to comment on {key}", { who, key: draft[1] ?? "" })
          : firstLine(approval.summary)}
      </div>
      <div className="hc-buttons">
        <ApprovalButtons
          answer={answer}
          {...(draft ? { labels: { allow: t("Send"), deny: t("Deny") } } : {})}
        />
      </div>
    </>
  );
}

/** The turn's last tool calls: done with a ✓ (✕ when it failed) and its time, the running one pulsing. */
function Steps({ steps, now }: { steps: readonly TurnStep[]; now: number }) {
  return steps.map((step) => {
    const running = step.ok === undefined;
    return (
      <div key={step.at + step.name} className="hc-line" data-running={running || undefined}>
        {running ? (
          <i className="hc-pulse" />
        ) : (
          <span className="hc-ok" data-failed={!step.ok || undefined}>
            {step.ok ? "✓" : "✕"}
          </span>
        )}
        <b>{step.name}</b>
        <span className="hc-input" title={step.input}>
          {step.input}
        </span>
        <span className="hc-end num">
          {running ? stopwatch(now - Date.parse(step.at)) : formatSpan(step.ms ?? 0)}
        </span>
      </div>
    );
  });
}

/** The end of a live text, as much as two lines hold. */
const tail = (text: string, chars: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= chars ? flat : `…${flat.slice(-chars)}`;
};

/** When the model call that streams now began: after the last tool call ended, else when the turn began. */
function callStart(turn: LiveTurn): number {
  const last = turn.steps.at(-1);
  if (!last) return Date.parse(turn.startedAt);
  return Date.parse(last.at) + (last.ms ?? 0);
}

/** The plan as a thin bar, with "Plan 3/5" on the board. */
function PlanBar({ turn, label }: { turn: LiveTurn; label: boolean }) {
  const plan = turn.plan;
  if (!plan || plan.total === 0) return null;
  const width = `${Math.round((plan.done / plan.total) * 100)}%`;
  const bar = (
    <span className="hc-bar">
      <i style={{ width }} />
    </span>
  );
  if (!label) return bar;
  return (
    <div className="hc-plan" title={plan.current}>
      {bar}
      <span className="num">{t("Plan {done}/{total}", { done: plan.done, total: plan.total })}</span>
    </div>
  );
}

/** A line to the conversation's agent from its card; it goes like one written in the conversation. */
function MiniInput({ conversation, name }: { conversation: Conversation; name: string }) {
  const { request } = useStore();
  const [text, setText] = useState("");
  const send = useAction(
    (message: string) =>
      request(
        conversation.source === "run"
          ? { type: "run_send", runId: conversation.item.id, text: message }
          : { type: "chat_send", chatId: conversation.item.id, text: message },
      ),
    () => setText(""),
  );
  const label = t("Message {name}", { name });
  return (
    <form
      className="hc-mini"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) void send.trigger(text.trim());
      }}
    >
      <input
        value={text}
        placeholder={label}
        aria-label={label}
        disabled={send.busy}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="hc-send" disabled={send.busy || !text.trim()} title={t("Send")}>
        <ArrowUpIcon />
      </button>
      {send.error && (
        <span className="inline-error" role="alert">
          {send.error}
        </span>
      )}
    </form>
  );
}

/** A conversation's card in any lane: compact in the side panel, full on the board. */
function ConversationCard({
  conversation,
  asks = [],
  lane,
  variant,
  workspace,
  now,
}: {
  conversation: Conversation;
  asks?: readonly Ask[];
  lane: Lane;
  variant: HomeVariant;
  workspace: WorkspaceState;
  now: number;
}) {
  const stream = useStream(lane === "work" ? conversationKey(conversation) : undefined);
  const { item } = conversation;
  const who = whoOf(conversation, workspace);
  const open: PaneView =
    conversation.source === "run" ? { page: "run", runId: item.id } : { page: "chat", chatId: item.id };
  const board = variant === "board";
  const face = (
    <Face
      hue={who.hue}
      mood={lane === "wait" ? "waiting" : lane === "work" ? "busy" : "awake"}
      size={board ? "medium" : "small"}
    />
  );
  const turn = item.turn;
  const answered = item.lastAnswer;
  // What the agent said in this turn, before it asked.
  const saidNow =
    turn && answered && Date.parse(answered.at) >= Date.parse(turn.startedAt) ? answered.text : undefined;

  if (lane === "done" && !board)
    return (
      <section className="hc-card" data-lane="done" data-one="">
        <CardHead
          face={face}
          name={who.name}
          about={answered?.text}
          pill={answered && <span className="hc-time num">{clockTime(answered.at)}</span>}
          open={open}
        />
      </section>
    );

  const pill =
    lane === "wait" ? (
      <Pill lane="wait">{formatDuration(now - Date.parse(item.updatedAt))}</Pill>
    ) : lane === "work" ? (
      <Pill lane="work">{stopwatch(now - Date.parse(turn?.startedAt ?? item.updatedAt))}</Pill>
    ) : (
      <Pill lane="done">{answered ? clockTime(answered.at) : ""}</Pill>
    );

  // What the agent thinks or writes now: only what streamed since its last tool call ended.
  const since = turn ? callStart(turn) : Date.parse(item.updatedAt);
  const fresh = stream?.at !== undefined && stream.at >= since;
  const running = turn?.steps.at(-1)?.ok === undefined ? turn?.steps.at(-1) : undefined;
  const thinking = fresh && !running && stream?.thinking ? stream.thinking : undefined;
  const writing = fresh && !running && stream?.text ? stream.text : undefined;

  let body: ReactNode;
  if (lane === "wait") {
    body = (
      <>
        {/* The call that waits is the question itself: only the finished ones lead to it. */}
        {board && turn && <Steps steps={turn.steps.filter((step) => step.ok !== undefined)} now={now} />}
        {board && saidNow && <div className="hc-say">{saidNow}</div>}
        {asks.map((ask, index) => (
          <AskBody
            key={waitingKey(ask)}
            ask={ask}
            who={who.name}
            {...(!board && index === 0 && saidNow ? { fallback: saidNow } : {})}
          />
        ))}
      </>
    );
  } else if (lane === "work" && !board) {
    body = (
      <>
        {running ? (
          <div className="hc-line" data-running="">
            <i className="hc-pulse" />
            <b>{running.name}</b>
            <span className="hc-input">{running.input}</span>
            <span className="hc-end num">{stopwatch(now - Date.parse(running.at))}</span>
          </div>
        ) : (
          <div className="hc-line" data-thinking="">
            <i className="hc-spin" />
            <span className="hc-input">
              {thinking
                ? tail(thinking, 120)
                : writing
                  ? tail(writing, 120)
                  : (turn?.doing ?? t("Thinking…"))}
            </span>
            <span className="hc-end num">{stopwatch(now - since)}</span>
          </div>
        )}
        {turn && <PlanBar turn={turn} label={false} />}
      </>
    );
  } else if (lane === "work") {
    body = (
      <>
        {!running && (
          <div className="hc-think">
            <div className="hc-think-head">
              <i className="hc-spin" />
              <span className="hc-shimmer">{writing && !thinking ? t("Writing…") : t("Thinking…")}</span>
              <span className="hc-meta num">{stopwatch(now - since)}</span>
            </div>
            {thinking && <div className="hc-think-text">{tail(thinking, 280)}</div>}
          </div>
        )}
        {turn && <Steps steps={turn.steps} now={now} />}
        {writing && (
          <div className="hc-say">
            {tail(writing, 200)}
            <span className="hc-caret" />
          </div>
        )}
        {turn && <PlanBar turn={turn} label />}
      </>
    );
  } else {
    body = answered && <div className="hc-say">{answered.text}</div>;
  }

  return (
    <section className="hc-card" data-lane={lane}>
      <CardHead face={face} name={who.name} about={who.about} pill={pill} open={open} />
      <div className="hc-body">{body}</div>
      {board && <MiniInput conversation={conversation} name={who.name} />}
    </section>
  );
}

/** One of the things that wait besides a conversation's asks, as a card with its buttons in place. */
function OtherCard({
  item,
  workspace,
  variant,
}: {
  item: Other;
  workspace: WorkspaceState;
  variant: HomeVariant;
}) {
  const restart = useRestartToUpdate();
  const devices = workspace.devices.list;
  const bots = workspace.bots;
  const size = variant === "board" ? "medium" : "small";
  const botFace = (bot: BotView | undefined) => (
    <Face hue={bot ? botHue(bot, devices) : undefined} mood="waiting" size={size} />
  );
  const card = (
    face: ReactNode,
    name: string,
    question: string,
    detail: string | undefined,
    open: PaneView | undefined,
    buttons: ReactNode,
  ) => (
    <section className="hc-card" data-lane="wait">
      <CardHead face={face} name={name} open={open} />
      <div className="hc-body">
        {detail && <div className="hc-context">{detail}</div>}
        <div className="hc-question">{question}</div>
        <div className="hc-buttons">{buttons}</div>
      </div>
    </section>
  );
  switch (item.kind) {
    case "goal":
      return card(
        botFace(item.bot),
        item.bot.name,
        t("@{handle} says its goal is reached", { handle: item.bot.handle }),
        item.bot.goalSummary ?? item.bot.goal,
        { page: "bots", botId: item.bot.id },
        <>
          <ActionButton
            primary
            label={t("Approve")}
            send={() => ({ type: "goal_review", botId: item.bot.id, decision: "approve" })}
          />
          <OpenButton label={t("Look first")} view={{ page: "bots", botId: item.bot.id }} />
        </>,
      );
    case "talk": {
      const { thread } = item;
      const held = thread.held;
      const sender = bots.find((bot) => bot.id === thread.a.id) ?? bots.find((bot) => bot.id === thread.b.id);
      return card(
        botFace(sender),
        sender?.name ?? thread.a.handle,
        t("Vidar paused @{a} and @{b}", { a: thread.a.handle, b: thread.b.handle }),
        held
          ? `${held.reason === "rate" ? t("Too many messages in a minute") : t("Long talk without you")} · ${plural(held.count, "{count} message waits", "{count} messages wait")}`
          : undefined,
        { page: "talk", thread: thread.key },
        <>
          <ActionButton
            primary
            label={t("Let it continue")}
            send={() => ({ type: "talk_resume", thread: thread.key })}
          />
          <ActionButton label={t("Drop")} send={() => ({ type: "talk_drop", thread: thread.key })} />
        </>,
      );
    }
    case "stuck": {
      const { bot } = item;
      return card(
        botFace(bot),
        bot.name,
        t("@{handle} stopped after errors", { handle: bot.handle }),
        bot.failure?.message,
        bot.chatId ? { page: "chat", chatId: bot.chatId } : { page: "bots", botId: bot.id },
        <ActionButton primary label={t("Try again")} send={() => ({ type: "bot_retry", botId: bot.id })} />,
      );
    }
    case "incident": {
      const { incident } = item;
      const device = devices.find((d) => d.id === incident.deviceId);
      const bot = bots.find((b) => b.id === incident.botId);
      return card(
        device ? (
          <Face hue={deviceHue(devices, device.id)} mood={boxState(device).mood} size={size} />
        ) : (
          botFace(bot)
        ),
        device?.label ?? bot?.name ?? incident.title,
        incident.title,
        incident.steps.at(-1)?.text ?? firstLine(incident.evidence),
        { page: "field", incidentId: incident.id },
        device ? (
          <OpenButton label={t("Open the box")} view={{ page: "device", deviceId: device.id }} />
        ) : (
          <OpenButton label={t("Open")} view={{ page: "field", incidentId: incident.id }} />
        ),
      );
    }
    case "fault": {
      const { device } = item;
      const faults = device.info?.faults ?? [];
      const first = faults[0];
      return card(
        <Face hue={deviceHue(devices, device.id)} mood={boxState(device).mood} size={size} />,
        device.label,
        first ? faultTitle(first) : "",
        faults.length > 1
          ? plural(faults.length - 1, "and {count} more fault", "and {count} more faults")
          : undefined,
        { page: "device", deviceId: device.id },
        <OpenButton label={t("Open the box")} view={{ page: "device", deviceId: device.id }} />,
      );
    }
    case "budget": {
      const { budget } = item;
      const scope = budgetScopeLabel(budget.budget, workspace);
      return card(
        <Face mood="waiting" size={size} />,
        scope,
        budget.state === "reached"
          ? t("{scope}: today's budget is spent", { scope })
          : t("{scope}: over 80% of today's budget", { scope }),
        t("{spent} of {limit} today", {
          spent: money(budget.spentUsd),
          limit: money(budget.budget.dailyUsd),
        }),
        { page: "spend" },
        <OpenButton label={t("Open usage")} view={{ page: "spend" }} />,
      );
    }
    case "update":
      return card(
        <Face mood="busy" size={size} />,
        "Vidar",
        t("Vidar {version} is ready", { version: item.version }),
        t("Restarting takes a few seconds."),
        undefined,
        <button type="button" className="button button-small button-primary" onClick={restart}>
          {t("Restart")}
        </button>,
      );
  }
}

const LANE_LABEL: Record<Lane, string> = {
  wait: msg("Waiting for you"),
  work: msg("Working"),
  done: msg("Done"),
};

function LaneHead({ lane, count }: { lane: Lane; count: number }) {
  return (
    <div className="hc-lane-head" data-lane={lane}>
      <i className="hc-dot" />
      {t(LANE_LABEL[lane])}
      <span className="num">{count}</span>
    </div>
  );
}

/**
 * Home's cards in three lanes, Waiting for you, Working and Done: `panel` stacks compact cards with the
 * usage bars at the foot (the side panel); `board` lays out the lanes as columns of full cards, with the
 * last steps, the live thinking and a line to each agent (the Home page).
 */
export function HomeCards({ variant, children }: { variant: HomeVariant; children?: ReactNode }) {
  const { workspace } = useStore();
  const update = useUpdate();
  const now = useNow(1000);
  if (!workspace) return <p className="muted empty-line">{t("Connecting…")}</p>;
  const waiting = waitingFor(workspace, update);
  const lanes = lanesOf(workspace, waiting, variant, now);
  const cards: Record<Lane, ReactNode[]> = {
    wait: lanes.waiting.map((card) =>
      card.kind === "asks" ? (
        <ConversationCard
          key={conversationKey(card.conversation)}
          conversation={card.conversation}
          asks={card.asks}
          lane="wait"
          variant={variant}
          workspace={workspace}
          now={now}
        />
      ) : (
        <OtherCard key={waitingKey(card.item)} item={card.item} workspace={workspace} variant={variant} />
      ),
    ),
    work: lanes.working.map((conversation) => (
      <ConversationCard
        key={conversationKey(conversation)}
        conversation={conversation}
        lane="work"
        variant={variant}
        workspace={workspace}
        now={now}
      />
    )),
    done: lanes.done.map((conversation) => (
      <ConversationCard
        key={conversationKey(conversation)}
        conversation={conversation}
        lane="done"
        variant={variant}
        workspace={workspace}
        now={now}
      />
    )),
  };
  const order: Lane[] = ["wait", "work", "done"];

  if (variant === "panel") {
    const empty = order.every((lane) => cards[lane].length === 0);
    return (
      <div className="hc-panel">
        <div className="hc-stack">
          {empty && <p className="hc-calm">{t("Nothing waits for you.")}</p>}
          {order.map(
            (lane) =>
              cards[lane].length > 0 && (
                <Fragment key={lane}>
                  <LaneHead lane={lane} count={cards[lane].length} />
                  {cards[lane]}
                </Fragment>
              ),
          )}
        </div>
        <UsageBars variant="panel" />
      </div>
    );
  }
  return (
    <div className="hc-board">
      <header className="hc-board-head">
        <h1>{t("Home")}</h1>
        <span className="hc-sum">
          {t("{waiting} waiting for you · {working} working", {
            waiting: cards.wait.length,
            working: cards.work.length,
          })}
        </span>
        <UsageBars variant="board" />
      </header>
      {children}
      <div className="hc-lanes">
        {order.map((lane) => (
          <section key={lane} className="hc-lane" aria-label={t(LANE_LABEL[lane])}>
            <LaneHead lane={lane} count={cards[lane].length} />
            {lane === "wait" && cards.wait.length === 0 && (
              <p className="hc-calm">{t("Nothing waits for you.")}</p>
            )}
            {cards[lane]}
          </section>
        ))}
      </div>
    </div>
  );
}

export function HomePage() {
  const { workspace, today, request } = useStore();
  const owner = workspace?.team.me.role === "owner";
  const current = dayOf(new Date());
  const [day, setDay] = useState(current);
  useEffect(() => {
    // The day's record is the owner's (`today_get`).
    if (owner) void request({ type: "today_get", day });
  }, [owner, request, day]);
  const view = today.get(day);
  const line = owner ? dayLine(view, day === current) : undefined;
  return (
    <div className="canvas-inner home">
      <HomeCards variant="board">
        {owner && (
          <details className="home-day">
            <summary>
              <span className="home-day-line" title={line}>
                {line ?? t("Loading…")}
              </span>
              <span className="home-day-fold">
                {day === current ? t("Today's flow") : t("The day's flow")}
              </span>
            </summary>
            <DayFlow day={day} onDay={setDay} view={view} />
          </details>
        )}
      </HomeCards>
    </div>
  );
}
