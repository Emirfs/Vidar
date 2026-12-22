import {
  type ChatMessage,
  type ChatSearchHit,
  type ChatSummary,
  type HelperView,
  isBusy,
  type PaneView,
  type RunSummary,
  type WorkspaceState,
} from "@vidar/protocol";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatAgents } from "./AgentFollow.tsx";
import { clockTime } from "./botWork.ts";
import { ChatDrawing } from "./CadPanel.tsx";
import { CallView } from "./CallView.tsx";
import { Composer, composeIn, LAST_CHAT_MODEL_KEY, rememberedControls } from "./Composer.tsx";
import { useConversationPanel } from "./ConversationPanel.tsx";
import { CallClient } from "./call.ts";
import { openConversationView } from "./conversationViews.ts";
import { chatFace, Face } from "./Face.tsx";
import { FolderPicker } from "./FolderInput.tsx";
import { locale, msg, t } from "./i18n.tsx";
import {
  ChatIcon,
  ChevronIcon,
  ClockIcon,
  EditIcon,
  MoreIcon,
  PinIcon,
  SendIcon,
  SplitRightIcon,
  TrashIcon,
} from "./icons.tsx";
import { defaultKeepWarm } from "./KeepWarmSettings.tsx";
import { IconButton } from "./keys.tsx";
import { foldList, type ListEntry, lead, rowBar, type ScheduleFold } from "./listFolds.ts";
import { MarkdownText } from "./markdown.tsx";
import { carriesView, dragViewProps, droppedView, type MenuEntry, type MenuItem, useMenu } from "./menu.tsx";
import { type Nav, useNav } from "./nav.tsx";
import { forgetStart, leaveStart, pendingStart, startLike, takeLeftFolder } from "./newStart.ts";
import { startingModel } from "./offeredModels.ts";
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
  showsCard,
  ThreadScroll,
  TurnStatus,
  UserMessage,
} from "./RunView.tsx";
import { isUnseen as movedSince, useSeen } from "./seen.ts";
import { type Ack, type Request, useDraft, useStore } from "./store.tsx";
import { AgentTurn, LiveThinking } from "./Turns.tsx";
import { foldNews, type NewsRun, type NewsState, type ThreadItem } from "./threadNoise.ts";
import { foldTurn, type TurnRow, toolResults } from "./turnFold.ts";
import {
  Elapsed,
  ENGINE_LABEL,
  FORWARD_LABEL,
  folderLabel,
  gatewayPaired,
  isTeam,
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
import type { FlowEntry } from "./WorkflowPanel.tsx";

/** A group's name in the list: the folder the conversations work in, the home folder as "Home folder". */
function folderGroup(place: string): string {
  return place === "~" ? t("Home folder") : place;
}

/**
 * The ways to open a conversation, for its menu. A new tab or a pane below stay a click modifier or a drop
 * away; the menu keeps the two most used.
 */
function openEntries(view: PaneView, open: Nav["open"]): MenuEntry[] {
  return [
    { label: t("Open"), icon: <ChatIcon />, run: () => open(view, "here") },
    { label: t("Open on the right"), icon: <SplitRightIcon />, run: () => open(view, "right") },
  ];
}

/** A row's "are you sure", in place of its buttons: the danger action, and Keep. */
function InlineConfirm({
  label,
  busy,
  onConfirm,
  onKeep,
}: {
  label: string;
  busy: boolean;
  onConfirm: () => void;
  onKeep: () => void;
}) {
  return (
    <div className="chat-item-actions chat-item-confirm">
      <button type="button" className="link-button link-danger" disabled={busy} onClick={onConfirm}>
        {label}
      </button>
      <button type="button" className="link-button" onClick={onKeep}>
        {t("Keep")}
      </button>
    </div>
  );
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

/**
 * A row's one line, after Atölye's list: the conversation's face, its title (bold while it has news), and at
 * the right how long its agent works, "question" while it waits on you, else when it last moved. A thin bar
 * at its left edge says working, waiting or failed from afar.
 */
function RowLine({
  session,
  title,
  when,
  unseen,
  mark,
}: {
  session: Session;
  title: string;
  /** When it last moved. */
  when: string;
  unseen: boolean;
  /** A small sign after the title: a schedule's clock, a fold's count. */
  mark?: ReactNode;
}) {
  const { workspace } = useStore();
  const { item } = session;
  const bar = rowBar(session);
  return (
    <>
      {workspace && <Face {...chatFace(item, workspace)} size="xs" />}
      <span className="chat-item-title" data-unseen={unseen || undefined}>
        {title}
      </span>
      {mark}
      <span className="chat-item-when" data-state={bar}>
        {bar === "wait" ? (
          t("question")
        ) : bar === "work" && item.turn ? (
          <Elapsed since={item.turn.startedAt} />
        ) : (
          when
        )}
      </span>
    </>
  );
}

function ChatListItem({
  chat,
  when,
  place,
  active,
  unseen,
  renaming,
  onRenameDone,
}: {
  chat: ChatSummary;
  /** When it last moved. */
  when: string;
  /** Where it works, in its tooltip. */
  place: string;
  active: boolean;
  unseen: boolean;
  renaming: boolean;
  onRenameDone: () => void;
}) {
  const { request, workspace } = useStore();
  const { view, go, open, renameChat } = useNav();
  const menu = useMenu();
  const target: PaneView = { page: "chat", chatId: chat.id };
  const session: Session = { kind: "chat", item: chat };
  const entries: MenuEntry[] = [
    ...openEntries(target, open),
    null,
    chat.pinned
      ? {
          label: t("Unpin"),
          icon: <PinIcon />,
          run: () => void request({ type: "chat_pin", chatId: chat.id, pinned: false }),
        }
      : {
          label: t("Pin"),
          icon: <PinIcon />,
          run: () => void request({ type: "chat_pin", chatId: chat.id, pinned: true }),
        },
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
    <div className="chat-item" data-bar={rowBar(session)} aria-current={active ? "page" : undefined}>
      <button
        type="button"
        className="chat-item-main"
        title={place ? `${chat.title}\n${place}` : chat.title}
        onClick={(event) => open(target, event)}
        onContextMenu={menu.onContextMenu(entries)}
        {...dragViewProps(target)}
      >
        <RowLine session={session} title={chat.title} when={when} unseen={unseen} />
      </button>
      {confirming ? (
        <InlineConfirm
          label={t("Delete")}
          busy={remove.busy}
          onConfirm={() => void remove.trigger()}
          onKeep={() => setConfirming(false)}
        />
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

/**
 * An agent run in the list: its status, title and where it works. Its menu deletes it once it rests (the
 * service refuses a busy run).
 */
function RunListItem({
  run,
  when,
  active,
  unseen,
  title = run.title,
  mark,
}: {
  run: RunSummary;
  when: string;
  active: boolean;
  unseen: boolean;
  /** The row's name: a schedule's run goes by its schedule. */
  title?: string;
  mark?: ReactNode;
}) {
  const { workspace, request } = useStore();
  const { view, go, open } = useNav();
  const menu = useMenu();
  const [confirming, setConfirming] = useState(false);
  const remove = useAction(
    () => request({ type: "run_remove", runIds: [run.id] }),
    () => {
      if (view.page === "run" && view.runId === run.id) go({ page: "new" });
    },
  );
  const target: PaneView = { page: "run", runId: run.id };
  const session: Session = { kind: "run", item: run };
  const busy = isBusy(run.status) || rowBar(session) === "wait";
  const more: MenuItem[] = [
    ...forwardEntries(session, workspace, request),
    ...(busy
      ? []
      : [{ label: t("Delete"), icon: <TrashIcon />, danger: true, run: () => setConfirming(true) }]),
  ];
  const entries: MenuEntry[] = [...openEntries(target, open), ...(more.length > 0 ? [null, ...more] : [])];
  return (
    <div className="chat-item" data-bar={rowBar(session)} aria-current={active ? "page" : undefined}>
      <button
        type="button"
        className="chat-item-main"
        title={`${title}\n${ENGINE_LABEL[run.engine]} · ${run.cwd}`}
        onClick={(event) => open(target, event)}
        onContextMenu={menu.onContextMenu(entries)}
        {...dragViewProps(target)}
      >
        <RowLine session={session} title={title} when={when} unseen={unseen} mark={mark} />
      </button>
      {confirming && !busy ? (
        <InlineConfirm
          label={t("Delete")}
          busy={remove.busy}
          onConfirm={() => void remove.trigger()}
          onKeep={() => setConfirming(false)}
        />
      ) : (
        <RowButtons view={target} entries={entries} />
      )}
      {remove.error && (
        <span className="inline-error" role="alert">
          {remove.error}
        </span>
      )}
      <HelperList helpers={run.helpers} />
    </div>
  );
}

/** The clock after a schedule's row: its runs come from a schedule, not from someone typing. */
function ScheduleMark({ count }: { count?: number }) {
  return (
    <span className="chat-item-mark" title={t("Runs on a schedule")}>
      <ClockIcon />
      {count !== undefined && <span className="chat-item-mark-count">{count}</span>}
    </span>
  );
}

/**
 * A schedule's runs as one row named after the schedule. A follow-up schedule keeps one run, so this is
 * usually just that run's row with a clock; with more, the row shows the newest one's face and state and
 * opens to the rest.
 */
function ScheduleRow({
  fold,
  open,
  onToggle,
  activeId,
  rowWhen,
  isUnseen,
}: {
  fold: ScheduleFold;
  open: boolean;
  onToggle: () => void;
  activeId: string | undefined;
  rowWhen: (iso: string) => string;
  isUnseen: (session: Session) => boolean;
}) {
  const [newest] = fold.runs;
  if (!newest) return null;
  const runRow = (run: RunSummary, title?: string, mark?: ReactNode) => (
    <RunListItem
      key={run.id}
      run={run}
      when={rowWhen(run.updatedAt)}
      active={run.id === activeId}
      unseen={isUnseen({ kind: "run", item: run })}
      title={title}
      mark={mark}
    />
  );
  if (fold.runs.length === 1) return runRow(newest, fold.name, <ScheduleMark />);
  const session: Session = { kind: "run", item: newest };
  return (
    <div className="schedule-fold">
      <div className="chat-item" data-bar={rowBar(session)}>
        <button type="button" className="chat-item-main" aria-expanded={open} onClick={onToggle}>
          <RowLine
            session={session}
            title={fold.name}
            when={rowWhen(newest.updatedAt)}
            unseen={fold.runs.some((run) => isUnseen({ kind: "run", item: run }))}
            mark={<ScheduleMark count={fold.runs.length} />}
          />
        </button>
      </div>
      <Fold open={open}>{fold.runs.map((run) => runRow(run))}</Fold>
    </div>
  );
}

/**
 * Which conversations the list shows: those started here, or those imported from claude.ai. Claude Code's
 * sessions are not listed (ADR 0047): they become memory cards, and their text is found by search.
 */
type ListTab = "here" | "claude";
const LIST_TABS: readonly ListTab[] = ["here", "claude"];
const LIST_TAB_KEY = "vidar.recents.tab";

function tabOf(session: Session): ListTab {
  return session.kind === "chat" && session.item.imported?.source === "claude" ? "claude" : "here";
}

/** A tab's name: Vidar's own, or the product a chat was imported from. Product names stay as they are. */
function tabLabel(tab: ListTab): string {
  return tab === "here" ? "Vidar" : "Claude";
}

/** When a row last moved: the time today, Yesterday, the weekday within the week, else the date. */
function rowTime(iso: string, now: Date): string {
  const at = new Date(iso);
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const time = at.getTime();
  if (time >= dayStart) return at.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  if (time >= dayStart - DAY_MS) return t("Yesterday");
  if (time >= dayStart - 6 * DAY_MS) return at.toLocaleDateString(locale(), { weekday: "short" });
  return at.toLocaleDateString(locale(), {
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
  items: ListEntry[];
  topics: { key: string; name: string; items: Session[] }[];
  /** Not a folder, a plain heading: Pinned, Chats. */
  plain?: true;
}

type GroupBy = "recent" | "project";
const GROUP_BY_KEY = "vidar.sidebar.groupBy";
const GROUP_BY_LABEL: Record<GroupBy, string> = {
  recent: msg("Recent"),
  project: msg("Project"),
};
const DAY_MS = 86_400_000;

/**
 * How the list groups, kept on this device: newest first in one list (the default), or by project. A status
 * or date grouping kept from before reads as the default: Home's lanes show those now.
 */
function useGroupBy(): [GroupBy, (next: GroupBy) => void] {
  const [groupBy, setGroupBy] = useState<GroupBy>(() => {
    try {
      return localStorage.getItem(GROUP_BY_KEY) === "project" ? "project" : "recent";
    } catch {
      return "recent";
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

/**
 * Which groups are flipped from how they start, kept on this device: folder and topic keys (`f:`, `t:`) are
 * folded, the folds that start closed (`open:older`, `open:failed`, `open:s:<schedule>`) are opened.
 */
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
 * A folder's, a topic's or a fold's heading: a click folds it. Folded, it still says how many it holds and
 * whether one works (`*`), waits for you or is new. A chat dropped on a topic moves under it (on a folder:
 * out of any topic); the Older and failed folds take no drop.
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
  /** Absent when the label already says the count (the failed fold). */
  signs?: { count: number; working: boolean; waiting: boolean; unseen: boolean };
  onToggle: () => void;
  onDropChat?: (chatId: string) => void;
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
          if (!onDropChat || !carriesView(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          setOver(false);
          const view = droppedView(event);
          if (!onDropChat || view?.page !== "chat") return;
          event.preventDefault();
          onDropChat(view.chatId);
        }}
      >
        <span className="group-head-chevron" aria-hidden="true">
          <ChevronIcon />
        </span>
        <span className="group-head-label">{label}</span>
        {signs && (
          <span className="group-head-signs">
            {!open && signs.working && <StatusMark status="working" />}
            {!open && signs.waiting && <StatusMark status="waiting" />}
            {!open && signs.unseen && <span className="unseen-dot" title={t("New since you last looked")} />}
            <span className="group-head-count">{signs.count}</span>
          </span>
        )}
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
 * sessions never bury the work of the day. Pinned chats stay on top; the rest follow under Chats, or grouped
 * by project. A schedule's runs fold under one row; what did not move for two weeks folds under Older and
 * failed runs into one row at the bottom (`foldList`). What waits for you, works or is done is Home's to
 * show. Anything that moved while it was not on screen is bold until it is looked at.
 */
export function ConversationList({
  visibleIds,
  focusedId: activeId,
  renamingId,
  onRenameDone,
  searching,
}: {
  /** Conversations shown in a pane of the active tab right now: they count as seen. */
  visibleIds: ReadonlySet<string>;
  /** The conversation in the focused pane. */
  focusedId?: string;
  renamingId?: string;
  onRenameDone: () => void;
  /** The filter field and the grouping are shown (the list head's search button). */
  searching: boolean;
}) {
  const { workspace, request } = useStore();
  const seen = useSeen();
  const [folded, toggleFold] = useFolded();
  const [groupBy, setGroupBy] = useGroupBy();
  const menu = useMenu();
  const [query, setQuery] = useState("");
  /** Messages of imported chats the filter found (ADR 0025): with some, the list is not "nothing". */
  const [importedHits, setImportedHits] = useState(0);
  const [confirmingClear, setConfirmingClear] = useState(false);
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
  const scheduleNames = useMemo(
    () => new Map((workspace?.schedules ?? []).map(({ schedule }) => [schedule.id, schedule.name])),
    [workspace?.schedules],
  );

  const isUnseen = ({ kind, item }: Session) => !visibleIds.has(item.id) && movedSince(seen, kind, item);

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
  /** The bots' and devices' own chats, by their bot's or device's name, for the row's tooltip. */
  const botNames = new Map<string, string>([
    ...(workspace?.bots ?? []).flatMap((bot): [string, string][] =>
      bot.chatId ? [[bot.chatId, bot.name]] : [],
    ),
    ...(workspace?.devices.list ?? []).flatMap((device): [string, string][] =>
      device.chatId ? [[device.chatId, device.label]] : [],
    ),
  ]);
  // A schedule's run is found by its schedule's name too: the row goes by that name.
  const found = needle
    ? sessions.filter((session) => {
        const schedule = session.kind === "run" && session.item.scheduleId;
        const name = schedule ? (scheduleNames.get(schedule) ?? "") : "";
        return `${session.item.title} ${placeOf(session)} ${name}`.toLocaleLowerCase().includes(needle);
      })
    : sessions;
  // A tab shows while it holds something; Vidar's own is always there.
  const tabs = LIST_TABS.filter((tab) => tab === "here" || sessions.some((s) => tabOf(s) === tab));
  const tab = tabs.includes(chosenTab) ? chosenTab : "here";
  const counts = new Map(tabs.map((each) => [each, found.filter((s) => tabOf(s) === each).length]));

  // Pinned chats come first. The rest, folded (`foldList`), follow newest first or by the folder it works
  // in (ADR 0043), the folder that moved last first, so a project's conversations stay together. The bots'
  // and devices' own chats sit among the others with their faces.
  const inThisTab = found.filter((session) => tabOf(session) === tab);
  const pinned = inThisTab.filter((session) => session.kind === "chat" && session.item.pinned);
  const { entries, older, failed } = foldList(
    inThisTab.filter((session) => !(session.kind === "chat" && session.item.pinned)),
    scheduleNames,
    now.getTime(),
  );
  /** Entries under a plain heading, left out while empty. */
  const plainSection = (key: string, label: string, items: ListEntry[]): Section[] =>
    items.length > 0 ? [{ key, label, items, topics: [], plain: true }] : [];
  // Inside a folder, chats with a topic gather under it (the topic that moved last first); the rest follow.
  const byProject = (): Section[] => {
    const groups = new Map<string, ListEntry[]>();
    for (const entry of entries) {
      const label = folderGroup(placeOf(lead(entry)));
      groups.set(label, [...(groups.get(label) ?? []), entry]);
    }
    return [...groups].map(([label, items]): Section => {
      const topics = new Map<string, Session[]>();
      const loose: ListEntry[] = [];
      for (const entry of items) {
        const topic = entry.kind === "chat" ? entry.item.topic : undefined;
        if (entry.kind === "chat" && topic) topics.set(topic, [...(topics.get(topic) ?? []), entry]);
        else loose.push(entry);
      }
      return {
        key: `f:${label}`,
        label,
        items: loose,
        topics: [...topics].map(([name, list]) => ({ key: `t:${label}/${name}`, name, items: list })),
      };
    });
  };
  const sections: Section[] = [
    ...plainSection("p:Pinned", t("Pinned"), pinned),
    ...(groupBy === "recent" ? plainSection("r:Chats", t("Chats"), entries) : byProject()),
  ];
  const inTab = sessions.some((s) => tabOf(s) === tab);
  // While filtering, every group is open: what matches must show.
  const isFolded = (key: string) => !needle && folded.has(key);
  /** The folds that start closed: open while filtering, or once opened. */
  const isOpened = (key: string) => Boolean(needle) || folded.has(`open:${key}`);
  const rowWhen = (iso: string) => rowTime(iso, now);
  const clear = useAction(
    (runIds: string[]) => request({ type: "run_remove", runIds }),
    () => setConfirmingClear(false),
  );

  const row = (entry: ListEntry) => {
    if (entry.kind === "schedule")
      return (
        <ScheduleRow
          key={`s:${entry.scheduleId}`}
          fold={entry}
          open={isOpened(`s:${entry.scheduleId}`)}
          onToggle={() => toggleFold(`open:s:${entry.scheduleId}`)}
          activeId={activeId}
          rowWhen={rowWhen}
          isUnseen={isUnseen}
        />
      );
    const when = rowWhen(entry.item.updatedAt);
    return entry.kind === "chat" ? (
      <ChatListItem
        key={entry.item.id}
        chat={entry.item}
        when={when}
        place={folderGroup(botNames.get(entry.item.id) ?? placeOf(entry))}
        active={entry.item.id === activeId}
        unseen={isUnseen(entry)}
        renaming={entry.item.id === renamingId}
        onRenameDone={onRenameDone}
      />
    ) : (
      <RunListItem
        key={entry.item.id}
        run={entry.item}
        when={when}
        active={entry.item.id === activeId}
        unseen={isUnseen(entry)}
      />
    );
  };
  /** What a folded group still says: how many, and whether one works, waits or is new. */
  const signs = (items: readonly ListEntry[]) => {
    const all = items.flatMap((entry) =>
      entry.kind === "schedule" ? entry.runs.map((item): Session => ({ kind: "run", item })) : [entry],
    );
    return {
      count: items.length,
      working: all.some(({ item }) => item.status === "working" || item.status === "starting"),
      waiting: all.some(({ item }) => item.status === "waiting"),
      unseen: all.some(isUnseen),
    };
  };
  const olderOpen = isOpened("older");
  const failedOpen = isOpened("failed");

  return (
    <div className="conversation-list">
      <div className="chat-search-row" hidden={!searching && !needle}>
        <input
          type="search"
          className="chat-search"
          value={query}
          placeholder={t("Filter conversations")}
          aria-label={t("Search conversations")}
          // biome-ignore lint/a11y/noAutofocus: the search button was just pressed to type here.
          autoFocus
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
              (["recent", "project"] as const).map((how) => ({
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
              title={each === "claude" ? t("Imported from Claude") : undefined}
              onClick={() => chooseTab(each)}
            >
              <span className="list-tab-name">{tabLabel(each)}</span>
              <span className="list-tab-count">{counts.get(each) ?? 0}</span>
            </button>
          ))}
        </div>
      )}
      <ScopeFilter workspace={workspace} scope={scope} onChange={setScope} />
      <div className="chat-groups" role={tabs.length > 1 ? "tabpanel" : undefined}>
        {!inTab && (
          <p className="muted chat-list-empty">{t("Your chats and agent runs will appear here.")}</p>
        )}
        {inTab &&
          sections.length === 0 &&
          older.length === 0 &&
          failed.length === 0 &&
          importedHits === 0 && <p className="muted chat-list-empty">{t("Nothing matches.")}</p>}
        {sections.map((section) => {
          const all = [...section.items, ...section.topics.flatMap((topic) => topic.items)];
          const open = !isFolded(section.key);
          return (
            <section key={section.key} className="chat-group">
              {section.plain ? (
                <h2 className="chat-group-plain">{section.label}</h2>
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
                    <Fold open={topicOpen}>{topic.items.map(row)}</Fold>
                  </div>
                );
              })}
              <Fold open={open || Boolean(section.plain)}>{section.items.map(row)}</Fold>
            </section>
          );
        })}
        {older.length > 0 && (
          <section className="chat-group chat-fold">
            <GroupHead
              level="folder"
              label={t("Older")}
              open={olderOpen}
              signs={signs(older)}
              onToggle={() => toggleFold("open:older")}
            />
            <Fold open={olderOpen}>{older.map(row)}</Fold>
          </section>
        )}
        {failed.length > 0 && (
          <section className="chat-group chat-fold" data-failed>
            <div className="chat-fold-head">
              <GroupHead
                level="folder"
                label={t("{count} failed", { count: failed.length })}
                open={failedOpen}
                onToggle={() => toggleFold("open:failed")}
              />
              {confirmingClear ? (
                <InlineConfirm
                  label={t("Clear")}
                  busy={clear.busy}
                  onConfirm={() => void clear.trigger(failed.map((run) => run.id))}
                  onKeep={() => setConfirmingClear(false)}
                />
              ) : (
                <button type="button" className="link-button" onClick={() => setConfirmingClear(true)}>
                  {t("Clear")}
                </button>
              )}
            </div>
            {clear.error && (
              <span className="inline-error" role="alert">
                {clear.error}
              </span>
            )}
            <Fold open={failedOpen}>{failed.map((run) => row({ kind: "run", item: run }))}</Fold>
          </section>
        )}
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
            "Imported from Claude Code on {date}, to read only. What was decided and learned in it is in Memory as cards.",
            { date: day(chat.imported.at) },
          )
        : t(
            "Imported from Claude on {date}. The earlier answers are Claude's; what you send now goes to {model}. Files you uploaded to Claude are not in its export.",
            { date: day(chat.imported?.at ?? chat.createdAt), model: chat.model },
          )}
    </li>
  );
}

/**
 * Forks the chat at a message: a new chat with everything before it opens. At your own message its text waits
 * in the new chat's box to change and send; at an answer the new chat goes on from that answer.
 */
function ForkAction({ chatId, seq, text }: { chatId: string; seq: number; text?: string }) {
  const { request } = useStore();
  const { open } = useNav();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <>
      <button
        type="button"
        className="link-button"
        disabled={busy}
        title={
          text === undefined
            ? t("A new chat that goes on from this answer; this one stays as it is")
            : t("A new chat with everything before this message, which waits in its box to change and send")
        }
        onClick={async () => {
          setBusy(true);
          setError(undefined);
          const ack = await request({ type: "chat_fork", chatId, seq });
          setBusy(false);
          if (!ack.ok || !ack.createdId) {
            setError(ack.error ?? t("The request failed."));
            return;
          }
          if (text !== undefined) composeIn(`chat:${ack.createdId}`, text);
          open({ page: "chat", chatId: ack.createdId });
        }}
      >
        {text === undefined ? t("Fork from here") : t("Edit in a new chat")}
      </button>
      {error && (
        <span className="inline-error" role="alert">
          {error}
        </span>
      )}
    </>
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
          at={message.at}
          attachments={message.attachments}
          actions={
            host.kind === "chat" ? (
              <ForkAction chatId={host.chat.id} seq={message.seq} text={message.text} />
            ) : undefined
          }
        />
      );
    case "assistant":
      // An answer that only called tools has no text: its tool cards follow.
      if (message.text === "") return null;
      return (
        <AgentMessage
          id={String(message.seq)}
          text={message.text}
          model={message.model}
          speaker={speaker}
          actions={host.kind === "chat" ? <ForkAction chatId={host.chat.id} seq={message.seq} /> : undefined}
        />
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

/** How a chat's thread item reads as a row for `foldTurn`: a folded run of board news is a note. */
const chatRow = (item: ThreadItem<ChatMessage>): TurnRow =>
  item.run
    ? { role: "note", at: (item.run.lines[0] as ChatMessage).at }
    : { role: item.message.role, at: item.message.at, text: item.message.text, event: item.message.event };

const itemKey = (item: ThreadItem<ChatMessage>): string =>
  item.run ? `news:${(item.run.lines[0] as ChatMessage).seq}` : String(item.message.seq);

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
  // The plan shows above the composer, or in the device pane's header: the `todo` tool's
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
    return foldTurn(foldNews(shown), chatRow, toolResults(messages ?? []), chat.status !== "idle");
  }, [messages, index, planShown, chat.status]);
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
  useConversationPanel({
    conversation: `chat:${chat.id}`,
    host,
    entries: flowEntries,
    index,
    plan: plan?.kind === "todo" ? plan.items : undefined,
    loaded: messages !== undefined,
  });
  const speaker = useSpeaker();
  const threadRow = (item: ThreadItem<ChatMessage>): ReactNode =>
    item.run ? (
      <NewsRunLine key={itemKey(item)} run={item.run} />
    ) : (
      <MessageView
        key={item.message.seq}
        message={item.message}
        host={host}
        index={index}
        speaker={speaker}
        onContinue={item.message.seq === continueAt ? continueTurn : undefined}
      />
    );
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
          <div className="conversation">
            <ThreadScroll
              id={chat.id}
              follow={messages?.length ?? 0}
              pin={messages?.filter((message) => message.role === "user").length}
              busy={chat.status !== "idle"}
            >
              <ol className="chat-thread">
                {chat.forkedFrom && (
                  <li className="timeline-note chat-handover-link">
                    {t(
                      "Forked from another chat: the messages below came from there, and that chat stays as it was.",
                    )}{" "}
                    <button
                      type="button"
                      className="link-button"
                      onClick={(event) =>
                        open({ page: "chat", chatId: chat.forkedFrom?.chatId as string }, event)
                      }
                    >
                      {t("Open it")}
                    </button>
                  </li>
                )}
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
                {thread.map((entry) =>
                  entry.kind === "turn" ? (
                    <AgentTurn
                      key={`turn:${itemKey(entry.turn.first)}`}
                      turn={entry.turn}
                      host={host}
                      index={index}
                      renderItem={threadRow}
                    />
                  ) : (
                    threadRow(entry.item)
                  ),
                )}
                {chat.status === "working" && <LiveThinking host={host} />}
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
            {/* A Claude Code session is kept to read and to recall (ADR 0047): its work became memory cards. */}
            {chat.imported?.source !== "claude-code" && (
              <Composer
                key={chat.id}
                conversation={`chat:${chat.id}`}
                // The plan is the composer's top line, folded until opened (ADR 0043).
                {...(showPlan && plan?.kind === "todo" && plan.items.length > 0
                  ? {
                      plan: (
                        <Plan
                          items={plan.items}
                          chatId={chat.id}
                          compact
                          onFlow={() => openConversationView(`chat:${chat.id}`, "flow")}
                        />
                      ),
                    }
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
            )}
            {call && <CallView chat={chat} call={call} onClose={() => setCall(undefined)} />}
          </div>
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
    return startingModel(models, last) ?? "";
  }, [models, from]);

  return (
    <div className="chat-start">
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
