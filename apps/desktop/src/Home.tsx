/**
 * Home (ADR 0045): where the app starts. A greeting, the day in one plain line with its flow folded under
 * it, then every thing that waits for you as one row with its buttons in place (approvals and questions of
 * runs and chats, Jira comment drafts, goals in review, held agent conversations, stopped bots, open
 * incidents, box faults, budgets, a downloaded update), and the team as a strip of faces.
 */
import type {
  BotView,
  BudgetView,
  ChatSummary,
  DeviceSummary,
  Incident,
  PaneView,
  PendingApproval,
  PendingQuestion,
  RunSummary,
  TalkThread,
  WorkspaceState,
} from "@vidar/protocol";
import { type ReactNode, useEffect, useState } from "react";
import { ApprovalButtons } from "./ApprovalButtons.tsx";
import { DayFlow, dayLine, dayOf } from "./DayFlow.tsx";
import { faultTitle } from "./DeviceFaults.tsx";
import { deviceHue } from "./DeviceIdentity.tsx";
import { botHue, boxState, Face, type Mood, moodOf, STATE_WORD } from "./Face.tsx";
import { plural, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { budgetScopeLabel, money } from "./SpendPage.tsx";
import { type Request, useStore } from "./store.tsx";
import { useRestartToUpdate } from "./UpdatePrompt.tsx";
import { useAction } from "./ui.tsx";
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

function Row({
  face,
  title,
  detail,
  open,
  children,
}: {
  face: ReactNode;
  title: string;
  detail?: string;
  /** What a click on the title opens: where the thing lives. */
  open?: PaneView;
  children: ReactNode;
}) {
  const nav = useNav();
  return (
    <li className="home-row">
      {face}
      <div className="home-row-text">
        {open ? (
          <button type="button" className="home-row-title" title={title} onClick={(e) => nav.open(open, e)}>
            {title}
          </button>
        ) : (
          <span className="home-row-title" title={title}>
            {title}
          </span>
        )}
        {detail && (
          <span className="home-row-detail" title={detail}>
            {detail}
          </span>
        )}
      </div>
      <div className="home-row-actions">{children}</div>
    </li>
  );
}

/** A button that sends one request and shows the service's refusal beside the row's buttons. */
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
      className="home-answer"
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
          className="home-answer-input"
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

function WaitingRow({ item, workspace }: { item: Waiting; workspace: WorkspaceState }) {
  const restart = useRestartToUpdate();
  const devices = workspace.devices.list;
  const bots = workspace.bots;
  const botFace = (bot: BotView | undefined, mood: Mood) => (
    <Face hue={bot ? botHue(bot, devices) : undefined} mood={mood} />
  );
  switch (item.kind) {
    case "approval":
    case "question": {
      const bot = item.source === "chat" ? bots.find((b) => b.chatId === item.item.id) : undefined;
      const who = bot ? `@${bot.handle}` : item.item.title;
      const open: PaneView =
        item.source === "run" ? { page: "run", runId: item.item.id } : { page: "chat", chatId: item.item.id };
      const face = botFace(bot, "waiting");
      if (item.kind === "question") {
        const { question } = item;
        const answer = (text: string): Request =>
          item.source === "run"
            ? {
                type: "run_reply_question",
                runId: item.item.id,
                questionId: question.questionId,
                answer: text,
              }
            : {
                type: "chat_reply_question",
                chatId: item.item.id,
                questionId: question.questionId,
                answer: text,
              };
        return (
          <Row
            face={face}
            title={`${who}: ${firstLine(question.question)}`}
            detail={afterFirstLine(question.question)}
            open={open}
          >
            <QuestionAnswer question={question} answer={answer} />
          </Row>
        );
      }
      const { approval } = item;
      const answer = (allow: boolean): Request =>
        item.source === "run"
          ? { type: "run_answer", runId: item.item.id, approvalId: approval.approvalId, allow }
          : { type: "chat_answer", chatId: item.item.id, approvalId: approval.approvalId, allow };
      const draft = approval.tool === "jira_comment" ? JIRA_DRAFT.exec(approval.summary) : null;
      if (draft)
        return (
          <Row
            face={face}
            title={t("{who} wants to comment on {key}", { who, key: draft[1] ?? "" })}
            detail={(draft[2] ?? "").replace(/\s+/g, " ").trim()}
            open={open}
          >
            <ApprovalButtons answer={answer} labels={{ allow: t("Send"), deny: t("Deny") }} />
          </Row>
        );
      return (
        <Row
          face={face}
          title={`${who}: ${firstLine(approval.summary)}`}
          detail={afterFirstLine(approval.summary) || approval.tool}
          open={open}
        >
          <ApprovalButtons answer={answer} />
        </Row>
      );
    }
    case "goal":
      return (
        <Row
          face={botFace(item.bot, "waiting")}
          title={t("@{handle} says its goal is reached", { handle: item.bot.handle })}
          detail={item.bot.goalSummary ?? item.bot.goal}
          open={{ page: "bots", botId: item.bot.id }}
        >
          <ActionButton
            primary
            label={t("Approve")}
            send={() => ({ type: "goal_review", botId: item.bot.id, decision: "approve" })}
          />
          <OpenButton label={t("Look first")} view={{ page: "bots", botId: item.bot.id }} />
        </Row>
      );
    case "talk": {
      const { thread } = item;
      const held = thread.held;
      const sender = bots.find((bot) => bot.id === thread.a.id) ?? bots.find((bot) => bot.id === thread.b.id);
      return (
        <Row
          face={botFace(sender, "waiting")}
          title={t("Vidar paused @{a} and @{b}", { a: thread.a.handle, b: thread.b.handle })}
          detail={
            held
              ? `${held.reason === "rate" ? t("Too many messages in a minute") : t("Long talk without you")} · ${plural(held.count, "{count} message waits", "{count} messages wait")}`
              : undefined
          }
          open={{ page: "talk", thread: thread.key }}
        >
          <ActionButton
            primary
            label={t("Let it continue")}
            send={() => ({ type: "talk_resume", thread: thread.key })}
          />
          <ActionButton label={t("Drop")} send={() => ({ type: "talk_drop", thread: thread.key })} />
        </Row>
      );
    }
    case "stuck": {
      const { bot } = item;
      return (
        <Row
          face={botFace(bot, "waiting")}
          title={t("@{handle} stopped after errors", { handle: bot.handle })}
          detail={bot.failure?.message}
          open={bot.chatId ? { page: "chat", chatId: bot.chatId } : { page: "bots", botId: bot.id }}
        >
          <ActionButton primary label={t("Try again")} send={() => ({ type: "bot_retry", botId: bot.id })} />
        </Row>
      );
    }
    case "incident": {
      const { incident } = item;
      const device = devices.find((d) => d.id === incident.deviceId);
      const bot = bots.find((b) => b.id === incident.botId);
      const last = incident.steps.at(-1)?.text ?? firstLine(incident.evidence);
      return (
        <Row
          face={
            device ? (
              <Face hue={deviceHue(devices, device.id)} mood={boxState(device).mood} />
            ) : (
              botFace(bot, "waiting")
            )
          }
          title={device ? `${device.label}: ${incident.title}` : incident.title}
          detail={last}
          open={{ page: "field", incidentId: incident.id }}
        >
          {device ? (
            <OpenButton label={t("Open the box")} view={{ page: "device", deviceId: device.id }} />
          ) : (
            <OpenButton label={t("Open")} view={{ page: "field", incidentId: incident.id }} />
          )}
        </Row>
      );
    }
    case "fault": {
      const { device } = item;
      const faults = device.info?.faults ?? [];
      const first = faults[0];
      return (
        <Row
          face={<Face hue={deviceHue(devices, device.id)} mood={boxState(device).mood} />}
          title={`${device.label}: ${first ? faultTitle(first) : ""}`}
          detail={
            faults.length > 1
              ? plural(faults.length - 1, "and {count} more fault", "and {count} more faults")
              : undefined
          }
          open={{ page: "device", deviceId: device.id }}
        >
          <OpenButton label={t("Open the box")} view={{ page: "device", deviceId: device.id }} />
        </Row>
      );
    }
    case "budget": {
      const { budget } = item;
      return (
        <Row
          face={<Face mood="waiting" />}
          title={
            budget.state === "reached"
              ? t("{scope}: today's budget is spent", { scope: budgetScopeLabel(budget.budget, workspace) })
              : t("{scope}: over 80% of today's budget", {
                  scope: budgetScopeLabel(budget.budget, workspace),
                })
          }
          detail={t("{spent} of {limit} today", {
            spent: money(budget.spentUsd),
            limit: money(budget.budget.dailyUsd),
          })}
          open={{ page: "spend" }}
        >
          <OpenButton label={t("Open usage")} view={{ page: "spend" }} />
        </Row>
      );
    }
    case "update":
      return (
        <Row
          face={<Face mood="busy" />}
          title={t("Vidar {version} is ready", { version: item.version })}
          detail={t("Restarting takes a few seconds.")}
        >
          <button type="button" className="button button-small button-primary" onClick={restart}>
            {t("Restart")}
          </button>
        </Row>
      );
  }
}

/** "Owner" is the name the database starts with; nobody is called that, so the greeting goes without it. */
function greeting(name: string, hour: number): string {
  const unnamed = !name.trim() || name === "Owner";
  if (hour >= 5 && hour < 12) return unnamed ? t("Good morning") : t("Good morning, {name}", { name });
  if (hour >= 12 && hour < 18) return unnamed ? t("Good afternoon") : t("Good afternoon, {name}", { name });
  return unnamed ? t("Good evening") : t("Good evening, {name}", { name });
}

/** The team: each bot's face and state in a word; a click opens its chat. */
function TeamStrip({ bots, devices }: { bots: readonly BotView[]; devices: readonly DeviceSummary[] }) {
  const nav = useNav();
  return (
    <ul className="home-team">
      {bots.map((bot) => (
        <li key={bot.id}>
          <button
            type="button"
            className="home-mate"
            title={t("Talk to {name}", { name: bot.name })}
            onClick={(event) =>
              nav.open(
                bot.chatId ? { page: "chat", chatId: bot.chatId } : { page: "bots", botId: bot.id },
                event,
              )
            }
          >
            <Face hue={botHue(bot, devices)} mood={moodOf(bot.state)} />
            <span className="home-mate-text">
              <span className="home-mate-name">{bot.name}</span>
              <span className="home-mate-state" data-mood={moodOf(bot.state)}>
                {t(STATE_WORD[bot.state])}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function HomePage() {
  const { workspace, today, request } = useStore();
  const update = useUpdate();
  const owner = workspace?.team.me.role === "owner";
  const current = dayOf(new Date());
  const [day, setDay] = useState(current);
  useEffect(() => {
    // The day's record is the owner's (`today_get`).
    if (owner) void request({ type: "today_get", day });
  }, [owner, request, day]);
  if (!workspace) return <p className="muted empty-line">{t("Connecting…")}</p>;
  const items = waitingFor(workspace, update);
  const view = today.get(day);
  const line = owner ? dayLine(view, day === current) : undefined;
  const bots = workspace.bots;
  return (
    <div className="canvas-inner home">
      <h1 className="home-greeting">{greeting(workspace.team.me.name, new Date().getHours())}</h1>
      {owner && (
        <details className="home-day">
          <summary>
            <span className="home-day-line" title={line}>
              {line ?? t("Loading…")}
            </span>
            <span className="home-day-fold">{day === current ? t("Today's flow") : t("The day's flow")}</span>
          </summary>
          <DayFlow day={day} onDay={setDay} view={view} />
        </details>
      )}

      <section className="home-section" aria-labelledby="home-waiting">
        <h2 className="home-heading" id="home-waiting">
          {t("What waits for you")}
          {items.length > 0 && <span className="home-count num">{items.length}</span>}
        </h2>
        {items.length === 0 ? (
          <p className="home-calm">{t("Nothing waits for you.")}</p>
        ) : (
          <ul className="home-rows">
            {items.map((item) => (
              <WaitingRow key={waitingKey(item)} item={item} workspace={workspace} />
            ))}
          </ul>
        )}
      </section>

      {bots.length > 0 && (
        <section className="home-section" aria-labelledby="home-team">
          <h2 className="home-heading" id="home-team">
            {t("Team")}
          </h2>
          <TeamStrip bots={bots} devices={workspace.devices.list} />
        </section>
      )}
    </div>
  );
}
