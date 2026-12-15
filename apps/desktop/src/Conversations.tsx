import type {
  ChatMessage,
  ChatSearchHit,
  ChatSummary,
  HelperView,
  PaneView,
  RunSummary,
  WorkspaceState,
} from "@vidar/protocol";
import { isBusy } from "@vidar/protocol";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatAgents } from "./AgentFollow.tsx";
import { AsciiField, AsciiIntro } from "./AsciiIntro.tsx";
import { clockTime } from "./botWork.ts";
import { ChatDrawing } from "./CadPanel.tsx";
import { CallView } from "./CallView.tsx";
import { Composer, LAST_CHAT_MODEL_KEY, rememberedControls } from "./Composer.tsx";
import { CallClient } from "./call.ts";
import { FolderPicker } from "./FolderInput.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import {
  ChatIcon,
  ChevronIcon,
  EditIcon,
  FolderIcon,
  MoreIcon,
  NewTabIcon,
  SendIcon,
  SplitDownIcon,
  SplitRightIcon,
  TrashIcon,
} from "./icons.tsx";
import { defaultKeepWarm } from "./KeepWarmSettings.tsx";
import { IconButton } from "./keys.tsx";
import { MarkdownText } from "./markdown.tsx";
import { carriesView, dragViewProps, droppedView, type MenuEntry, type MenuItem, useMenu } from "./menu.tsx";
import { type Nav, useNav } from "./nav.tsx";
import { forgetStart, leaveStart, pendingStart, startLike, takeLeftFolder } from "./newStart.ts";
import { ChatPreview } from "./PreviewPane.tsx";
import {
  AgentMessage,
  CARD_EVENTS,
  type CardHost,
  EventCard,
  type EventIndex,
  editedFiles,
  FailureHint,
  indexEvents,
  Plan,
  showsCard,
  ThreadScroll,
  TurnStatus,
  UserMessage,
} from "./RunView.tsx";
import { useSideColumn } from "./SideColumn.tsx";
import { type Ack, type Request, useDraft, useStore } from "./store.tsx";
import { foldNews, type NewsRun, type NewsState, type ThreadItem } from "./threadNoise.ts";
import {
  ENGINE_LABEL,
  FORWARD_LABEL,
  folderLabel,
  gatewayPaired,
  isTeam,
  needsYou,
  projectName,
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

/** A group's name in the list: the folder the conversations work in, the home folder as "Home folder". */
function folderGroup(place: string): string {
  return place === "~" ? t("Home folder") : place;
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
      <IconButton
        label={t("Open on the right")}
        combo="shift+click"
        className="chat-open-beside"
        onClick={() => open(view, "right")}
      >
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
  topics,
}: {
  chat: ChatSummary;
  /** The topics of its folder, for "Move to topic". */
  topics: readonly string[];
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
    { label: t("Move to topic…"), icon: <FolderIcon />, run: () => setPicking(true) },
    ...forwardEntries({ kind: "chat", item: chat }, workspace, request),
    { label: t("Delete"), icon: <TrashIcon />, danger: true, run: () => setConfirming(true) },
  ];
  const [title, setTitle] = useState(chat.title);
  const [confirming, setConfirming] = useState(false);
  const [picking, setPicking] = useState(false);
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
      {picking && <TopicPicker chat={chat} topics={topics} onDone={() => setPicking(false)} />}
      <HelperList helpers={chat.helpers} />
    </div>
  );
}

/**
 * "Move to topic" under a chat's row: the folder's topics as chips, a field for a new one, and No topic.
 * Esc or a click on the current one closes it.
 */
function TopicPicker({
  chat,
  topics,
  onDone,
}: {
  chat: ChatSummary;
  topics: readonly string[];
  onDone: () => void;
}) {
  const { request } = useStore();
  const [name, setName] = useState("");
  const move = useAction(
    (topic: string | null) => request({ type: "chat_topic", chatId: chat.id, topic }),
    onDone,
  );
  return (
    <form
      className="topic-picker"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) void move.trigger(name.trim());
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onDone();
      }}
    >
      <div className="topic-chips">
        {topics.map((topic) => (
          <button
            key={topic}
            type="button"
            className="topic-chip"
            aria-pressed={topic === chat.topic}
            onClick={() => (topic === chat.topic ? onDone() : void move.trigger(topic))}
          >
            {topic}
          </button>
        ))}
        {chat.topic && (
          <button
            type="button"
            className="topic-chip topic-chip-none"
            onClick={() => void move.trigger(null)}
          >
            {t("No topic")}
          </button>
        )}
      </div>
      <input
        // biome-ignore lint/a11y/noAutofocus: the picker was just asked for; the field is the point.
        autoFocus
        value={name}
        maxLength={40}
        placeholder={t("New topic")}
        aria-label={t("New topic")}
        onChange={(event) => setName(event.target.value)}
      />
      {move.error && (
        <span className="inline-error" role="alert">
          {move.error}
        </span>
      )}
    </form>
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
const LIST_TAB_KEY = "vidar.recents.tab";
/** A Claude Code session written to this recently counts as going on now. */
const LIVE_MS = 2 * 60_000;

function tabOf(session: Session): ListTab {
  return session.kind === "chat" && session.item.imported ? session.item.imported.source : "here";
}

/** A tab's name: Vidar's own, or the product a chat was imported from. Product names stay as they are. */
function tabLabel(tab: ListTab): string {
  return tab === "here" ? "Vidar" : tab === "claude-code" ? "Claude Code" : "Claude";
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

/** The last part of a folder, for a row's second line: `~/GitHub/vidar` reads as `vidar`. */
function folderName(path: string, home: string | undefined): string {
  const label = folderLabel(path, home);
  if (label === "~") return "~";
  return label.split(/[\\/]/).filter(Boolean).at(-1) ?? label;
}

/** A folder's group in the list: its loose conversations and its topics. */
interface Section {
  key: string;
  label: string;
  items: Session[];
  topics: { key: string; name: string; items: Session[] }[];
  waiting?: true;
  /** Not a folder: its rows say their place (status and date buckets, bots). */
  placed?: true;
}

type GroupBy = "project" | "status" | "date";
const GROUP_BY_KEY = "vidar.sidebar.groupBy";
const GROUP_BY_LABEL: Record<GroupBy, string> = {
  project: msg("Project"),
  status: msg("Status"),
  date: msg("Date"),
};
const DAY_MS = 86_400_000;

/** How the list groups, kept on this device: by project (the default), by status or by date. */
function useGroupBy(): [GroupBy, (next: GroupBy) => void] {
  const [groupBy, setGroupBy] = useState<GroupBy>(() => {
    try {
      const saved = localStorage.getItem(GROUP_BY_KEY);
      return saved === "status" || saved === "date" ? saved : "project";
    } catch {
      return "project";
    }
  });
  const choose = useCallback((next: GroupBy) => {
    setGroupBy(next);
    try {
      localStorage.setItem(GROUP_BY_KEY, next);
    } catch {
      // Not kept; it stays chosen until the window closes.
    }
  }, []);
  return [groupBy, choose];
}

const FOLDED_KEY = "vidar.sidebar.folded";

/** Which folder and topic groups are folded, kept on this device. */
function useFolded(): [ReadonlySet<string>, (key: string) => void] {
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "[]");
      return new Set(Array.isArray(saved) ? saved.filter((key) => typeof key === "string") : []);
    } catch {
      return new Set();
    }
  });
  const toggle = useCallback((key: string) => {
    setFolded((before) => {
      const next = new Set(before);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(FOLDED_KEY, JSON.stringify([...next]));
      } catch {
        // Not kept; it stays folded until the window closes.
      }
      return next;
    });
  }, []);
  return [folded, toggle];
}

/**
 * A folder's or a topic's heading: a click folds it. Folded, it still says how many it holds and whether
 * one works (`*`), waits for you or is new. A chat dropped on it moves under that topic (on a folder: out of
 * any topic).
 */
function GroupHead({
  level,
  label,
  open,
  signs,
  onToggle,
  onDropChat,
}: {
  level: "folder" | "topic";
  label: string;
  open: boolean;
  signs: { count: number; working: boolean; waiting: boolean; unseen: boolean };
  onToggle: () => void;
  onDropChat: (chatId: string) => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <h2 className="group-head" data-level={level} data-over={over || undefined}>
      <button
        type="button"
        className="group-head-button"
        aria-expanded={open}
        onClick={onToggle}
        onDragOver={(event) => {
          if (!carriesView(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          setOver(false);
          const view = droppedView(event);
          if (view?.page !== "chat") return;
          event.preventDefault();
          onDropChat(view.chatId);
        }}
      >
        <span className="group-head-chevron" aria-hidden="true">
          <ChevronIcon />
        </span>
        <span className="group-head-label">{label}</span>
        <span className="group-head-signs">
          {!open && signs.working && <StatusMark status="working" />}
          {!open && signs.waiting && <StatusMark status="waiting" />}
          {!open && signs.unseen && <span className="unseen-dot" title={t("New since you last looked")} />}
          <span className="group-head-count">{signs.count}</span>
        </span>
      </button>
    </h2>
  );
}

/** A group's rows, folding with a short height and fade (`grid-template-rows`, no layout per frame). */
function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="fold" data-open={open || undefined} inert={!open || undefined}>
      <div className="fold-inner">{children}</div>
    </div>
  );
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
  const { workspace, request } = useStore();
  const { seen, markSeen } = useSeen();
  const [folded, toggleFold] = useFolded();
  const [groupBy, setGroupBy] = useGroupBy();
  const menu = useMenu();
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
  // A conversation's place is its project: a worktree under `.claude/worktrees` belongs to its repository,
  // a registered project goes by its name, any other folder by its last part, home as Home. A run on
  // another computer keeps that computer's name.
  const placeOf = (session: Session) => {
    if (session.kind === "run" && session.item.machineId !== undefined)
      return runPlace(session.item, workspace);
    const cwd = session.item.cwd;
    if (folderName(cwd, home) === "~") return "~";
    // A registered project that holds the folder wins, even inside a worktree; else the repository's name.
    const key = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const holder = workspace?.projects
      .filter((project) => key(cwd) === key(project.path) || key(cwd).startsWith(`${key(project.path)}/`))
      .sort((a, b) => b.path.length - a.path.length)[0];
    return holder?.name ?? (projectName(cwd, workspace).split(" · ")[0] || folderName(cwd, home));
  };
  /** The bots' and devices' own chats, by their bot's or device's name: they have a section of their own. */
  const botNames = new Map<string, string>([
    ...(workspace?.bots ?? []).flatMap((bot): [string, string][] =>
      bot.chatId ? [[bot.chatId, bot.name]] : [],
    ),
    ...(workspace?.devices.list ?? []).flatMap((device): [string, string][] =>
      device.chatId ? [[device.chatId, device.label]] : [],
    ),
  ]);
  const isBotChat = (session: Session) => session.kind === "chat" && botNames.has(session.item.id);
  const found = needle
    ? sessions.filter((session) =>
        `${session.item.title} ${placeOf(session)}`.toLocaleLowerCase().includes(needle),
      )
    : sessions;
  // A tab shows while it holds something; Vidar's own is always there.
  const tabs = LIST_TABS.filter((tab) => tab === "here" || sessions.some((s) => tabOf(s) === tab));
  const tab = tabs.includes(chosenTab) ? chosenTab : "here";
  const counts = new Map(tabs.map((each) => [each, found.filter((s) => tabOf(s) === each).length]));
  const waitingCount = sessions.filter((s) => s.kind === "run" && needsYou(s.item)).length;
  const liveTabs = new Set(sessions.filter((s) => isLive(s, now.getTime())).map(tabOf));

  // Runs waiting on an approval or an answer are pinned on top, with their count: what used to be the
  // badge on Runs. The rest is grouped by the folder it works in (ADR 0043), the folder that moved last
  // first, so a project's conversations stay together.
  const shown = found.filter((session) => tabOf(session) === tab);
  const botItems = shown.filter(isBotChat);
  const own = shown.filter((session) => !isBotChat(session));
  const waiting: Session[] = [];
  const groups = new Map<string, Session[]>();
  for (const session of own) {
    if (session.kind === "run" && needsYou(session.item)) {
      waiting.push(session);
      continue;
    }
    const label = folderGroup(placeOf(session));
    groups.set(label, [...(groups.get(label) ?? []), session]);
  }
  /** Sessions in named buckets, in the order given, empty ones left out; their rows say their place. */
  const buckets = (prefix: string, named: readonly [string, Session[]][]): Section[] =>
    named
      .filter(([, items]) => items.length > 0)
      .map(([label, items]) => ({
        key: `${prefix}:${label}`,
        label,
        items,
        topics: [],
        placed: true as const,
      }));
  const lane = ({ kind, item }: Session): number =>
    item.status === "working" || item.status === "starting"
      ? 0
      : item.status === "waiting" || (kind === "run" && needsYou(item as RunSummary))
        ? 1
        : isUnseen({ kind, item } as Session)
          ? 2
          : 3;
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const age = (iso: string): number => {
    const at = Date.parse(iso);
    return at >= dayStart ? 0 : at >= dayStart - DAY_MS ? 1 : at >= dayStart - 6 * DAY_MS ? 2 : 3;
  };
  // Inside a folder, chats with a topic gather under it (the topic that moved last first); the rest follow.
  const byProject = (): Section[] => [
    ...(waiting.length > 0
      ? [{ key: "waiting", label: t("Waiting for you"), items: waiting, topics: [], waiting: true as const }]
      : []),
    ...[...groups].map(([label, items]): Section => {
      const topics = new Map<string, Session[]>();
      const loose: Session[] = [];
      for (const session of items) {
        const topic = session.kind === "chat" ? session.item.topic : undefined;
        if (topic) topics.set(topic, [...(topics.get(topic) ?? []), session]);
        else loose.push(session);
      }
      return {
        key: `f:${label}`,
        label,
        items: loose,
        topics: [...topics].map(([name, list]) => ({ key: `t:${label}/${name}`, name, items: list })),
      };
    }),
  ];
  const sections: Section[] = [
    ...(groupBy === "status"
      ? buckets(
          "s",
          ([t("Working"), t("Waiting for you"), t("New"), t("Idle")] as const).map((label, i) => [
            label,
            own.filter((session) => lane(session) === i),
          ]),
        )
      : groupBy === "date"
        ? buckets(
            "d",
            ([t("Today"), t("Yesterday"), t("Previous 7 days"), t("Older")] as const).map((label, i) => [
              label,
              own.filter((session) => age(session.item.updatedAt) === i),
            ]),
          )
        : byProject()),
    // The bots' and devices' chats last, in a section of their own (ADR 0043, after Hermes 1.0).
    ...(botItems.length > 0
      ? [{ key: "bots", label: t("Bots"), items: botItems, topics: [], placed: true as const }]
      : []),
  ];
  const inTab = sessions.some((s) => tabOf(s) === tab);
  // While filtering, every group is open: what matches must show.
  const isFolded = (key: string) => !needle && folded.has(key);

  const row = (session: Session, pinned: boolean, topics: readonly string[]) => {
    const live = isLive(session, now.getTime());
    // The group names the folder, so a row says only when it last moved; a waiting run, pinned above its
    // folder's group, keeps its folder.
    const place = botNames.get(session.item.id) ?? placeOf(session);
    const when = live ? t("Live") : rowTime(session.item.updatedAt, now);
    // A bot's or device's chat is usually named after it ("📟 Bench board A"): the name once is enough.
    const named = session.item.title.includes(place);
    const meta = pinned && place !== "~" && !named ? `${place} · ${when}` : when;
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
        topics={topics}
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
  };
  /** What a folded group still says: how many, and whether one works, waits or is new. */
  const signs = (items: readonly Session[]) => ({
    count: items.length,
    working: items.some(({ item }) => item.status === "working" || item.status === "starting"),
    waiting: items.some(({ item }) => item.status === "waiting"),
    unseen: items.some(isUnseen),
  });

  return (
    <div className="conversation-list">
      <div className="chat-search-row">
        <input
          type="search"
          className="chat-search"
          value={query}
          placeholder={t("Filter conversations")}
          aria-label={t("Search conversations")}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button
          type="button"
          className="group-by"
          aria-haspopup="menu"
          title={t("Group by: {how}", { how: t(GROUP_BY_LABEL[groupBy]) })}
          onClick={(event) =>
            menu.below(
              event,
              (["project", "status", "date"] as const).map((how) => ({
                label: `${how === groupBy ? "✓ " : "   "}${t(GROUP_BY_LABEL[how])}`,
                run: () => setGroupBy(how),
              })),
            )
          }
        >
          {t(GROUP_BY_LABEL[groupBy])}
          <ChevronIcon />
        </button>
      </div>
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
        {sections.map((section) => {
          const all = [...section.items, ...section.topics.flatMap((topic) => topic.items)];
          const folderTopics = section.topics.map((topic) => topic.name);
          const open = !isFolded(section.key);
          return (
            <section key={section.key} className="chat-group" data-waiting={section.waiting}>
              {section.waiting ? (
                <h2 className="nav-group-label">
                  {section.label}
                  <span
                    className="nav-badge"
                    title={t("{count} waiting for an approval or an answer", { count: all.length })}
                  >
                    {all.length}
                  </span>
                </h2>
              ) : (
                <GroupHead
                  level="folder"
                  label={section.label}
                  open={open}
                  signs={signs(
                    open
                      ? all
                      : [
                          ...section.items,
                          ...section.topics
                            .filter((topic) => isFolded(topic.key))
                            .flatMap((topic) => topic.items),
                        ],
                  )}
                  onToggle={() => toggleFold(section.key)}
                  onDropChat={(chatId) => void request({ type: "chat_topic", chatId, topic: null })}
                />
              )}
              {/* A topic left open stays in sight when its folder folds: only the loose chats and the folded
                  topics go (ADR 0043). */}
              {section.topics.map((topic) => {
                const topicOpen = !isFolded(topic.key);
                if (!open && !topicOpen) return null;
                return (
                  <div key={topic.key} className="chat-topic">
                    <GroupHead
                      level="topic"
                      label={topic.name}
                      open={topicOpen}
                      signs={signs(topic.items)}
                      onToggle={() => toggleFold(topic.key)}
                      onDropChat={(chatId) => void request({ type: "chat_topic", chatId, topic: topic.name })}
                    />
                    <Fold open={topicOpen}>
                      {topic.items.map((session) => row(session, false, folderTopics))}
                    </Fold>
                  </div>
                );
              })}
              <Fold open={open || Boolean(section.waiting)}>
                {section.items.map((session) =>
                  row(session, Boolean(section.waiting || section.placed), folderTopics),
                )}
              </Fold>
            </section>
          );
        })}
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

/** One row of a chat's thread; it redraws only when its own message or what its card reads changes. */
const MessageView = memo(function MessageView({
  message,
  host,
  index,
  speaker,
  onContinue,
}: {
  message: ChatMessage;
  host: CardHost;
  index: EventIndex;
  speaker: Speaker;
  /** On the chat's last word when that is an error and the chat rests: lets the agent go on. */
  onContinue?: (() => void) | undefined;
}) {
  switch (message.role) {
    case "user":
      return (
        <UserMessage
          text={message.text}
          {...(message.attachments ? { attachments: message.attachments } : {})}
        />
      );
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
          <FailureHint message={message.text} {...(onContinue ? { onContinue } : {})} />
        </li>
      );
    case "note":
      return <li className="timeline-note">{message.text}</li>;
  }
});

/**
 * The answer the chat's agent is writing right now. It reads the draft itself, so a streamed piece redraws
 * this row alone, not the thread around it.
 */
function DraftAnswer({ chatId }: { chatId: string }) {
  const draft = useDraft(chatId);
  if (!draft) return null;
  return (
    <li className="chat-msg chat-msg-assistant" aria-live="polite">
      <MarkdownText text={draft} className="chat-draft" />
    </li>
  );
}

/** A thread item: a message, a folded run of board news, or a folded run of tool calls. */
type FoldedItem =
  | { kind: "message"; message: ChatMessage }
  | { kind: "news"; run: NewsRun<ChatMessage> }
  | { kind: "steps"; steps: readonly ChatMessage[] };

const isStep = (message: ChatMessage | undefined): boolean =>
  message?.role === "event" && message.event?.kind === "tool_call";

/**
 * Tool calls in a row fold into one line (ADR 0043): details stay folded until asked for. A lone call stays
 * as it is.
 */
function foldSteps(items: readonly ThreadItem<ChatMessage>[]): FoldedItem[] {
  const out: FoldedItem[] = [];
  let steps: ChatMessage[] = [];
  const close = () => {
    if (steps.length >= 2) out.push({ kind: "steps", steps });
    else for (const message of steps) out.push({ kind: "message", message });
    steps = [];
  };
  for (const item of items) {
    if (item.message && isStep(item.message)) {
      steps.push(item.message);
      continue;
    }
    close();
    out.push(item.run ? { kind: "news", run: item.run } : { kind: "message", message: item.message });
  }
  close();
  return out;
}

/**
 * Tool calls in a row as one line: how many, which tools, and whether they went through; the calls open
 * under it. It opens by itself while one failed, so a failure is never folded away.
 */
function StepFold({
  steps,
  host,
  index,
  speaker,
  working,
}: {
  steps: readonly ChatMessage[];
  host: CardHost;
  index: EventIndex;
  speaker: Speaker;
  working: boolean;
}) {
  const calls = steps.flatMap((step) => (step.event?.kind === "tool_call" ? [step.event] : []));
  const results = calls.map((call) => index.results.get(call.callId));
  const failed = results.some((result) => result?.ok === false);
  const running = working && results.some((result) => result === undefined);
  const names = [...new Set(calls.map((call) => call.name))].join(", ");
  return (
    <li className="step-fold" data-state={failed ? "failed" : running ? "running" : "done"}>
      <details open={failed || undefined}>
        <summary>
          <span className="step-fold-mark" aria-hidden="true">
            {failed ? "!" : running ? "…" : "✓"}
          </span>
          <span className="step-fold-count">{plural(steps.length, "{count} step", "{count} steps")}</span>
          <span className="step-fold-names">{names}</span>
          <span className="step-fold-chevron" aria-hidden="true">
            <ChevronIcon />
          </span>
        </summary>
        <ol className="step-fold-list">
          {steps.map((step) => (
            <MessageView key={step.seq} message={step} host={host} index={index} speaker={speaker} />
          ))}
        </ol>
      </details>
    </li>
  );
}

/** What the last line of a folded run was, after "last:". */
const NEWS_STATE: Record<NewsState, string> = {
  plugged: msg("plugged in"),
  unplugged: msg("unplugged"),
  online: msg("online"),
  offline: msg("offline"),
};

/** When a run of lines happened: "09:10–09:40", with the days when it spans more than one. */
function timeSpan(from: string, to: string): string {
  const first = new Date(from);
  const last = new Date(to);
  if (first.toDateString() !== last.toDateString()) {
    const at = (date: Date) =>
      date.toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    return `${at(first)} – ${at(last)}`;
  }
  const [start, end] = [clockTime(from), clockTime(to)];
  return start === end ? start : `${start}–${end}`;
}

/**
 * A run of a device's USB or online/offline notes in one line: how many, when, and the last state when they
 * changed. It opens to the lines themselves.
 */
function NewsRunLine({ run }: { run: NewsRun<ChatMessage> }) {
  const count = run.lines.length;
  const last = run.states.at(-1) as NewsState;
  const mixed = new Set(run.states).size > 1;
  const what =
    run.kind === "usb"
      ? mixed
        ? t("USB plugged in/unplugged {count}×", { count })
        : last === "plugged"
          ? t("USB plugged in {count}×", { count })
          : t("USB unplugged {count}×", { count })
      : mixed
        ? t("Online/offline {count}×", { count })
        : last === "online"
          ? t("Came online {count}×", { count })
          : t("Went offline {count}×", { count });
  const summary = [
    what,
    timeSpan((run.lines[0] as ChatMessage).at, (run.lines.at(-1) as ChatMessage).at),
    mixed ? t("last: {state}", { state: t(NEWS_STATE[last]) }) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="timeline-note news-run" data-kind={run.kind}>
      <details>
        <summary>
          <span className="news-run-summary">{summary}</span>
          <span className="news-run-chevron" aria-hidden="true">
            <ChevronIcon />
          </span>
        </summary>
        <ol className="news-run-lines">
          {run.lines.map((line) => (
            <li key={line.seq}>
              <time dateTime={line.at}>{clockTime(line.at)}</time>
              <span>{line.text}</span>
            </li>
          ))}
        </ol>
      </details>
    </li>
  );
}

/** A chat's thread and composer; `showPlan` false leaves the plan to the view around it (a device pane). */
function Conversation({
  chat,
  showPlan = true,
  agents = true,
}: {
  chat: ChatSummary;
  showPlan?: boolean;
  agents?: boolean;
}) {
  const { chatMessages, openChat, workspace, request, onCallEvent } = useStore();
  const messages = chatMessages.get(chat.id);
  const home = workspace?.homeDir;
  const [folder, setFolder] = useState(() => folderLabel(chat.cwd, home));
  const host = useMemo<CardHost>(() => ({ kind: "chat", chat }), [chat]);
  const events = useMemo(() => (messages ?? []).flatMap((m) => (m.event ? [m.event] : [])), [messages]);
  const index = useMemo(() => indexEvents(events), [events]);
  const plan = events.findLast((event) => event.kind === "todo");
  // The chat's last word was an error and nothing works on: a stopped agent can be let go on in one click.
  const lastWord = messages?.findLast(
    (m) => m.role === "user" || m.role === "assistant" || m.role === "error",
  );
  const continueAt = chat.status === "idle" && lastWord?.role === "error" ? lastWord.seq : undefined;
  const continueTurn = () =>
    void request({ type: "chat_send", chatId: chat.id, text: t("Continue"), controls: rememberedControls() });
  // The plan shows above the thread, in the workflow panel, or in the device pane's header: the `todo` tool's
  // rows would only repeat it as JSON.
  const planShown = plan?.kind === "todo" && plan.items.length > 0;
  // The rows the thread shows, with each run of a device's USB or online/offline notes folded into one.
  const thread = useMemo(() => {
    const shown = (messages ?? []).filter((message, position) => {
      if (message.role === "assistant") return message.text !== "";
      if (message.role === "event")
        return message.event !== undefined && showsCard(message.event, index, planShown);
      // A device agent's wake card already shows what it was told: the message that delivered it (the same
      // text, with the goal reminder) would only repeat it.
      const before = messages?.[position - 1]?.event;
      return !(message.role === "user" && before?.kind === "wake" && message.text.startsWith(before.text));
    });
    return foldSteps(foldNews(shown));
  }, [messages, index, planShown]);
  // A bot's chat (a device's included): a model or account pick is the bot's at once.
  const bot = workspace?.bots.find((b) => b.chatId === chat.id);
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
  const files = useMemo(() => editedFiles(index), [index]);
  const side = useSideColumn({
    conversation: `chat:${chat.id}`,
    artifacts: index.artifacts,
    files,
    plan: plan?.kind === "todo" ? plan.items : undefined,
    loaded: messages !== undefined,
    flowOpen,
    setFlowOpen,
    flow: <WorkflowPanel host={host} entries={flowEntries} onClose={() => setFlowOpen(false)} />,
  });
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
        <MaybeAgents
          on={agents}
          conversation={`chat:${chat.id}`}
          events={events}
          loaded={messages !== undefined}
        >
          <FlowLayout panel={side.panel} focus={side.focus}>
            <ThreadScroll
              id={chat.id}
              follow={messages?.length ?? 0}
              pin={messages?.filter((message) => message.role === "user").length}
              busy={chat.status !== "idle"}
            >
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
                {thread.map((item) =>
                  item.kind === "steps" ? (
                    <StepFold
                      key={`steps:${(item.steps[0] as ChatMessage).seq}`}
                      steps={item.steps}
                      host={host}
                      index={index}
                      speaker={speaker}
                      working={chat.status === "working"}
                    />
                  ) : item.kind === "news" ? (
                    <NewsRunLine key={`news:${(item.run.lines[0] as ChatMessage).seq}`} run={item.run} />
                  ) : (
                    <MessageView
                      key={item.message.seq}
                      message={item.message}
                      host={host}
                      index={index}
                      speaker={speaker}
                      onContinue={item.message.seq === continueAt ? continueTurn : undefined}
                    />
                  ),
                )}
                {chat.status === "working" && <DraftAnswer chatId={chat.id} />}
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
            <TurnStatus
              status={chat.status}
              since={messages?.findLast((message) => message.role === "user")?.at}
              lastStep={messages?.at(-1)?.at}
            />
            {/* With another tab of the side column open the plan is the flow strip. */}
            {showPlan && side.strip}
            <Composer
              key={chat.id}
              conversation={`chat:${chat.id}`}
              // With the side column closed the plan is the composer's top line, folded until opened (ADR 0043).
              {...(showPlan && !side.open && plan?.kind === "todo" && plan.items.length > 0
                ? { plan: <Plan items={plan.items} chatId={chat.id} compact /> }
                : {})}
              cwd={folder.trim() || "~"}
              initialModel={chat.model}
              initialAccountId={chat.accountId ?? ""}
              {...(bot
                ? {
                    onModelPick: ({ model, accountId }) => ({
                      type: "bot_set",
                      botId: bot.id,
                      model,
                      accountId,
                    }),
                  }
                : {})}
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
                ...(chat.answeredBy === undefined ? {} : { answeredBy: chat.answeredBy }),
                ...(chat.contextTokens === undefined ? {} : { contextTokens: chat.contextTokens }),
                ...(chat.contextBreakdown === undefined ? {} : { contextBreakdown: chat.contextBreakdown }),
                spend: chat,
                keepWarm: {
                  minutes: chat.keepWarmMinutes ?? 0,
                  set: (minutes) => ({ type: "chat_keep_warm", chatId: chat.id, minutes }),
                },
              }}
              placeholder={t("Reply…")}
              onSend={(text, model, accountId, controls, mode, attachments) => {
                const cwd = folder.trim() || "~";
                return {
                  type: "chat_send",
                  chatId: chat.id,
                  text,
                  ...(attachments.length > 0 ? { attachments } : {}),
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
                  startLike({ folder: folder.trim(), model: chat.model });
                  open({ page: "new" }, "tab");
                },
              }}
            />
            {call && <CallView chat={chat} call={call} onClose={() => setCall(undefined)} />}
          </FlowLayout>
        </MaybeAgents>
      </ChatDrawing>
    </ChatPreview>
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
 * The start screen starts a chat with Vidar: in the service's home folder unless the user chooses another.
 * One started from a conversation's New chat button begins in that conversation's folder with its model.
 * Vidar's agent runs, Claude Code and omp are started elsewhere (tasks, schedules, the chat's own tools),
 * never chosen here.
 */
/** How many conversations "Where you left off" lists. */
const LEFT_OFF = 3;

/**
 * "Where you left off" under the start screen's composer (ADR 0043): what waits for the owner first, then
 * what works now, then the latest; a click opens it.
 */
function LeftOff() {
  const { workspace } = useStore();
  const { open } = useNav();
  const now = new Date();
  const sessions: Session[] = [
    ...(workspace?.chats ?? [])
      .filter((chat) => !chat.imported)
      .map((item): Session => ({ kind: "chat", item })),
    ...(workspace?.runs ?? []).map((item): Session => ({ kind: "run", item })),
  ].sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt));
  const rank = (session: Session) =>
    session.item.status === "waiting"
      ? 0
      : session.item.status === "working" || session.item.status === "starting"
        ? 1
        : 2;
  const picks = [...sessions].sort((a, b) => rank(a) - rank(b)).slice(0, LEFT_OFF);
  if (picks.length === 0) return null;
  return (
    <section className="left-off" aria-label={t("Where you left off")}>
      <h2 className="left-off-title">{t("Where you left off")}</h2>
      {picks.map((session) => {
        const state = rank(session) === 0 ? "waiting" : rank(session) === 1 ? "working" : "idle";
        const view: PaneView =
          session.kind === "chat"
            ? { page: "chat", chatId: session.item.id }
            : { page: "run", runId: session.item.id };
        return (
          <button
            key={session.item.id}
            type="button"
            className="left-off-row"
            data-state={state}
            onClick={(event) => open(view, event)}
          >
            {state === "idle" ? <span className="left-off-mark" /> : <StatusMark status={state} />}
            <span className="left-off-name">{session.item.title}</span>
            <span className="left-off-when">
              {state === "waiting"
                ? t("Waiting for you")
                : state === "working"
                  ? t("working")
                  : rowTime(session.item.updatedAt, now)}
            </span>
          </button>
        );
      })}
    </section>
  );
}

export function NewConversation() {
  const { models, workspace, request } = useStore();
  const { go, addAccount } = useNav();
  const [from] = useState(pendingStart);
  // Taken once: the next start screen opened another way begins as usual.
  useEffect(forgetStart, []);
  const [folder, setFolder] = useState(from?.folder ?? "");
  // A split mounts this screen again at once: the folder chosen carries over (`leaveStart`). Taken in an
  // effect, since the old screen's cleanup runs after this one renders but before its effects.
  const folderNow = useRef(folder);
  folderNow.current = folder;
  useEffect(() => {
    const kept = takeLeftFolder();
    if (kept && !from?.folder) setFolder(kept);
    return () => leaveStart(folderNow.current);
  }, [from]);
  const initialModel = useMemo(() => {
    const last =
      from?.model ?? localStorage.getItem(LAST_CHAT_MODEL_KEY) ?? localStorage.getItem("vidar.lastModel");
    return last && models.some((m) => m.ref === last) ? last : (models[0]?.ref ?? "");
  }, [models, from]);

  return (
    <div className="chat-start">
      <AsciiField />
      {models.length === 0 ? (
        <div className="empty">
          <strong>{t("Add a model account to chat with Vidar.")}</strong>
          <span className="muted">
            {t("An API key, a subscription login or a local server (Ollama, LM Studio).")}
          </span>
          <div>
            <button type="button" className="button button-primary" onClick={addAccount}>
              {t("Add account")}
            </button>
          </div>
        </div>
      ) : (
        <div className="chat-welcome">
          <AsciiIntro />
          <h1>{greeting(workspace?.team.me.name)}</h1>
          <p className="muted">
            {t("Ask a question, or choose a folder to work in. Without one, tools use your home folder.")}
          </p>
        </div>
      )}
      <Composer
        initialModel={initialModel}
        leading={<FolderPicker value={folder} onChange={setFolder} />}
        withControls
        profileFolder={folder}
        cwd={folder.trim() || "~"}
        placeholder={t("Ask anything…")}
        onSend={(text, model, accountId, controls, _mode, attachments): Request => ({
          type: "chat_create",
          text,
          ...(attachments.length > 0 ? { attachments } : {}),
          model,
          controls,
          ...(folder ? { cwd: folder } : {}),
          ...(accountId ? { accountId } : {}),
        })}
        onSent={(ack) => {
          if (!ack.createdId) return;
          // This device's keep-warm default (Settings › Agent › Behaviour) for the new chat.
          const minutes = defaultKeepWarm();
          if (minutes > 0)
            void request({ type: "chat_keep_warm", chatId: ack.createdId, minutes }).catch(() => undefined);
          go({ page: "chat", chatId: ack.createdId });
        }}
      />
      {models.length > 0 && <LeftOff />}
    </div>
  );
}

const SEEN_KEY = "vidar.seen";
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
/** The Agents panel beside the thread, or the thread alone where the pane has no room for it (a device pane). */
function MaybeAgents({ on, ...props }: { on: boolean } & Parameters<typeof ChatAgents>[0]) {
  return on ? <ChatAgents {...props} /> : <>{props.children}</>;
}

export function ChatPane({
  chatId,
  showPlan = true,
  agents = true,
}: {
  chatId: string;
  showPlan?: boolean;
  /** Off in a device pane: the agents it writes to stay in its Steps, not in a panel over its chat. */
  agents?: boolean;
}) {
  const { workspace, openedChats, openChat } = useStore();
  const { go } = useNav();
  const listed = workspace?.chats.find((c) => c.id === chatId);
  // Older than the list keeps (an imported chat from years ago, say): the service sends it when opened.
  const chat = listed ?? openedChats.get(chatId);
  useEffect(() => {
    if (workspace && !listed) openChat(chatId);
  }, [workspace, listed, chatId, openChat]);
  if (chat) return <Conversation chat={chat} showPlan={showPlan} agents={agents} />;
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
