import type {
  ChatMessage,
  ChatSearchHit,
  ChatSummary,
  EngineId,
  HelperView,
  PaneView,
  RunSummary,
  WorkspaceState,
} from "@cockpit/protocol";
import { isBusy } from "@cockpit/protocol";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useState } from "react";
import { ChatAgents } from "./AgentFollow.tsx";
import { ArtifactPanel, useArtifactAutoOpen, useShownArtifact } from "./Artifacts.tsx";
import { ChatDrawing } from "./CadPanel.tsx";
import { CallView } from "./CallView.tsx";
import { Composer, LAST_CHAT_MODEL_KEY } from "./Composer.tsx";
import { CallClient } from "./call.ts";
import { FolderPicker, lastFolder, rememberFolder } from "./FolderInput.tsx";
import { locale, msg, t } from "./i18n.tsx";
import {
  AgentIcon,
  ChatIcon,
  CodeIcon,
  EditIcon,
  MoreIcon,
  NewTabIcon,
  SendIcon,
  SparkIcon,
  SplitDownIcon,
  SplitRightIcon,
  TerminalIcon,
  TrashIcon,
} from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { MarkdownText } from "./markdown.tsx";
import { dragViewProps, type MenuEntry, type MenuItem, useMenu } from "./menu.tsx";
import { type Nav, useNav } from "./nav.tsx";
import { forgetStart, pendingStart, startLike } from "./newStart.ts";
import { ChatPreview } from "./PreviewPane.tsx";
import {
  AgentMessage,
  CARD_EVENTS,
  type CardHost,
  EventCard,
  type EventIndex,
  FailureHint,
  indexEvents,
  Plan,
  ThreadScroll,
  UserMessage,
} from "./RunView.tsx";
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
import { type Speaker, useSpeaker } from "./voice.ts";
import { type FlowEntry, FlowLayout, useFlowOpen, WorkflowPanel } from "./WorkflowPanel.tsx";

const DAY_MS = 86_400_000;

/** Groups chats by the day of their last message, the way chat apps list history. */
function groupLabel(iso: string, now: Date): string {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const at = Date.parse(iso);
  if (at >= startOfToday) return t("Today");
  if (at >= startOfToday - DAY_MS) return t("Yesterday");
  if (at >= startOfToday - 7 * DAY_MS) return t("Previous 7 days");
  if (at >= startOfToday - 30 * DAY_MS) return t("Previous 30 days");
  return new Date(at).toLocaleDateString(locale(), { month: "long", year: "numeric" });
}

/** The ways to open a conversation, for its menu: each matches a click modifier or a drop zone. */
function openEntries(view: PaneView, open: Nav["open"]): MenuEntry[] {
  return [
    { label: t("Open"), icon: <ChatIcon />, run: () => open(view, "here") },
    { label: t("Open in new tab"), icon: <NewTabIcon />, run: () => open(view, "tab") },
    { label: t("Open on the right"), icon: <SplitRightIcon />, run: () => open(view, "right") },
    { label: t("Open below"), icon: <SplitDownIcon />, run: () => open(view, "down") },
  ];
}

/** Hover buttons on a list row: open beside the current pane, and the row's menu. */
function RowButtons({ view, entries }: { view: PaneView; entries: MenuEntry[] }) {
  const { open } = useNav();
  const menu = useMenu();
  return (
    <div className="chat-item-actions">
      <IconButton label={t("Open on the right")} combo="shift+click" onClick={() => open(view, "right")}>
        <SplitRightIcon />
      </IconButton>
      <IconButton label={t("More")} onClick={(event) => menu.below(event, entries)}>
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
      label: session.item.forward ? t("Stop sending to Telegram/WhatsApp") : t(FORWARD_LABEL),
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
      label={t(FORWARD_LABEL)}
      pressed={session.item.forward}
      onClick={() => void request(toggleForward(session))}
    >
      <SendIcon />
    </IconButton>
  );
}

function ChatListItem({
  chat,
  meta,
  live,
  active,
  unseen,
  renaming,
  onRenameDone,
}: {
  chat: ChatSummary;
  /** The second line: where it works and when it last moved. */
  meta: string;
  /** A Claude Code session being written right now. */
  live: boolean;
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
    { label: t("Rename"), icon: <EditIcon />, run: () => renameChat(chat.id) },
    ...forwardEntries({ kind: "chat", item: chat }, workspace, request),
    { label: t("Delete"), icon: <TrashIcon />, danger: true, run: () => setConfirming(true) },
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
          aria-label={t("Chat title")}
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
        {chat.status !== "idle" ? <StatusMark status={chat.status} /> : live && <span className="live-dot" />}
        <span className="chat-item-text">
          <span className="chat-item-title">{chat.title}</span>
          <span className="chat-item-meta">{meta}</span>
        </span>
        {unseen && <span className="unseen-dot" title={t("New since you last looked")} />}
      </button>
      {confirming ? (
        <div className="chat-item-actions chat-item-confirm">
          <button
            type="button"
            className="link-button link-danger"
            disabled={remove.busy}
            onClick={() => void remove.trigger()}
          >
            {t("Delete")}
          </button>
          <button type="button" className="link-button" onClick={() => setConfirming(false)}>
            {t("Keep")}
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
      <HelperList helpers={chat.helpers} />
    </div>
  );
}

const HELPER_STATUS = {
  working: { mark: "working", label: msg("working") },
  done: { mark: "idle", label: msg("done") },
  failed: { mark: "failed", label: msg("failed") },
} as const;

/**
 * A conversation's helper agents, indented under it while they work. Finished ones fade out over the
 * time the service keeps listing them; a negative delay starts the fade where it already is.
 */
function HelperList({ helpers }: { helpers: readonly HelperView[] }) {
  if (helpers.length === 0) return null;
  const now = Date.now();
  return (
    <ul className="helper-list" aria-label={t("Helper agents")}>
      {helpers.map((helper) => (
        <li
          key={`${helper.name}@${helper.startedAt}`}
          className="helper-item"
          data-status={helper.status}
          style={
            helper.endedAt === undefined
              ? undefined
              : { animationDelay: `-${Math.max(0, now - Date.parse(helper.endedAt))}ms` }
          }
        >
          <StatusMark status={HELPER_STATUS[helper.status].mark} />
          <span className="helper-name">{helper.name}</span>
          <span className="helper-status">{t(HELPER_STATUS[helper.status].label)}</span>
        </li>
      ))}
    </ul>
  );
}

/** An agent run in the list: its status, title and where it works. */
function RunListItem({
  run,
  meta,
  active,
  unseen,
}: {
  run: RunSummary;
  meta: string;
  active: boolean;
  unseen: boolean;
}) {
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
        <span className="chat-item-text">
          <span className="chat-item-title">{run.title}</span>
          <span className="chat-item-meta">{meta}</span>
        </span>
        {unseen && <span className="unseen-dot" title={t("New since you last looked")} />}
      </button>
      <RowButtons view={target} entries={entries} />
      <HelperList helpers={run.helpers} />
    </div>
  );
}

/** Which conversations the list shows: those started here, or those imported from one source. */
type ListTab = "here" | NonNullable<ChatSummary["imported"]>["source"];
const LIST_TABS: readonly ListTab[] = ["here", "claude-code", "claude"];
const LIST_TAB_KEY = "cockpit.recents.tab";
/** A Claude Code session written to this recently counts as going on now. */
const LIVE_MS = 2 * 60_000;

function tabOf(session: Session): ListTab {
  return session.kind === "chat" && session.item.imported ? session.item.imported.source : "here";
}

/** A tab's name: cockpit's own, or the product a chat was imported from. Product names stay as they are. */
function tabLabel(tab: ListTab): string {
  return tab === "here" ? "cockpit" : tab === "claude-code" ? "Claude Code" : "Claude";
}

/** Whether a Claude Code session is being written right now (followed live, ADR 0029 §4). */
function isLive(session: Session, now: number): boolean {
  return (
    session.kind === "chat" &&
    session.item.imported?.source === "claude-code" &&
    now - Date.parse(session.item.updatedAt) < LIVE_MS
  );
}

/** When a row last moved: the time today, the day before that. */
function rowTime(iso: string, now: Date): string {
  const at = new Date(iso);
  const today = at.toDateString() === now.toDateString();
  return today
    ? at.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
    : at.toLocaleDateString(locale(), {
        day: "numeric",
        month: "short",
        ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
      });
}

/** The last part of a folder, for a row's second line: `~/GitHub/cockpit` reads as `cockpit`. */
function folderName(path: string, home: string | undefined): string {
  const label = folderLabel(path, home);
  if (label === "~") return "~";
  return label.split(/[\\/]/).filter(Boolean).at(-1) ?? label;
}

/**
 * The conversations, newest activity first, in tabs: those started here (chats and agent runs side by side,
 * the way herdr lists its agents) and those imported from Claude Code or Claude, so dozens of imported
 * sessions never bury the work of the day. A run waiting for an answer is pinned on top with its amber mark;
 * anything that moved while it was not on screen gets a dot until it is looked at.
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
  /** Messages of imported chats the filter found (ADR 0025): with some, the list is not "nothing". */
  const [importedHits, setImportedHits] = useState(0);
  const [scope, setScope] = useScope("conversations");
  const [chosenTab, setChosenTab] = useState<ListTab>(() => {
    try {
      const saved = localStorage.getItem(LIST_TAB_KEY);
      return LIST_TABS.find((tab) => tab === saved) ?? "here";
    } catch {
      return "here";
    }
  });
  const chooseTab = (tab: ListTab) => {
    setChosenTab(tab);
    try {
      localStorage.setItem(LIST_TAB_KEY, tab);
    } catch {
      // Not kept; the tab stays chosen until the window closes.
    }
  };
  const me = workspace?.team.me.userId;
  const home = workspace?.homeDir;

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
    const busy = kind === "run" ? isBusy(item.status) : item.status === "working";
    return !busy && !visibleIds.has(item.id) && item.updatedAt > (seen.at[item.id] ?? seen.since);
  };

  const now = new Date();
  const needle = query.trim().toLocaleLowerCase();
  const placeOf = (session: Session) =>
    session.kind === "run" ? runPlace(session.item, workspace) : folderName(session.item.cwd, home);
  const found = needle
    ? sessions.filter((session) =>
        `${session.item.title} ${placeOf(session)}`.toLocaleLowerCase().includes(needle),
      )
    : sessions;
  // A tab shows while it holds something; cockpit's own is always there.
  const tabs = LIST_TABS.filter((tab) => tab === "here" || sessions.some((s) => tabOf(s) === tab));
  const tab = tabs.includes(chosenTab) ? chosenTab : "here";
  const counts = new Map(tabs.map((each) => [each, found.filter((s) => tabOf(s) === each).length]));
  const waitingCount = sessions.filter((s) => s.kind === "run" && needsYou(s.item)).length;
  const liveTabs = new Set(sessions.filter((s) => isLive(s, now.getTime())).map(tabOf));

  // Runs waiting on an approval or an answer are pinned on top, with their count: what used to be the
  // badge on Runs. The rest is grouped by day.
  const waiting: Session[] = [];
  const groups = new Map<string, Session[]>();
  for (const session of found) {
    if (tabOf(session) !== tab) continue;
    if (session.kind === "run" && needsYou(session.item)) {
      waiting.push(session);
      continue;
    }
    const label = groupLabel(session.item.updatedAt, now);
    groups.set(label, [...(groups.get(label) ?? []), session]);
  }
  const sections: { label: string; items: Session[]; waiting?: true }[] = [
    ...(waiting.length > 0 ? [{ label: t("Waiting for you"), items: waiting, waiting: true as const }] : []),
    ...[...groups].map(([label, items]) => ({ label, items })),
  ];
  const inTab = sessions.some((s) => tabOf(s) === tab);

  return (
    <div className="conversation-list">
      <input
        type="search"
        className="chat-search"
        value={query}
        placeholder={t("Filter conversations")}
        aria-label={t("Search conversations")}
        onChange={(event) => setQuery(event.target.value)}
      />
      {tabs.length > 1 && (
        <div className="list-tabs" role="tablist" aria-label={t("Conversations")}>
          {tabs.map((each) => (
            <button
              key={each}
              type="button"
              role="tab"
              className="list-tab"
              aria-selected={each === tab}
              title={
                each === "claude-code"
                  ? t("Imported from Claude Code")
                  : each === "claude"
                    ? t("Imported from Claude")
                    : undefined
              }
              onClick={() => chooseTab(each)}
            >
              {liveTabs.has(each) && <span className="live-dot" title={t("Live")} />}
              <span className="list-tab-name">{tabLabel(each)}</span>
              {each === "here" && waitingCount > 0 ? (
                <span
                  className="nav-badge"
                  title={t("{count} waiting for an approval or an answer", { count: waitingCount })}
                >
                  {waitingCount}
                </span>
              ) : (
                <span className="list-tab-count">{counts.get(each) ?? 0}</span>
              )}
            </button>
          ))}
        </div>
      )}
      <ScopeFilter workspace={workspace} scope={scope} onChange={setScope} />
      <div className="chat-groups" role={tabs.length > 1 ? "tabpanel" : undefined}>
        {!inTab && (
          <p className="muted chat-list-empty">{t("Your chats and agent runs will appear here.")}</p>
        )}
        {inTab && sections.length === 0 && importedHits === 0 && (
          <p className="muted chat-list-empty">{t("Nothing matches.")}</p>
        )}
        {sections.map(({ label, items, waiting: pinned }) => (
          <section key={label} className="chat-group" data-waiting={pinned}>
            <h2 className="nav-group-label">
              {label}
              {pinned && (
                <span
                  className="nav-badge"
                  title={t("{count} waiting for an approval or an answer", { count: items.length })}
                >
                  {items.length}
                </span>
              )}
            </h2>
            {items.map((session) => {
              const live = isLive(session, now.getTime());
              // The home folder says nothing a row needs: then only the time.
              const place = placeOf(session);
              const when = live ? t("Live") : rowTime(session.item.updatedAt, now);
              const meta = place === "~" ? when : `${place} · ${when}`;
              return session.kind === "chat" ? (
                <ChatListItem
                  key={session.item.id}
                  chat={session.item}
                  meta={meta}
                  live={live}
                  active={session.item.id === activeId}
                  unseen={isUnseen(session)}
                  renaming={session.item.id === renamingId}
                  onRenameDone={onRenameDone}
                />
              ) : (
                <RunListItem
                  key={session.item.id}
                  run={session.item}
                  meta={meta}
                  active={session.item.id === activeId}
                  unseen={isUnseen(session)}
                />
              );
            })}
          </section>
        ))}
        <ImportedHits query={needle} onFound={setImportedHits} />
      </div>
    </div>
  );
}

/** How long typing must pause before the imported conversations are searched. */
const HITS_DELAY_MS = 300;

/**
 * Messages of the user's imported conversations that match the filter (ADR 0025): the list filters titles
 * only, and holds the newest chats, so a years-old Claude conversation is found here by what was said.
 */
function ImportedHits({ query, onFound }: { query: string; onFound: (count: number) => void }) {
  const { request } = useStore();
  const { open } = useNav();
  const [hits, setHits] = useState<readonly ChatSearchHit[]>([]);
  useEffect(() => onFound(hits.length), [hits, onFound]);
  useEffect(() => {
    if (query.length < 3) {
      setHits([]);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      void request({ type: "chat_search", query }).then((ack) => {
        if (live) setHits(ack.ok ? (ack.chatHits ?? []) : []);
      });
    }, HITS_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query, request]);
  if (hits.length === 0) return null;
  return (
    <section className="chat-group imported-hits">
      <h2 className="nav-group-label">{t("Said in imported conversations")}</h2>
      {hits.map((hit) => (
        <button
          key={`${hit.chatId}:${hit.seq}`}
          type="button"
          className="imported-hit"
          onClick={(event) => open({ page: "chat", chatId: hit.chatId }, event)}
        >
          <span className="imported-hit-title">{hit.title}</span>
          <span className="imported-hit-excerpt">{hit.excerpt}</span>
          <span className="imported-hit-meta">
            {hit.role === "user" ? t("You") : "Claude"} ·{" "}
            {new Date(hit.at).toLocaleDateString(locale(), {
              day: "numeric",
              month: "short",
              year: "numeric",
            })}
          </span>
        </button>
      ))}
    </section>
  );
}

/** The line on top of an imported chat: where it came from, and that it goes on here. */
function ImportedNote({ chat }: { chat: ChatSummary }) {
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" });
  return (
    <li className="chat-imported" role="note">
      {chat.imported?.source === "claude-code"
        ? t(
            "Imported from Claude Code on {date}. The earlier answers and tool calls are Claude Code's; what you send now goes to {model}, in the same folder.",
            { date: day(chat.imported.at), model: chat.model },
          )
        : t(
            "Imported from Claude on {date}. The earlier answers are Claude's; what you send now goes to {model}. Files you uploaded to Claude are not in its export.",
            { date: day(chat.imported?.at ?? chat.createdAt), model: chat.model },
          )}
    </li>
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
      return <UserMessage text={message.text} />;
    case "assistant":
      // An answer that only called tools has no text: its tool cards follow.
      if (message.text === "") return null;
      return (
        <AgentMessage id={String(message.seq)} text={message.text} model={message.model} speaker={speaker} />
      );
    case "event":
      return message.event && CARD_EVENTS[message.event.kind] ? (
        <li className="chat-event" data-seq={message.seq}>
          <EventCard host={host} event={message.event} index={index} />
        </li>
      ) : null;
    case "error":
      return (
        <li className="timeline-error" role="alert">
          {message.text}
          <FailureHint message={message.text} />
        </li>
      );
    case "note":
      return <li className="timeline-note">{message.text}</li>;
  }
}

function Conversation({ chat }: { chat: ChatSummary }) {
  const { chatMessages, drafts, openChat, workspace, request, onCallEvent } = useStore();
  const messages = chatMessages.get(chat.id);
  const draft = drafts.get(chat.id);
  const home = workspace?.homeDir;
  const [folder, setFolder] = useState(() => folderLabel(chat.cwd, home));
  const host: CardHost = { kind: "chat", chat };
  const events = useMemo(() => (messages ?? []).flatMap((m) => (m.event ? [m.event] : [])), [messages]);
  const index = useMemo(() => indexEvents(events), [events]);
  const plan = events.findLast((event) => event.kind === "todo");
  // The flow's timeline: the event rows, plus the user's messages that start each turn.
  const flowEntries = useMemo(
    () =>
      (messages ?? []).flatMap(({ seq, at, role, text, event }): FlowEntry[] =>
        event
          ? [{ seq, at, event }]
          : role === "user"
            ? [{ seq, at, event: { kind: "message", role: "user", text } }]
            : [],
      ),
    [messages],
  );
  const [flowOpen, setFlowOpen] = useFlowOpen(`chat:${chat.id}`);
  const shownArtifact = useShownArtifact(`chat:${chat.id}`);
  useArtifactAutoOpen(`chat:${chat.id}`, index.artifacts, messages !== undefined);
  const speaker = useSpeaker();
  const [call, setCall] = useState<CallClient>();
  const { open } = useNav();

  // A call ends with the view it was started from.
  useEffect(() => () => call?.end(), [call]);

  useEffect(() => {
    openChat(chat.id);
  }, [chat.id, openChat]);

  // The folder the chat moved to (by this window or another) replaces what was typed.
  useEffect(() => setFolder(folderLabel(chat.cwd, home)), [chat.cwd, home]);

  return (
    <ChatPreview conversation={`chat:${chat.id}`} events={events} loaded={messages !== undefined}>
      <ChatDrawing conversation={`chat:${chat.id}`} events={events} loaded={messages !== undefined}>
        <ChatAgents conversation={`chat:${chat.id}`} events={events} loaded={messages !== undefined}>
          <FlowLayout
            panel={
              shownArtifact && index.artifacts.has(shownArtifact.artifactId) ? (
                <ArtifactPanel conversation={`chat:${chat.id}`} artifacts={index.artifacts} />
              ) : (
                flowOpen && (
                  <WorkflowPanel host={host} entries={flowEntries} onClose={() => setFlowOpen(false)} />
                )
              )
            }
          >
            <ThreadScroll
              id={chat.id}
              follow={`${messages?.length ?? 0}:${draft?.length ?? 0}`}
              pin={messages?.filter((message) => message.role === "user").length}
            >
              {!flowOpen && plan?.kind === "todo" && plan.items.length > 0 && <Plan items={plan.items} />}
              <ol className="chat-thread">
                {chat.continuedFrom && (
                  <li className="timeline-note chat-handover-link">
                    {t("Continues an earlier chat whose context was full.")}{" "}
                    <button
                      type="button"
                      className="link-button"
                      onClick={(event) => open({ page: "chat", chatId: chat.continuedFrom as string }, event)}
                    >
                      {t("Open it")}
                    </button>
                  </li>
                )}
                {messages === undefined && <li className="muted">{t("Loading the chat…")}</li>}
                {chat.imported && <ImportedNote chat={chat} />}
                {messages?.map((message, position) => {
                  // A device agent's wake card already shows what it was told: the message that delivered it
                  // (the same text, with the goal reminder) would only repeat it.
                  const before = messages[position - 1]?.event;
                  if (
                    message.role === "user" &&
                    before?.kind === "wake" &&
                    message.text.startsWith(before.text)
                  )
                    return null;
                  return (
                    <MessageView
                      key={message.seq}
                      message={message}
                      host={host}
                      index={index}
                      speaker={speaker}
                    />
                  );
                })}
                {chat.status === "working" && (
                  <li className="chat-msg chat-msg-assistant" aria-live="polite">
                    {draft ? (
                      <MarkdownText text={draft} className="chat-draft" />
                    ) : (
                      <p className="working-line">
                        <StatusMark status="working" />
                        {t("Working…")}
                      </p>
                    )}
                  </li>
                )}
                {speaker.error && (
                  <li className="timeline-error" role="alert">
                    {speaker.error}
                  </li>
                )}
                {chat.continuedIn && (
                  <li className="timeline-note chat-handover-link">
                    {t("The work went on in a new chat.")}{" "}
                    <button
                      type="button"
                      className="link-button"
                      onClick={(event) => open({ page: "chat", chatId: chat.continuedIn as string }, event)}
                    >
                      {t("Open it")}
                    </button>
                  </li>
                )}
              </ol>
            </ThreadScroll>
            <Composer
              key={chat.id}
              initialModel={chat.model}
              initialAccountId={chat.accountId ?? ""}
              // Waiting on an approval or a question counts too: the agent's turn is not over.
              busy={chat.status !== "idle"}
              stop={{ type: "chat_stop", chatId: chat.id }}
              queue={{
                items: chat.queued,
                drop: (queuedId) => ({ type: "chat_unqueue", chatId: chat.id, queuedId }),
              }}
              leading={<FolderPicker value={folder} onChange={setFolder} />}
              withControls
              profileFolder={folder}
              usage={{
                ...(chat.contextTokens === undefined ? {} : { contextTokens: chat.contextTokens }),
                ...(chat.contextBreakdown === undefined ? {} : { contextBreakdown: chat.contextBreakdown }),
              }}
              placeholder={t("Reply…")}
              onSend={(text, model, accountId, controls, mode) => {
                const cwd = folder.trim() || "~";
                return {
                  type: "chat_send",
                  chatId: chat.id,
                  text,
                  controls,
                  ...(mode === undefined ? {} : { mode }),
                  ...(model === chat.model ? {} : { model }),
                  ...(accountId === (chat.accountId ?? "") ? {} : { accountId }),
                  ...(cwd === folderLabel(chat.cwd, home) ? {} : { cwd }),
                };
              }}
              // The click itself creates the call: browsers play audio only after a user gesture.
              onCall={() => setCall(new CallClient(chat.id, request, onCallEvent))}
              commands={{
                compact: { type: "chat_compact", chatId: chat.id },
                clear: { type: "chat_clear", chatId: chat.id },
                // This chat stays in its tab; the new one starts beside it in the same folder with the same model.
                onNew: () => {
                  startLike({ folder: folder.trim(), model: chat.model, mode: "chat" });
                  open({ page: "new" }, "tab");
                },
              }}
            />
            {call && <CallView chat={chat} call={call} onClose={() => setCall(undefined)} />}
          </FlowLayout>
        </ChatAgents>
      </ChatDrawing>
    </ChatPreview>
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
    { id: "chat" as StartMode, label: t("Chat"), ok: true, reason: t("Talk with cockpit's assistant") },
    ...(workspace?.engines ?? []).map((e) => ({
      id: e.id,
      label: e.id === "cockpit" ? t("cockpit agent") : e.label,
      ok: e.ok,
      reason: e.ok
        ? t("Start a {name} run", { name: e.id === "cockpit" ? t("cockpit agent") : e.label })
        : e.reason,
    })),
  ];
  return (
    <fieldset className="mode-chips">
      <legend className="visually-hidden">{t("Start a")}</legend>
      {choices.map((choice) => (
        <label
          key={choice.id}
          className="chip chip-choice"
          title={choice.ok ? choice.reason : (choice.reason ?? t("Not available on this computer"))}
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

/** Claude's start line: the time of day and the user's first name. */
function greeting(name: string | undefined, now = new Date()): string {
  const hour = now.getHours();
  const part =
    hour < 5
      ? t("Working late")
      : hour < 12
        ? t("Good morning")
        : hour < 18
          ? t("Good afternoon")
          : t("Good evening");
  const first = name?.trim().split(/s+/)[0];
  return first && first.toLowerCase() !== "owner" ? `${part}, ${first}` : part;
}

/**
 * A new chat uses the service's home folder unless the user chooses another; one started from a chat's
 * New chat button begins in that chat's folder with its model. Agent runs remember their last folder
 * independently.
 */
export function NewConversation() {
  const { models, workspace } = useStore();
  const { go, addAccount } = useNav();
  const engines = workspace?.engines ?? [];
  const [from] = useState(pendingStart);
  // Taken once: the next start screen opened another way begins as usual.
  useEffect(forgetStart, []);
  const [mode, setMode] = useState<StartMode>(() => {
    if (from) return from.mode;
    const stored = localStorage.getItem(START_MODE_KEY);
    return START_MODES.find((m) => m === stored) ?? "chat";
  });
  const [runFolder, setRunFolder] = useState(() =>
    from?.mode === "cockpit" && from.folder ? from.folder : lastFolder(),
  );
  const [chatFolder, setChatFolder] = useState(from?.mode === "chat" ? from.folder : "");
  const initialModel = useMemo(() => {
    const last =
      from?.model ?? localStorage.getItem(LAST_CHAT_MODEL_KEY) ?? localStorage.getItem("cockpit.lastModel");
    return last && models.some((m) => m.ref === last) ? last : (models[0]?.ref ?? "");
  }, [models, from]);
  const usesModels = mode === "chat" || mode === "cockpit";
  const engine = engines.find((e) => e.id === mode);

  const leading =
    mode === "chat" ? (
      <FolderPicker value={chatFolder} onChange={setChatFolder} />
    ) : (
      <FolderPicker value={runFolder} onChange={setRunFolder} />
    );

  return (
    <div className="chat-start">
      {usesModels && models.length === 0 ? (
        <div className="empty">
          <strong>{t("Add a model account to chat or to use cockpit's agent.")}</strong>
          <span className="muted">
            {t(
              "An API key, a subscription login or a local server (Ollama, LM Studio). Claude Code and omp use their own sign-in.",
            )}
          </span>
          <div>
            <button type="button" className="button button-primary" onClick={addAccount}>
              {t("Add account")}
            </button>
          </div>
        </div>
      ) : (
        <div className="chat-welcome">
          <h1>
            <span className="greeting-mark" aria-hidden="true">
              <SparkIcon />
            </span>
            {mode === "chat" ? greeting(workspace?.team.me.name) : t("What should the agent do?")}
          </h1>
          <p className="muted">
            {mode === "chat"
              ? t("Ask a question, or choose a folder to work in. Without one, tools use your home folder.")
              : t("{engine} works in this folder, like a terminal opened there.", {
                  engine: mode === "cockpit" ? t("cockpit's agent") : t(ENGINE_LABEL[mode]),
                })}
          </p>
        </div>
      )}
      {engine && !engine.ok && (
        <p className="inline-error" role="alert">
          {engine.reason ?? t("This engine is not available.")}
        </p>
      )}
      <Composer
        initialModel={initialModel}
        withModel={usesModels}
        modes={<ModeChips mode={mode} onChange={setMode} />}
        leading={leading}
        withControls={mode === "chat" || mode === "cockpit"}
        // cockpit's own engine only: Claude Code and omp have their own agent settings.
        profileFolder={mode === "chat" ? chatFolder : mode === "cockpit" ? runFolder : undefined}
        placeholder={mode === "chat" ? t("Ask anything…") : t("Describe the task…")}
        onSend={(text, model, accountId, controls): Request => {
          return mode === "chat"
            ? {
                type: "chat_create",
                text,
                model,
                controls,
                ...(chatFolder ? { cwd: chatFolder } : {}),
                ...(accountId ? { accountId } : {}),
              }
            : {
                type: "run_start",
                engine: mode,
                cwd: runFolder.trim() || "~",
                prompt: text,
                ...(mode === "cockpit" ? { model, controls, ...(accountId ? { accountId } : {}) } : {}),
              };
        }}
        onSent={(ack) => {
          localStorage.setItem(START_MODE_KEY, mode);
          if (!ack.createdId) return;
          if (mode !== "chat") rememberFolder(runFolder.trim() || "~");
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
  const { workspace, openedChats, openChat } = useStore();
  const { go } = useNav();
  const listed = workspace?.chats.find((c) => c.id === chatId);
  // Older than the list keeps (an imported chat from years ago, say): the service sends it when opened.
  const chat = listed ?? openedChats.get(chatId);
  useEffect(() => {
    if (workspace && !listed) openChat(chatId);
  }, [workspace, listed, chatId, openChat]);
  if (chat) return <Conversation chat={chat} />;
  return (
    <div className="chat-start">
      <p className="chat-welcome muted">
        {workspace ? t("This chat was deleted or is older than the list keeps.") : t("Connecting…")}
      </p>
      {workspace && (
        <button type="button" className="button button-secondary" onClick={() => go({ page: "new" })}>
          {t("New conversation")}
        </button>
      )}
    </div>
  );
}
