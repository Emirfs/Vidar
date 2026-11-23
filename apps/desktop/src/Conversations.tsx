import type {
  ChatMessage,
  ChatSummary,
  EngineId,
  PaneView,
  RunSummary,
  WorkspaceState,
} from "@cockpit/protocol";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { CallView } from "./CallView.tsx";
import { CallClient } from "./call.ts";
import { FolderPicker, lastFolder, rememberFolder } from "./FolderInput.tsx";
import {
  AgentIcon,
  ChatIcon,
  CodeIcon,
  EditIcon,
  MicIcon,
  MoreIcon,
  NewTabIcon,
  PhoneIcon,
  SendIcon,
  SparkIcon,
  SplitDownIcon,
  SplitRightIcon,
  StopIcon,
  TerminalIcon,
  TrashIcon,
} from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { MarkdownText } from "./markdown.tsx";
import { dragViewProps, type MenuEntry, type MenuItem, useMenu } from "./menu.tsx";
import { type Nav, useNav } from "./nav.tsx";
import { matchesQuery, Picker, type PickerOption } from "./Picker.tsx";
import { CARD_EVENTS, type CardHost, EventCard, type EventIndex, indexEvents, Plan } from "./RunView.tsx";
import { type Ack, type Request, useStore } from "./store.tsx";
import {
  ENGINE_LABEL,
  FORWARD_LABEL,
  folderLabel,
  gatewayPaired,
  isTeam,
  needsYou,
  runPlace,
  ScopeFilter,
  type Session,
  StatusMark,
  toggleForward,
  useAction,
  useScope,
} from "./ui.tsx";
import { type Speaker, useRecorder, useSpeaker } from "./voice.ts";

/** The model the last chat was started or continued with, offered first for a new chat. */
const LAST_CHAT_MODEL_KEY = "cockpit.lastChatModel";

const DAY_MS = 86_400_000;

/** Groups chats by the day of their last message, the way chat apps list history. */
function groupLabel(iso: string, now: Date): string {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const at = Date.parse(iso);
  if (at >= startOfToday) return "Today";
  if (at >= startOfToday - DAY_MS) return "Yesterday";
  if (at >= startOfToday - 7 * DAY_MS) return "Previous 7 days";
  if (at >= startOfToday - 30 * DAY_MS) return "Previous 30 days";
  return new Date(at).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/** The ways to open a conversation, for its menu: each matches a click modifier or a drop zone. */
function openEntries(view: PaneView, open: Nav["open"]): MenuEntry[] {
  return [
    { label: "Open", icon: <ChatIcon />, run: () => open(view, "here") },
    { label: "Open in new tab", icon: <NewTabIcon />, run: () => open(view, "tab") },
    { label: "Open on the right", icon: <SplitRightIcon />, run: () => open(view, "right") },
    { label: "Open below", icon: <SplitDownIcon />, run: () => open(view, "down") },
  ];
}

/** Hover buttons on a list row: open beside the current pane, and the row's menu. */
function RowButtons({ view, entries }: { view: PaneView; entries: MenuEntry[] }) {
  const { open } = useNav();
  const menu = useMenu();
  return (
    <div className="chat-item-actions">
      <IconButton label="Open on the right" combo="shift+click" onClick={() => open(view, "right")}>
        <SplitRightIcon />
      </IconButton>
      <IconButton label="More" onClick={(event) => menu.below(event, entries)}>
        <MoreIcon />
      </IconButton>
    </div>
  );
}

/** The row menu's forward switch, while a Telegram or WhatsApp chat is paired. */
function forwardEntries(
  session: Session,
  workspace: WorkspaceState | undefined,
  request: (request: Request) => Promise<Ack>,
): MenuItem[] {
  if (!gatewayPaired(workspace)) return [];
  return [
    {
      label: session.item.forward ? "Stop sending to Telegram/WhatsApp" : FORWARD_LABEL,
      icon: <SendIcon />,
      run: () => void request(toggleForward(session)),
    },
  ];
}

/**
 * The header switch that sends a chat's or run's answers to the paired Telegram and WhatsApp chats. Shown
 * only while one is paired: without one it would change nothing.
 */
export function ForwardButton({ view }: { view: PaneView }) {
  const { workspace, request } = useStore();
  const chat = view.page === "chat" ? workspace?.chats.find((c) => c.id === view.chatId) : undefined;
  const run = view.page === "run" ? workspace?.runs.find((r) => r.id === view.runId) : undefined;
  const session: Session | undefined = chat
    ? { kind: "chat", item: chat }
    : run
      ? { kind: "run", item: run }
      : undefined;
  if (!session || !gatewayPaired(workspace)) return null;
  return (
    <IconButton
      label={FORWARD_LABEL}
      pressed={session.item.forward}
      onClick={() => void request(toggleForward(session))}
    >
      <SendIcon />
    </IconButton>
  );
}

function ChatListItem({
  chat,
  active,
  unseen,
  renaming,
  onRenameDone,
}: {
  chat: ChatSummary;
  active: boolean;
  unseen: boolean;
  renaming: boolean;
  onRenameDone: () => void;
}) {
  const { request, workspace } = useStore();
  const { view, go, open, renameChat } = useNav();
  const menu = useMenu();
  const target: PaneView = { page: "chat", chatId: chat.id };
  const entries: MenuEntry[] = [
    ...openEntries(target, open),
    null,
    { label: "Rename", icon: <EditIcon />, run: () => renameChat(chat.id) },
    ...forwardEntries({ kind: "chat", item: chat }, workspace, request),
    { label: "Delete", icon: <TrashIcon />, danger: true, run: () => setConfirming(true) },
  ];
  const [title, setTitle] = useState(chat.title);
  const [confirming, setConfirming] = useState(false);
  const rename = useAction(() => request({ type: "chat_rename", chatId: chat.id, title }), onRenameDone);
  const remove = useAction(
    () => request({ type: "chat_delete", chatId: chat.id }),
    () => {
      if (view.page === "chat" && view.chatId === chat.id) go({ page: "new" });
    },
  );

  useEffect(() => {
    if (renaming) setTitle(chat.title);
  }, [renaming, chat.title]);

  if (renaming) {
    return (
      <form
        className="chat-item chat-item-editing"
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim()) void rename.trigger();
        }}
      >
        <input
          // biome-ignore lint/a11y/noAutofocus: rename was just asked for; the field is the point.
          autoFocus
          value={title}
          aria-label="Chat title"
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onRenameDone();
          }}
          onBlur={() => (title.trim() && title !== chat.title ? void rename.trigger() : onRenameDone())}
        />
      </form>
    );
  }

  return (
    <div className="chat-item" aria-current={active ? "page" : undefined}>
      <button
        type="button"
        className="chat-item-main"
        title={chat.title}
        onClick={(event) => open(target, event)}
        onContextMenu={menu.onContextMenu(entries)}
        {...dragViewProps(target)}
      >
        {chat.status !== "idle" && <StatusMark status={chat.status} />}
        <span className="chat-item-title">{chat.title}</span>
        {unseen && <span className="unseen-dot" title="New since you last looked" />}
      </button>
      {confirming ? (
        <div className="chat-item-actions chat-item-confirm">
          <button
            type="button"
            className="link-button link-danger"
            disabled={remove.busy}
            onClick={() => void remove.trigger()}
          >
            Delete
          </button>
          <button type="button" className="link-button" onClick={() => setConfirming(false)}>
            Keep
          </button>
        </div>
      ) : (
        <RowButtons view={target} entries={entries} />
      )}
      {(remove.error ?? rename.error) && (
        <span className="inline-error" role="alert">
          {remove.error ?? rename.error}
        </span>
      )}
    </div>
  );
}

/** An agent run in the list: its status, title and where it works. */
function RunListItem({ run, active, unseen }: { run: RunSummary; active: boolean; unseen: boolean }) {
  const { workspace, request } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const target: PaneView = { page: "run", runId: run.id };
  const forward = forwardEntries({ kind: "run", item: run }, workspace, request);
  const entries: MenuEntry[] = [
    ...openEntries(target, open),
    ...(forward.length > 0 ? [null, ...forward] : []),
  ];
  return (
    <div className="chat-item" aria-current={active ? "page" : undefined}>
      <button
        type="button"
        className="chat-item-main"
        title={`${run.title}\n${ENGINE_LABEL[run.engine]} · ${run.cwd}`}
        onClick={(event) => open(target, event)}
        onContextMenu={menu.onContextMenu(entries)}
        {...dragViewProps(target)}
      >
        <StatusMark status={run.status} />
        <span className="chat-item-title">{run.title}</span>
        <span className="chat-item-place">{runPlace(run, workspace)}</span>
        {unseen && <span className="unseen-dot" title="New since you last looked" />}
      </button>
      <RowButtons view={target} entries={entries} />
    </div>
  );
}

/**
 * Every conversation in one list, newest activity first: chats and agent runs side by side, the way
 * herdr lists its agents. A run waiting for an answer keeps its amber mark; anything that moved while
 * it was not on screen gets a dot until it is looked at (herdr's "done" before "idle").
 */
export function ConversationList({
  visibleIds,
  focusedId: activeId,
  renamingId,
  onRenameDone,
}: {
  /** Conversations shown in a pane of the active tab right now: they count as seen. */
  visibleIds: ReadonlySet<string>;
  /** The conversation in the focused pane. */
  focusedId?: string;
  renamingId?: string;
  onRenameDone: () => void;
}) {
  const { workspace } = useStore();
  const { seen, markSeen } = useSeen();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useScope("conversations");
  const me = workspace?.team.me.userId;

  const sessions = useMemo(
    () =>
      [
        ...(workspace?.chats ?? []).map((item): Session => ({ kind: "chat", item })),
        ...(workspace?.runs ?? []).map((item): Session => ({ kind: "run", item })),
      ]
        .filter(({ item }) => scope === "all" || !isTeam(workspace) || item.ownerUserId === me)
        .sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt)),
    [workspace, scope, me],
  );

  // What is on screen is seen, including what arrives while it is open.
  useEffect(() => {
    for (const { item } of sessions) if (visibleIds.has(item.id)) markSeen(item.id, item.updatedAt);
  }, [sessions, visibleIds, markSeen]);

  const isUnseen = ({ kind, item }: Session) => {
    // Work in progress is not news yet, and a run waiting on you already shows its amber mark.
    const busy =
      kind === "run"
        ? !["idle", "done", "failed", "interrupted"].includes(item.status)
        : item.status === "working";
    return !busy && !visibleIds.has(item.id) && item.updatedAt > (seen.at[item.id] ?? seen.since);
  };

  const now = new Date();
  const needle = query.trim().toLocaleLowerCase();
  // Runs waiting on an answer or a follow-up are pinned on top, with their count: what used to be the
  // badge on Runs. The rest is grouped by day.
  const waiting: Session[] = [];
  const groups = new Map<string, Session[]>();
  for (const session of sessions) {
    const place = session.kind === "run" ? runPlace(session.item, workspace) : "";
    if (needle && !`${session.item.title} ${place}`.toLocaleLowerCase().includes(needle)) continue;
    if (session.kind === "run" && needsYou(session.item)) {
      waiting.push(session);
      continue;
    }
    const label = groupLabel(session.item.updatedAt, now);
    groups.set(label, [...(groups.get(label) ?? []), session]);
  }
  const sections: { label: string; items: Session[]; waiting?: true }[] = [
    ...(waiting.length > 0 ? [{ label: "Waiting for you", items: waiting, waiting: true as const }] : []),
    ...[...groups].map(([label, items]) => ({ label, items })),
  ];

  return (
    <div className="conversation-list">
      <input
        type="search"
        className="chat-search"
        value={query}
        placeholder="Filter conversations"
        aria-label="Search conversations"
        onChange={(event) => setQuery(event.target.value)}
      />
      <ScopeFilter workspace={workspace} scope={scope} onChange={setScope} />
      <div className="chat-groups">
        {sessions.length === 0 && (
          <p className="muted chat-list-empty">Your chats and agent runs will appear here.</p>
        )}
        {sessions.length > 0 && sections.length === 0 && (
          <p className="muted chat-list-empty">Nothing matches.</p>
        )}
        {sections.map(({ label, items, waiting: pinned }) => (
          <section key={label} className="chat-group" data-waiting={pinned}>
            <h2 className="nav-group-label">
              {label}
              {pinned && (
                <span className="nav-badge" title={`${items.length} waiting for an answer or a follow-up`}>
                  {items.length}
                </span>
              )}
            </h2>
            {items.map((session) =>
              session.kind === "chat" ? (
                <ChatListItem
                  key={session.item.id}
                  chat={session.item}
                  active={session.item.id === activeId}
                  unseen={isUnseen(session)}
                  renaming={session.item.id === renamingId}
                  onRenameDone={onRenameDone}
                />
              ) : (
                <RunListItem
                  key={session.item.id}
                  run={session.item}
                  active={session.item.id === activeId}
                  unseen={isUnseen(session)}
                />
              ),
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function MessageView({
  message,
  host,
  index,
  speaker,
}: {
  message: ChatMessage;
  host: CardHost;
  index: EventIndex;
  speaker: Speaker;
}) {
  switch (message.role) {
    case "user":
      return (
        <li className="chat-msg chat-msg-user">
          <div className="chat-bubble">{message.text}</div>
        </li>
      );
    case "assistant":
      // An answer that only called tools has no text: its tool cards follow.
      if (message.text === "") return null;
      return (
        <li className="chat-msg chat-msg-assistant">
          <MarkdownText text={message.text} />
          <div className="chat-msg-meta">
            {message.model && <span>{message.model}</span>}
            <button
              type="button"
              className="link-button"
              onClick={() => void navigator.clipboard.writeText(message.text)}
            >
              Copy
            </button>
            <button
              type="button"
              className="link-button"
              disabled={speaker.loading === String(message.seq)}
              onClick={() => void speaker.speak(String(message.seq), message.text)}
            >
              {speaker.playing === String(message.seq)
                ? "Stop reading"
                : speaker.loading === String(message.seq)
                  ? "Preparing…"
                  : "Read aloud"}
            </button>
          </div>
        </li>
      );
    case "event":
      return message.event && CARD_EVENTS[message.event.kind] ? (
        <li className="chat-event">
          <EventCard host={host} event={message.event} index={index} />
        </li>
      ) : null;
    case "error":
      return (
        <li className="timeline-error" role="alert">
          {message.text}
        </li>
      );
    case "note":
      return <li className="timeline-note">{message.text}</li>;
  }
}

/**
 * The model chip: the model's name (and the account, when one is chosen), opening a searchable list grouped
 * by provider with the last used model first. A model the accounts no longer offer stays visible as
 * unavailable; a provider whose every account needs a login or is rate-limited is marked. When the model's
 * provider has more than one account, the account choice sits under the list.
 */
function ModelPicker({
  value,
  accountId,
  onChange,
  onAccount,
}: {
  value: string;
  accountId: string;
  onChange: (ref: string) => void;
  onAccount: (accountId: string) => void;
}) {
  const { models, workspace } = useStore();
  const accountsOf = (provider: string | undefined) =>
    (workspace?.accounts ?? []).filter((a) => a.provider === provider);
  const providerName = (id: string) => workspace?.providers.find((p) => p.id === id)?.name ?? id;
  const now = new Date().toISOString();
  /** Why a provider's models may not answer now, when every one of its accounts is held up. */
  const held = (provider: string): string | undefined => {
    const list = accountsOf(provider);
    if (list.length === 0) return undefined;
    if (list.every((a) => a.needsLogin)) return "Needs login";
    if (list.every((a) => a.needsLogin || (a.limitedUntil !== undefined && a.limitedUntil > now)))
      return "Rate-limited";
    return undefined;
  };
  const current = models.find((m) => m.ref === value);
  const accounts = accountsOf(current?.provider);
  const account = accounts.find((a) => a.id === accountId);
  const last = localStorage.getItem(LAST_CHAT_MODEL_KEY);
  const radioName = useId();

  return (
    <Picker
      label="Model"
      chip={
        current ? (account ? `${current.name} · ${account.label}` : current.name) : value || "Pick a model"
      }
      chipTitle={current ? `${providerName(current.provider)} · ${current.name}` : "Pick a model"}
      icon={<SparkIcon />}
      placeholder="Search models"
      current={value}
      options={(query) => {
        const list: PickerOption[] = [];
        if (value && !current)
          list.push({
            id: `gone:${value}`,
            value,
            label: value,
            hint: "Unavailable",
            group: "Chosen",
            disabled: true,
          });
        const lastModel = models.find((m) => m.ref === last);
        if (lastModel)
          list.push({
            id: `last:${lastModel.ref}`,
            value: lastModel.ref,
            label: lastModel.name,
            hint: held(lastModel.provider) ?? providerName(lastModel.provider),
            group: "Last used",
          });
        for (const model of models)
          list.push({
            id: model.ref,
            value: model.ref,
            label: model.name,
            ...(held(model.provider) ? { hint: held(model.provider) } : {}),
            group: providerName(model.provider),
          });
        const typed = query.trim();
        return typed ? list.filter((o) => matchesQuery(`${o.label} ${o.group} ${o.value}`, typed)) : list;
      }}
      onPick={(option) => {
        if (option.value && option.value !== value) onChange(option.value);
      }}
      footer={(close) =>
        accounts.length > 1 && (
          <fieldset className="picker-accounts">
            <legend>Account for {providerName(current?.provider ?? "")}</legend>
            {[{ id: "", label: "Any account" }, ...accounts].map((a) => (
              <label key={a.id || "any"} className="chip chip-choice">
                <input
                  type="radio"
                  className="visually-hidden"
                  name={radioName}
                  checked={accountId === a.id}
                  onChange={() => onAccount(a.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      close();
                    }
                  }}
                />
                {a.label}
              </label>
            ))}
          </fieldset>
        )
      }
    />
  );
}

function Composer({
  chat,
  initialModel,
  withModel = true,
  modes,
  leading,
  placeholder,
  onSend,
  onSent,
  onCall,
}: {
  chat?: ChatSummary;
  initialModel: string;
  /** False for engines that pick their own model (Claude Code, omp). */
  withModel?: boolean;
  /** A row under the text, e.g. the start screen's mode chips. */
  modes?: ReactNode;
  /** Chips shown first in the bar, before the model, e.g. the folder. */
  leading?: ReactNode;
  placeholder: string;
  /** Builds the request for the text and the chosen model and account; the composer clears on success. */
  onSend: (text: string, model: string, accountId: string) => Request;
  onSent?: (ack: Ack) => void;
  /** Starts a call with the chat's agent (chats only). */
  onCall?: () => void;
}) {
  const { request } = useStore();
  const [text, setText] = useState("");
  const [model, setModel] = useState(initialModel);
  const [accountId, setAccountId] = useState(chat?.accountId ?? "");
  const textRef = useRef<HTMLTextAreaElement>(null);
  const recorder = useRecorder((heard) => {
    setText((now) => (now.trim() ? `${now.trimEnd()} ${heard}` : heard));
    textRef.current?.focus();
  });
  // Waiting on an approval or a question counts too: the agent's turn is not over.
  const working = chat !== undefined && chat.status !== "idle";

  const send = useAction(
    () => request(onSend(text.trim(), model, accountId)),
    (ack) => {
      setText("");
      if (model) localStorage.setItem(LAST_CHAT_MODEL_KEY, model);
      onSent?.(ack);
    },
  );
  const stop = useAction(() => request({ type: "chat_stop", chatId: chat?.id ?? "" }));

  // Grows with its text up to a cap, like chat apps.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measure on every text change.
  useEffect(() => {
    const area = textRef.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, 240)}px`;
  }, [text]);

  const canSend = Boolean(text.trim() && (model || !withModel) && !working && !send.busy);
  const submit = () => {
    if (canSend) void send.trigger();
  };

  return (
    <form
      className="chat-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={textRef}
        value={text}
        rows={1}
        placeholder={placeholder}
        aria-label="Message"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      />
      {modes}
      <div className="chat-composer-bar">
        {leading}
        {withModel && (
          <ModelPicker
            value={model}
            accountId={accountId}
            onChange={(ref) => {
              setModel(ref);
              setAccountId("");
            }}
            onAccount={setAccountId}
          />
        )}
        {(send.error ?? stop.error ?? recorder.error) && (
          <span className="inline-error" role="alert">
            {send.error ?? stop.error ?? recorder.error}
          </span>
        )}
        <span className="chat-composer-hint muted">
          {recorder.state === "recording"
            ? "Listening… press the square to stop"
            : recorder.state === "transcribing"
              ? "Turning speech into text on this computer…"
              : "Enter to send · Shift+Enter for a new line"}
        </span>
        <IconButton
          label={recorder.state === "recording" ? "Stop recording" : "Speak instead of typing"}
          tipSide="above"
          className={recorder.state === "recording" ? "mic-button mic-recording" : "mic-button"}
          pressed={recorder.state === "recording"}
          onClick={() => {
            if (recorder.state === "recording") recorder.stop();
            else if (recorder.state === "idle") void recorder.start();
          }}
        >
          {recorder.state === "recording" ? <StopIcon /> : <MicIcon />}
        </IconButton>
        {onCall && (
          <IconButton label="Call: talk with the agent" tipSide="above" onClick={onCall}>
            <PhoneIcon />
          </IconButton>
        )}
        {working ? (
          <button
            type="button"
            className="button button-secondary"
            disabled={stop.busy}
            onClick={() => void stop.trigger()}
          >
            Stop
          </button>
        ) : (
          <button type="submit" className="button button-primary" disabled={!canSend}>
            Send
          </button>
        )}
      </div>
    </form>
  );
}

function Conversation({ chat }: { chat: ChatSummary }) {
  const { chatMessages, drafts, openChat, workspace, request, onCallEvent } = useStore();
  const messages = chatMessages.get(chat.id);
  const draft = drafts.get(chat.id);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const home = workspace?.homeDir;
  const [folder, setFolder] = useState(() => folderLabel(chat.cwd, home));
  const host: CardHost = { kind: "chat", chat };
  const events = useMemo(() => (messages ?? []).flatMap((m) => (m.event ? [m.event] : [])), [messages]);
  const index = useMemo(() => indexEvents(events), [events]);
  const plan = events.findLast((event) => event.kind === "todo");
  const speaker = useSpeaker();
  const [call, setCall] = useState<CallClient>();

  // A call ends with the view it was started from.
  useEffect(() => () => call?.end(), [call]);

  useEffect(() => {
    openChat(chat.id);
    stick.current = true;
  }, [chat.id, openChat]);

  // The folder the chat moved to (by this window or another) replaces what was typed.
  useEffect(() => setFolder(folderLabel(chat.cwd, home)), [chat.cwd, home]);

  // Follows the answer while the reader is at the bottom; leaves them alone once they scroll up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow new messages and draft text.
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages?.length, draft]);

  return (
    <>
      <div
        ref={scroller}
        className="chat-scroll"
        onScroll={(event) => {
          const el = event.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {plan?.kind === "todo" && plan.items.length > 0 && <Plan items={plan.items} />}
        <ol className="chat-thread">
          {messages === undefined && <li className="muted">Loading the chat…</li>}
          {messages?.map((message) => (
            <MessageView key={message.seq} message={message} host={host} index={index} speaker={speaker} />
          ))}
          {chat.status === "working" && (
            <li className="chat-msg chat-msg-assistant" aria-live="polite">
              {draft ? (
                <MarkdownText text={draft} className="chat-draft" />
              ) : (
                <p className="working-line">
                  <StatusMark status="working" />
                  Working…
                </p>
              )}
            </li>
          )}
          {speaker.error && (
            <li className="timeline-error" role="alert">
              {speaker.error}
            </li>
          )}
        </ol>
      </div>
      <Composer
        key={chat.id}
        chat={chat}
        initialModel={chat.model}
        leading={<FolderPicker value={folder} onChange={setFolder} />}
        placeholder="Reply…"
        onSend={(text, model, accountId) => {
          const cwd = folder.trim() || "~";
          return {
            type: "chat_send",
            chatId: chat.id,
            text,
            ...(model === chat.model ? {} : { model }),
            ...(accountId === (chat.accountId ?? "") ? {} : { accountId }),
            ...(cwd === folderLabel(chat.cwd, home) ? {} : { cwd }),
          };
        }}
        // The click itself creates the call: browsers play audio only after a user gesture.
        onCall={() => setCall(new CallClient(chat.id, request, onCallEvent))}
      />
      {call && <CallView chat={chat} call={call} onClose={() => setCall(undefined)} />}
    </>
  );
}

/** What a new conversation starts: a chat with cockpit's assistant, or an engine's run. Both work in a folder. */
type StartMode = "chat" | EngineId;
const START_MODE_KEY = "cockpit.startMode";
const START_MODES: readonly StartMode[] = ["chat", "cockpit", "claude", "omp"];
const MODE_ICON: Record<StartMode, ReactNode> = {
  chat: <ChatIcon />,
  cockpit: <AgentIcon />,
  claude: <CodeIcon />,
  omp: <TerminalIcon />,
};

/**
 * What the start screen starts, as a row of chips (native radios, so the arrow keys move between them). An
 * engine that cannot run here is disabled, with its reason as the tooltip.
 */
function ModeChips({ mode, onChange }: { mode: StartMode; onChange: (mode: StartMode) => void }) {
  const { workspace } = useStore();
  const name = useId();
  const choices = [
    { id: "chat" as StartMode, label: "Chat", ok: true, reason: "Talk with cockpit's assistant" },
    ...(workspace?.engines ?? []).map((e) => ({
      id: e.id,
      label: e.id === "cockpit" ? "cockpit agent" : e.label,
      ok: e.ok,
      reason: e.ok ? `Start a ${e.id === "cockpit" ? "cockpit agent" : e.label} run` : e.reason,
    })),
  ];
  return (
    <fieldset className="mode-chips">
      <legend className="visually-hidden">Start a</legend>
      {choices.map((choice) => (
        <label
          key={choice.id}
          className="chip chip-choice"
          title={choice.ok ? choice.reason : (choice.reason ?? "Not available on this computer")}
          data-disabled={!choice.ok || undefined}
        >
          <input
            type="radio"
            className="visually-hidden"
            name={name}
            value={choice.id}
            checked={mode === choice.id}
            disabled={!choice.ok}
            onChange={() => onChange(choice.id)}
          />
          {MODE_ICON[choice.id]}
          {choice.label}
        </label>
      ))}
    </fieldset>
  );
}

/**
 * The start screen. Like opening a terminal: type, and it starts. Chats and agents work in a folder (the
 * last one used, else home). No project has to exist first.
 */
export function NewConversation() {
  const { models, workspace } = useStore();
  const { go, addAccount } = useNav();
  const engines = workspace?.engines ?? [];
  const [mode, setMode] = useState<StartMode>(() => {
    const stored = localStorage.getItem(START_MODE_KEY);
    return START_MODES.find((m) => m === stored) ?? "chat";
  });
  const [folder, setFolder] = useState(lastFolder);
  const initialModel = useMemo(() => {
    const last = localStorage.getItem(LAST_CHAT_MODEL_KEY) ?? localStorage.getItem("cockpit.lastModel");
    return last && models.some((m) => m.ref === last) ? last : (models[0]?.ref ?? "");
  }, [models]);
  const usesModels = mode === "chat" || mode === "cockpit";
  const engine = engines.find((e) => e.id === mode);

  const leading = <FolderPicker value={folder} onChange={setFolder} />;

  return (
    <div className="chat-start">
      {usesModels && models.length === 0 ? (
        <div className="empty">
          <strong>Add a model account to chat or to use cockpit's agent.</strong>
          <span className="muted">
            An API key, a subscription login or a local server (Ollama, LM Studio). Claude Code and omp use
            their own sign-in.
          </span>
          <div>
            <button type="button" className="button button-primary" onClick={addAccount}>
              Add account
            </button>
          </div>
        </div>
      ) : (
        <div className="chat-welcome">
          <h1>{mode === "chat" ? "What's on your mind?" : "What should the agent do?"}</h1>
          <p className="muted">
            {mode === "chat"
              ? "cockpit's assistant reads and searches this folder by itself; it asks before it changes files or runs commands."
              : `${mode === "cockpit" ? "cockpit's agent" : ENGINE_LABEL[mode]} works in this folder, like a terminal opened there.`}
          </p>
        </div>
      )}
      {engine && !engine.ok && (
        <p className="inline-error" role="alert">
          {engine.reason ?? "This engine is not available."}
        </p>
      )}
      <Composer
        key={initialModel}
        initialModel={initialModel}
        withModel={usesModels}
        modes={<ModeChips mode={mode} onChange={setMode} />}
        leading={leading}
        placeholder={mode === "chat" ? "Ask anything…" : "Describe the task…"}
        onSend={(text, model, accountId): Request => {
          const cwd = folder.trim() || "~";
          return mode === "chat"
            ? { type: "chat_create", text, model, cwd, ...(accountId ? { accountId } : {}) }
            : {
                type: "run_start",
                engine: mode,
                cwd,
                prompt: text,
                ...(mode === "cockpit" ? { model, ...(accountId ? { accountId } : {}) } : {}),
              };
        }}
        onSent={(ack) => {
          localStorage.setItem(START_MODE_KEY, mode);
          if (!ack.createdId) return;
          rememberFolder(folder.trim() || "~");
          go(
            mode === "chat" ? { page: "chat", chatId: ack.createdId } : { page: "run", runId: ack.createdId },
          );
        }}
      />
    </div>
  );
}

const SEEN_KEY = "cockpit.seen";
/** When each conversation was last looked at; activity after that shows a dot (herdr's done vs idle). */
interface SeenState {
  /** Anything not looked at since before this client first ran counts as seen. */
  since: string;
  at: Record<string, string>;
}

function useSeen() {
  const [seen, setSeen] = useState<SeenState>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "null");
      if (stored && typeof stored === "object" && "since" in stored && "at" in stored)
        return stored as SeenState;
    } catch {}
    const fresh: SeenState = { since: new Date().toISOString(), at: {} };
    localStorage.setItem(SEEN_KEY, JSON.stringify(fresh));
    return fresh;
  });
  const markSeen = useCallback((id: string, updatedAt: string) => {
    setSeen((current) => {
      if ((current.at[id] ?? current.since) >= updatedAt) return current;
      const next = { ...current, at: { ...current.at, [id]: updatedAt } };
      localStorage.setItem(SEEN_KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  return { seen, markSeen };
}

/** A chat in a pane; a chat that is gone (deleted, or past the list's limit) says so. */
export function ChatPane({ chatId }: { chatId: string }) {
  const { workspace } = useStore();
  const { go } = useNav();
  const chat = workspace?.chats.find((c) => c.id === chatId);
  if (chat) return <Conversation chat={chat} />;
  return (
    <div className="chat-start">
      <p className="chat-welcome muted">
        {workspace ? "This chat was deleted or is older than the list keeps." : "Connecting…"}
      </p>
      {workspace && (
        <button type="button" className="button button-secondary" onClick={() => go({ page: "new" })}>
          New conversation
        </button>
      )}
    </div>
  );
}
