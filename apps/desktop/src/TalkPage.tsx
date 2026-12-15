/**
 * Conversations (ADR 0021): the owner's agents writing to each other with `agent_send`, a thread per pair,
 * newest first. Each message shows who wrote it to whom, on which engine, when, and whether it reached the
 * receiver yet. A thread the loop guard held waits for the owner to let it continue or drop what it held;
 * the owner writes into any thread as themself.
 */
import {
  OWNER_HANDLE,
  type PaneView,
  type TalkEngine,
  type TalkMessage,
  type TalkSide,
  type TalkThread,
  type TalkView,
  threadKey,
} from "@vidar/protocol";
import { useEffect, useRef, useState } from "react";
import { locale, msg, plural, t } from "./i18n.tsx";
import { TalkIcon } from "./icons.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { ENGINE_LABEL, timeAgo, useAction } from "./ui.tsx";

/** An agent's engine as the thread names it: a product's name, or "bot". */
const engineName = (engine: TalkEngine) => (engine === "bot" ? t("bot") : ENGINE_LABEL[engine]);

const STATE_LABEL: Record<TalkMessage["state"], string> = {
  pending: msg("On its way"),
  delivered: msg("Delivered"),
  read: msg("Read as answer"),
  held: msg("Held"),
  dropped: msg("Not delivered"),
};

const STATE_HINT: Record<TalkMessage["state"], string> = {
  pending: msg("It reaches the receiver once its current turn ends."),
  delivered: msg("It reached the receiver."),
  read: msg("The sender waited for it and got it as its answer."),
  held: msg("The loop guard holds it until you decide."),
  dropped: msg("It never reached the receiver."),
};

/** What a side is called: the owner is "You", an agent its handle. */
const sideName = (side: Pick<TalkSide, "handle">) => (side.handle === OWNER_HANDLE ? t("You") : side.handle);

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });

/** Where an agent's own conversation opens. */
function viewOf(id: string): PaneView | undefined {
  const at = id.indexOf(":");
  const kind = id.slice(0, at);
  const value = id.slice(at + 1);
  if (kind === "chat") return { page: "chat", chatId: value };
  if (kind === "run") return { page: "run", runId: value };
  if (kind === "bot") return { page: "bots", botId: value };
  if (kind === "device") return { page: "device", deviceId: value };
  return undefined;
}

export function TalkPage({ thread }: { thread?: string }) {
  const { workspace } = useStore();
  const nav = useNav();
  // A narrow pane shows the list or one thread; a wide one both.
  const [narrowView, setNarrowView] = useState<"list" | "thread">(thread ? "thread" : "list");
  const talk = workspace?.talk;
  if (!talk) return <p role="status">{t("Waiting for the service…")}</p>;
  const threads = talk.threads;
  const ownerDraft = thread?.split("|").includes(OWNER_HANDLE) ? draftThread(talk, thread) : undefined;
  const shown = threads.find((th) => th.key === thread) ?? ownerDraft ?? threads[0];
  const open = (key: string) => {
    setNarrowView("thread");
    nav.go({ page: "talk", thread: key });
  };

  return (
    // The frame is the `pane` container, so the page folds by its pane's width.
    <div className="talk-frame">
      <div className="talk" data-view={narrowView}>
        <aside className="talk-side" aria-label={t("Agent conversations")}>
          <div className="talk-side-head">
            <h1>
              <TalkIcon />
              {t("Agent conversations")}
            </h1>
          </div>
          {threads.length === 0 ? (
            <p className="muted talk-empty-line">{t("No conversation between agents yet.")}</p>
          ) : (
            <ul className="talk-list">
              {threads.map((th) => (
                <li key={th.key}>
                  <ThreadRow thread={th} current={th.key === shown?.key} onOpen={() => open(th.key)} />
                </li>
              ))}
            </ul>
          )}
          <section className="talk-agents" aria-label={t("Agents")}>
            <h2>{t("Agents")}</h2>
            {talk.agents.length === 0 ? (
              <p className="muted talk-empty-line">{t("No agent worked this week.")}</p>
            ) : (
              <ul className="talk-list">
                {talk.agents.map((agent) => (
                  <li key={agent.id}>
                    <button
                      type="button"
                      className="talk-agent"
                      title={t("Write to {handle}", { handle: agent.handle })}
                      onClick={() => open(threadKey(OWNER_HANDLE, agent.id))}
                    >
                      <span className="talk-agent-handle">{agent.handle}</span>
                      <span className="talk-agent-meta">
                        {engineName(agent.engine)}
                        {agent.sends ? "" : ` · ${t("receives only")}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <p className="talk-limits muted">
            {t(
              "At most {rate} messages a minute between two agents, and {quiet} without you; past that, Vidar holds the conversation until you decide.",
              { rate: talk.limits.pairPerMinute, quiet: talk.limits.withoutOwner },
            )}
          </p>
        </aside>
        {shown ? (
          <ThreadView
            key={shown.key}
            thread={shown}
            limits={talk.limits}
            onBack={() => setNarrowView("list")}
          />
        ) : (
          <section className="talk-view talk-blank">
            <p className="talk-blank-title">{t("Agents talk to each other here")}</p>
            <p>
              {t(
                "When one of your agents writes to another, their conversation shows here: every message, whether it arrived, and a place to write into it yourself.",
              )}
            </p>
          </section>
        )}
      </div>
    </div>
  );
}

/** The owner's thread with an agent they have not written to yet, opened from the agents' list. */
function draftThread(talk: TalkView, key: string): TalkThread | undefined {
  const agentId = key.split("|").find((side) => side !== OWNER_HANDLE);
  const agent = talk.agents.find((a) => a.id === agentId);
  if (!agent) return undefined;
  const owner = { id: OWNER_HANDLE, handle: OWNER_HANDLE };
  const other = { id: agent.id, handle: agent.handle, engine: agent.engine };
  return {
    key,
    ...(OWNER_HANDLE < agent.id ? { a: owner, b: other } : { a: other, b: owner }),
    lastAt: new Date().toISOString(),
    messages: [],
    pending: 0,
  };
}

function Pair({ thread }: { thread: TalkThread }) {
  return (
    <span className="talk-pair">
      <span className="talk-pair-name">{sideName(thread.a)}</span>
      <span className="talk-arrow" aria-hidden="true">
        ⇄
      </span>
      <span className="talk-pair-name">{sideName(thread.b)}</span>
    </span>
  );
}

function ThreadRow({
  thread,
  current,
  onOpen,
}: {
  thread: TalkThread;
  current: boolean;
  onOpen: () => void;
}) {
  const last = thread.messages.findLast((m) => m.kind === "message");
  const engines = [thread.a, thread.b].flatMap((side) => (side.engine ? [engineName(side.engine)] : []));
  return (
    <button
      type="button"
      className="talk-thread"
      aria-current={current ? "true" : undefined}
      onClick={onOpen}
    >
      <span className="talk-thread-top">
        <Pair thread={thread} />
        <span className="talk-when">{timeAgo(thread.lastAt)}</span>
      </span>
      <span className="talk-thread-engines">{[...new Set(engines)].join(" · ")}</span>
      {last && (
        <span className="talk-thread-last">
          {sideName({ handle: last.from })}: {last.text}
        </span>
      )}
      {(thread.held || thread.pending > 0) && (
        <span className="talk-thread-chips">
          {thread.held && <span className="pill pill-warning">{t("Held")}</span>}
          {thread.pending > 0 && (
            <span className="pill">
              {plural(thread.pending, "{count} on its way", "{count} on their way")}
            </span>
          )}
        </span>
      )}
    </button>
  );
}

/** A notice in the owner's language; the service's English when it is one the app does not know. */
function noticeText(message: TalkMessage, limits: TalkView["limits"]): string {
  if (message.notice === "resumed") return t("You let the conversation continue.");
  if (message.notice === "dropped") return t("You dropped the held messages.");
  if (message.notice === "held")
    return message.reason === "rate"
      ? t("Vidar held this conversation: more than {count} messages in a minute.", {
          count: limits.pairPerMinute,
        })
      : t("Vidar held this conversation: {count} messages without you.", { count: limits.withoutOwner });
  return message.text;
}

function ThreadView({
  thread,
  limits,
  onBack,
}: {
  thread: TalkThread;
  limits: TalkView["limits"];
  onBack: () => void;
}) {
  const { request } = useStore();
  const nav = useNav();
  const members = [thread.a, thread.b].filter((side) => side.id !== OWNER_HANDLE);
  const [to, setTo] = useState(members[0]?.id ?? "");
  const [text, setText] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const pair = members.length === 2;
  const resume = useAction(() => request({ type: "talk_resume", thread: thread.key }));
  const drop = useAction(() => request({ type: "talk_drop", thread: thread.key }));
  const send = useAction(
    (body: string) => request({ type: "talk_send", to, text: body, ...(pair ? { thread: thread.key } : {}) }),
    () => setText(""),
  );
  const count = thread.messages.filter((m) => m.kind === "message").length;
  const receiver = members.find((side) => side.id === to);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolled to the newest on arrival and whenever a message comes in.
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [thread.messages.length]);
  const submit = () => {
    if (text.trim() && to && !send.busy) void send.trigger(text.trim());
  };

  return (
    <section className="talk-view" aria-label={`${sideName(thread.a)} ⇄ ${sideName(thread.b)}`}>
      <header className="talk-head">
        <button type="button" className="link-button talk-back" onClick={onBack}>
          ‹ {t("Agent conversations")}
        </button>
        {[thread.a, thread.b].map((side, i) => {
          const view = viewOf(side.id);
          return (
            <span key={side.id} className="talk-head-member">
              {i === 1 && (
                <span className="talk-arrow" aria-hidden="true">
                  ⇄
                </span>
              )}
              {view ? (
                <button
                  type="button"
                  className="link-button talk-head-name"
                  title={t("Open its conversation")}
                  onClick={(event) => nav.open(view, event)}
                >
                  {sideName(side)}
                </button>
              ) : (
                <strong className="talk-head-name">{sideName(side)}</strong>
              )}
              {side.engine && <span className="talk-engine">{engineName(side.engine)}</span>}
            </span>
          );
        })}
        <span className="talk-head-count">{plural(count, "{count} message", "{count} messages")}</span>
      </header>
      {thread.held && (
        <div className="talk-held" role="status">
          <p>
            <strong className="talk-held-title">{t("Vidar held this conversation.")}</strong>{" "}
            {thread.held.reason === "rate"
              ? t("More than {count} messages went between them in a minute.", {
                  count: limits.pairPerMinute,
                })
              : t("{count} messages went back and forth without you.", { count: limits.withoutOwner })}{" "}
            {plural(
              thread.held.count,
              "{count} held message waits for you; nothing more goes between them until you decide.",
              "{count} held messages wait for you; nothing more goes between them until you decide.",
            )}
          </p>
          <div className="talk-held-actions">
            <button
              type="button"
              className="button button-primary"
              disabled={resume.busy || drop.busy}
              onClick={() => void resume.trigger()}
            >
              {t("Let it continue")}
            </button>
            <button
              type="button"
              className="button button-secondary"
              disabled={resume.busy || drop.busy}
              onClick={() => void drop.trigger()}
            >
              {t("Drop the held messages")}
            </button>
          </div>
          {(resume.error || drop.error) && <p className="inline-error">{resume.error ?? drop.error}</p>}
        </div>
      )}
      <ol className="talk-messages" ref={list}>
        {thread.messages.length === 0 && (
          <li className="talk-notice">
            {t("Write the first message to {handle}.", { handle: members[0]?.handle ?? "" })}
          </li>
        )}
        {thread.messages.map((m) =>
          m.kind === "notice" ? (
            <li key={m.id} className="talk-notice">
              {noticeText(m, limits)} <time dateTime={m.at}>{clock(m.at)}</time>
            </li>
          ) : (
            <li
              key={m.id}
              className="talk-message"
              data-side={m.from === OWNER_HANDLE ? "owner" : m.from === thread.b.handle ? "b" : "a"}
              data-state={m.state}
            >
              <div className="talk-message-meta">
                <span className="talk-from">{sideName({ handle: m.from })}</span>
                <span className="talk-to">→ {sideName({ handle: m.to })}</span>
                {m.fromEngine && <span className="talk-engine">{engineName(m.fromEngine)}</span>}
                <time dateTime={m.at}>{clock(m.at)}</time>
                <span
                  className="talk-state"
                  data-state={m.state}
                  title={m.note ? `${t(STATE_HINT[m.state])} ${m.note}` : t(STATE_HINT[m.state])}
                >
                  {t(STATE_LABEL[m.state])}
                </span>
              </div>
              <div className="talk-message-text">
                <MarkdownText text={m.text} />
              </div>
            </li>
          ),
        )}
      </ol>
      {members.length > 0 && (
        <form
          className="talk-compose"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="talk-compose-to">
            <span>{t("Write as yourself to")}</span>
            {members.map((side) => (
              <button
                type="button"
                key={side.id}
                className="talk-to-pick"
                aria-pressed={to === side.id}
                onClick={() => setTo(side.id)}
              >
                {side.handle}
              </button>
            ))}
          </div>
          <div className="talk-compose-row">
            <textarea
              className="talk-compose-text"
              value={text}
              rows={2}
              aria-label={t("Message")}
              placeholder={t("It reaches {handle} once its current turn ends", {
                handle: receiver?.handle ?? "",
              })}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  submit();
                }
              }}
            />
            <button
              type="submit"
              className="button button-primary"
              disabled={!text.trim() || !to || send.busy}
            >
              {t("Send")}
            </button>
          </div>
          {send.error && <p className="inline-error">{send.error}</p>}
        </form>
      )}
    </section>
  );
}
