/**
 * Bots at work (ADR 0037): every bot on one board, so the user follows and steers them without opening their
 * chats. Each card says what the bot does now and how far it is (`botProgress`), what woke it, the approvals
 * and questions it waits on, and why it stopped when it did; its buttons pause, stop, retry and turn it on or
 * off, and "Message" opens a line that sends it one. The busiest and the ones that need the user come first;
 * bots that are off with nothing waiting fold into one short list at the end ("8 off"), one line each.
 */
import type { BotView, ChatSummary } from "@vidar/protocol";
import { useMemo, useState } from "react";
import { STATE_LABEL, TRIGGER_LABEL } from "./BotsPage.tsx";
import { type BotProgress, botProgress } from "./botWork.ts";
import { msg, plural, t } from "./i18n.tsx";
import { BotIcon, ChipIcon } from "./icons.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { useAction, useNow } from "./ui.tsx";

type Filter = "all" | "active" | "attention";

const FILTERS: readonly { id: Filter; label: string }[] = [
  { id: "all", label: msg("All") },
  { id: "active", label: msg("Working or waiting") },
  { id: "attention", label: msg("Needs you") },
];

/** Whether the bot needs the user: an approval or a question waits, or it stopped on errors. */
export function needsYou(bot: BotView, chat: ChatSummary | undefined): boolean {
  return (
    bot.state === "stuck" ||
    (chat?.pendingApprovals.length ?? 0) > 0 ||
    (chat?.pendingQuestions.length ?? 0) > 0
  );
}

/** Order on the board: needs you, working, waiting for a turn or a retry, listening, paused, off. */
function rank(bot: BotView, chat: ChatSummary | undefined): number {
  if (needsYou(bot, chat)) return 0;
  if (bot.turn) return 1;
  if (bot.state === "queued" || bot.state === "retrying") return 2;
  if (bot.state === "listening" || bot.state === "slowed" || bot.state === "offline") return 3;
  if (bot.state === "paused") return 4;
  return 5;
}

function ProgressBar({ share }: { share: number }) {
  return (
    <div
      className="bot-work-bar"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share * 100)}
      aria-label={t("Plan done")}
    >
      <span style={{ width: `${Math.round(share * 100)}%` }} />
    </div>
  );
}

/** What the bot does and how far it is: the shared lines of the board and the agents panel. */
export function BotProgressLines({
  progress,
  compact = false,
}: {
  progress: BotProgress;
  compact?: boolean;
}) {
  return (
    <div className="bot-work-progress" data-tone={progress.tone}>
      <p className="bot-work-line">
        {progress.line}
        {progress.eta ? <span className="bot-work-eta"> · {progress.eta}</span> : null}
      </p>
      {progress.share !== undefined && <ProgressBar share={progress.share} />}
      {progress.step && <p className="bot-work-step">{progress.step}</p>}
      {progress.doing && !compact && (
        <p className="bot-work-doing">
          <span className="muted">{t("Now:")}</span> <code>{progress.doing}</code>
        </p>
      )}
      {progress.problem && (
        <p className="bot-work-problem">{progress.problem.slice(0, compact ? 160 : 400)}</p>
      )}
    </div>
  );
}

function BotWorkCard({ bot, chat, now }: { bot: BotView; chat: ChatSummary | undefined; now: number }) {
  const { request } = useStore();
  const { go, open } = useNav();
  const [messaging, setMessaging] = useState(false);
  const act = useAction((change: Parameters<typeof request>[0]) => request(change));
  const progress = botProgress(bot, now);
  const chatId = bot.chatId;
  const busy = isBusy(bot, chat);
  const approvals = chat?.pendingApprovals ?? [];
  const questions = chat?.pendingQuestions ?? [];
  return (
    <li className="bot-work-card" data-tone={progress.tone} data-state={bot.state}>
      <header className="bot-work-head">
        <span className="bot-work-icon" aria-hidden="true">
          {bot.deviceId ? <ChipIcon /> : <BotIcon />}
        </span>
        <button
          type="button"
          className="bot-work-name link-button"
          title={t("Open {name}'s page", { name: bot.name })}
          onClick={() => go({ page: "bots", botId: bot.id })}
        >
          <strong>{bot.name}</strong>
          <span className="muted"> @{bot.handle}</span>
        </button>
        <span className="agent-state" data-state={bot.state}>
          <span className="agent-state-dot" aria-hidden="true" />
          {t(STATE_LABEL[bot.state])}
        </span>
      </header>
      {bot.turn?.trigger && (
        <p className="bot-work-why muted">
          {t("Woke for {reason}", { reason: t(TRIGGER_LABEL[bot.turn.trigger]) })}
          {bot.pending > 0
            ? ` · ${plural(bot.pending, "{count} more wake waits", "{count} more wakes wait")}`
            : ""}
        </p>
      )}
      {!bot.turn && bot.pending > 0 && (
        <p className="bot-work-why muted">
          {plural(bot.pending, "{count} wake waits", "{count} wakes wait")}
        </p>
      )}
      <BotProgressLines progress={progress} />
      {bot.goal && bot.goalState === "active" && (
        <p className="bot-work-goal">
          <span className="muted">{t("Goal:")}</span> {bot.goal}
        </p>
      )}
      {approvals.map((approval) => (
        <div key={approval.approvalId} className="bot-work-ask">
          <p>
            <strong>{t("Asks to run {tool}", { tool: approval.tool })}</strong>
            <span className="bot-work-ask-text">{approval.summary}</span>
          </p>
          <div className="row-actions">
            <button
              type="button"
              className="button button-primary button-small"
              disabled={act.busy || !chatId}
              onClick={() =>
                void act.trigger({
                  type: "chat_answer",
                  chatId: chatId as string,
                  approvalId: approval.approvalId,
                  allow: true,
                })
              }
            >
              {t("Allow")}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={act.busy || !chatId}
              onClick={() =>
                void act.trigger({
                  type: "chat_answer",
                  chatId: chatId as string,
                  approvalId: approval.approvalId,
                  allow: false,
                })
              }
            >
              {t("Deny")}
            </button>
          </div>
        </div>
      ))}
      {questions.length > 0 && chatId && (
        <div className="bot-work-ask">
          <p>
            <strong>{plural(questions.length, "It asks you something", "It asks you {count} things")}</strong>
            <span className="bot-work-ask-text">{questions[0]?.question}</span>
          </p>
          <button
            type="button"
            className="button button-primary button-small"
            onClick={(event) => open({ page: "chat", chatId }, event)}
          >
            {t("Answer")}
          </button>
        </div>
      )}
      <div className="bot-work-actions">
        {bot.failure && (
          <button
            type="button"
            className="button button-primary button-small"
            disabled={act.busy}
            title={t("Go on now instead of waiting for the retry")}
            onClick={() => void act.trigger({ type: "bot_retry", botId: bot.id })}
          >
            {t("Retry now")}
          </button>
        )}
        {busy && chatId && (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={act.busy}
            title={t("End the turn it is working on; what it wrote so far stays")}
            onClick={() => void act.trigger({ type: "chat_stop", chatId })}
          >
            {t("Stop turn")}
          </button>
        )}
        {bot.enabled ? (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={act.busy}
            onClick={() => void act.trigger({ type: "bot_set", botId: bot.id, paused: !bot.paused })}
          >
            {bot.paused ? t("Resume") : t("Pause")}
          </button>
        ) : null}
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={act.busy}
          title={
            bot.enabled
              ? t("It stops working on its own; messages still reach it")
              : t("It works on its own: cards, checks, its goal")
          }
          onClick={() => void act.trigger({ type: "bot_set", botId: bot.id, enabled: !bot.enabled })}
        >
          {bot.enabled ? t("Turn off") : t("Turn on")}
        </button>
        {chatId && !messaging && (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => setMessaging(true)}
          >
            {t("Message")}
          </button>
        )}
        {chatId && (
          <button
            type="button"
            className="link-button"
            onClick={(event) => open({ page: "chat", chatId }, event)}
          >
            {t("Conversation")}
          </button>
        )}
      </div>
      {messaging && <BotMessage bot={bot} busy={busy} onClose={() => setMessaging(false)} />}
      {act.error && <p className="inline-error">{act.error}</p>}
    </li>
  );
}

const isBusy = (bot: BotView, chat: ChatSummary | undefined): boolean =>
  chat?.status === "working" || chat?.status === "waiting" || bot.turn !== undefined;

/** Off, and nothing waits on it or for it: such a bot folds into the short list at the end of the board. */
const idleOff = (bot: BotView, chat: ChatSummary | undefined): boolean =>
  bot.state === "off" && !bot.turn && bot.pending === 0 && !needsYou(bot, chat);

/** The line that sends a bot a message, opened with "Message"; it closes once the message is sent. */
function BotMessage({ bot, busy, onClose }: { bot: BotView; busy: boolean; onClose: () => void }) {
  const { request } = useStore();
  const [text, setText] = useState("");
  // A bot works in YOLO, as its wakes do; while it works the message waits for the turn to end.
  const send = useAction(
    (message: string) =>
      request({
        type: "chat_send",
        chatId: bot.chatId as string,
        text: message,
        mode: "follow_up",
        controls: { approvals: "yolo" },
      }),
    onClose,
  );
  return (
    <form
      className="bot-work-send"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) void send.trigger(text.trim());
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <input
        type="text"
        // biome-ignore lint/a11y/noAutofocus: the line opens from "Message" to be typed into.
        autoFocus
        value={text}
        placeholder={busy ? t("Tell it something for after this turn…") : t("Tell it what to do…")}
        aria-label={t("Message to {name}", { name: bot.name })}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="button button-small" disabled={send.busy || !text.trim()}>
        {t("Send")}
      </button>
      <button type="button" className="button button-secondary button-small" onClick={onClose}>
        {t("Cancel")}
      </button>
      {send.error && <p className="inline-error bot-work-send-error">{send.error}</p>}
    </form>
  );
}

/** A bot that is off, on one line of the folded list: its page, Message, Turn on and its conversation. */
function BotOffRow({ bot }: { bot: BotView }) {
  const { request } = useStore();
  const { go, open } = useNav();
  const [messaging, setMessaging] = useState(false);
  const turnOn = useAction(() => request({ type: "bot_set", botId: bot.id, enabled: true }));
  const chatId = bot.chatId;
  return (
    <li className="bot-off-row">
      <div className="bot-off-line">
        <span className="bot-work-icon" aria-hidden="true">
          {bot.deviceId ? <ChipIcon /> : <BotIcon />}
        </span>
        <button
          type="button"
          className="bot-work-name link-button"
          title={t("Open {name}'s page", { name: bot.name })}
          onClick={() => go({ page: "bots", botId: bot.id })}
        >
          <strong>{bot.name}</strong>
          <span className="muted"> @{bot.handle}</span>
        </button>
        <span className="bot-work-actions">
          {chatId && !messaging && (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setMessaging(true)}
            >
              {t("Message")}
            </button>
          )}
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={turnOn.busy}
            title={t("It works on its own: cards, checks, its goal")}
            onClick={() => void turnOn.trigger()}
          >
            {t("Turn on")}
          </button>
          {chatId && (
            <button
              type="button"
              className="link-button"
              onClick={(event) => open({ page: "chat", chatId }, event)}
            >
              {t("Conversation")}
            </button>
          )}
        </span>
      </div>
      {messaging && <BotMessage bot={bot} busy={false} onClose={() => setMessaging(false)} />}
      {turnOn.error && <p className="inline-error">{turnOn.error}</p>}
    </li>
  );
}

/** Every bot on one board, busiest and those that need the user first. */
export function BotsAtWork({ bots }: { bots: readonly BotView[] }) {
  const { workspace } = useStore();
  const now = useNow(5_000);
  const [filter, setFilter] = useState<Filter>("all");
  const chats = useMemo(
    () => new Map((workspace?.chats ?? []).map((chat) => [chat.id, chat])),
    [workspace?.chats],
  );
  const chatOf = (bot: BotView) => (bot.chatId ? chats.get(bot.chatId) : undefined);
  const listed = bots
    .filter((bot) =>
      filter === "all"
        ? true
        : filter === "attention"
          ? needsYou(bot, chatOf(bot))
          : bot.turn !== undefined || rank(bot, chatOf(bot)) <= 2,
    )
    .map((bot, index) => ({ bot, index, rank: rank(bot, chatOf(bot)) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ bot }) => bot);
  // Only "All" lists bots that are off; there they fold into one line each at the end.
  const folded = listed.filter((bot) => idleOff(bot, chatOf(bot)));
  const shown = listed.filter((bot) => !folded.includes(bot));
  return (
    <section className="bots-at-work" aria-label={t("Bots at work")}>
      <div className="bots-at-work-head">
        <div className="segmented" role="radiogroup" aria-label={t("Show")}>
          {FILTERS.map((option) => (
            <label key={option.id} className="segment">
              <input
                type="radio"
                name="bots-at-work-filter"
                checked={filter === option.id}
                onChange={() => setFilter(option.id)}
              />
              {t(option.label)}
            </label>
          ))}
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="muted bots-at-work-empty">
          {filter === "attention"
            ? t("No bot needs you right now.")
            : t("No bot is working or waiting right now.")}
        </p>
      ) : (
        <ul className="bot-work-grid">
          {shown.map((bot) => (
            <BotWorkCard key={bot.id} bot={bot} chat={chatOf(bot)} now={now} />
          ))}
        </ul>
      )}
      {folded.length > 0 && (
        <details className="bot-off">
          <summary>{t("{n} off", { n: folded.length })}</summary>
          <ul className="bot-off-list">
            {folded.map((bot) => (
              <BotOffRow key={bot.id} bot={bot} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
