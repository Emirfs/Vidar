import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AccountView,
  Layout,
  LayoutTab,
  PaneLeaf,
  PaneView,
  Schedule,
  Task,
  WorkspaceState,
} from "@vidar/protocol";
import { isBusy } from "@vidar/protocol";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AccountDialog } from "./AccountDialog.tsx";
import { AsciiIntro } from "./AsciiIntro.tsx";
import { type Command, CommandPalette } from "./CommandPalette.tsx";
import { ConversationList } from "./Conversations.tsx";
import { DeviceAvatar } from "./DeviceIdentity.tsx";
import { requestAddDevice, requestOpenDevice, showDeviceError } from "./DevicesPage.tsx";
import { OpenDocDialog, reloadDocs } from "./DocView.tsx";
import { onOpenFiles } from "./desktop.ts";
import { FileDrop } from "./FileDrop.tsx";
import { language, msg, plural, setLanguage, t } from "./i18n.tsx";
import {
  AgentIcon,
  ArtifactIcon,
  BoardIcon,
  BotIcon,
  BranchIcon,
  ChevronIcon,
  ChipIcon,
  CloseIcon,
  CubeIcon,
  DocIcon,
  InboxIcon,
  JiraIcon,
  MailIcon,
  MenuIcon,
  MoreIcon,
  NotebookIcon,
  OperationsIcon,
  OverviewIcon,
  PlusIcon,
  RunsIcon,
  SearchIcon,
  SettingsIcon,
  SidebarIcon,
  SunMoonIcon,
  TalkIcon,
  TodayIcon,
  Wordmark,
} from "./icons.tsx";
import { IconButton, keyLabel, matchesCombo } from "./keys.tsx";
import {
  addTab,
  closeOtherTabs,
  closePane,
  closeTab,
  type Direction,
  defaultLayout,
  findView,
  focusPane,
  gridTab,
  leaves,
  mergeTab,
  movePane,
  moveTab,
  moveTabTo,
  neighbor,
  newTab,
  pinTab,
  type SplitPath,
  sameView,
  setRatio,
  setView,
  splitPane,
  toggleZoom,
} from "./layout.ts";
import { type MenuEntry, MenuProvider, useMenu } from "./menu.tsx";
import { NewRunDialog } from "./NewRunDialog.tsx";
import { type Nav, NavContext, type OpenModifiers, type Placement, placementOf } from "./nav.tsx";
import { useNotifications } from "./notify.ts";
import { EscalationAlert } from "./OperationsPage.tsx";
import { PeekLayer } from "./Peek.tsx";
import { unique } from "./paletteMatch.ts";
import { familyOf, PLACES } from "./places.ts";
import { usePreferences } from "./preferences.ts";
import { lookSocket } from "./pwa.ts";
import { ScheduleDialog } from "./ScheduleDialog.tsx";
import { isSettingsPage, settingsPages, settingsView } from "./Settings.tsx";
import { combosFor, IN_TAURI, SHORTCUTS, type ShortcutId, shortcutCapture } from "./shortcuts.ts";
import { ServiceProvider, useStore } from "./store.tsx";
import { TaskDialog } from "./TaskDialog.tsx";
import {
  claimTabs,
  dropTarget,
  MAIN_WINDOW,
  newWindowLabel,
  openWindow,
  releaseWindow,
  STARTING_MS,
  showInWindow,
  useTabWindows,
  WINDOW_LABEL,
} from "./tabWindows.ts";
import { UpdatePrompt } from "./UpdatePrompt.tsx";
import { folderLabel, gatewayPaired, needsYou, TASK_STATUS_LABEL, timeAgo, toggleForward } from "./ui.tsx";
import { startUpdateChecks } from "./updater.ts";
import { describeView, type PaneActions, StatusBar, TabBar, TabBody } from "./Workspace.tsx";

/**
 * Which tab this window shows. The main window remembers it across restarts; a window a tab was torn off
 * into keeps it for as long as it is open.
 */
const activeTabStore: Pick<Storage, "getItem" | "setItem"> =
  WINDOW_LABEL === MAIN_WINDOW ? localStorage : sessionStorage;
const ACTIVE_TAB_KEY = "vidar.activeTab";
const SIDEBAR_KEY = "vidar.sidebar";

/** A narrow window, or a phone held sideways (short and touch); the stylesheet's narrow rules ask the same. */
export const NARROW_QUERY = "(max-width: 860px), (pointer: coarse) and (max-height: 600px)";

function useNarrow(): boolean {
  const query = NARROW_QUERY;
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setNarrow(list.matches);
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

/**
 * The layout lives in the service, like Tern's daemon-owned sessions: every window shows the same tabs
 * and they come back after a restart. Edits apply here at once and are sent a moment later; the
 * service's copy is adopted whenever no edit of ours is on its way.
 */
function useSharedLayout(): [Layout, (change: (layout: Layout) => Layout) => void] {
  const { workspace, request } = useStore();
  const [layout, setLayout] = useState<Layout>(defaultLayout);
  const version = useRef(0);
  const pending = useRef(false);
  /** The look-only page (ADR 0042 §3B) takes the owner's layout once and then keeps its own. */
  const adopted = useRef(false);
  const serverLayout = workspace?.layout;
  const connected = workspace !== undefined;

  useEffect(() => {
    if (!connected || pending.current) return;
    if (lookSocket !== undefined) {
      if (adopted.current || serverLayout === undefined) return;
      adopted.current = true;
    }
    if (serverLayout === undefined) {
      // A fresh service: ours becomes the workspace's first layout.
      pending.current = true;
      version.current++;
      setLayout((current) => ({ tabs: [...current.tabs] }));
      return;
    }
    setLayout((current) =>
      JSON.stringify(current) === JSON.stringify(serverLayout) ? current : serverLayout,
    );
  }, [connected, serverLayout]);

  useEffect(() => {
    if (!pending.current) return;
    // A look-only page may not change the owner's layout: its tabs stay in this page.
    if (lookSocket !== undefined) {
      pending.current = false;
      return;
    }
    const sent = version.current;
    const timer = window.setTimeout(() => {
      void request({ type: "layout_set", layout }).then(() => {
        // Frames sent after the ack carry this layout; until then an older one may still arrive.
        if (version.current === sent) pending.current = false;
      });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [layout, request]);

  const update = useCallback((change: (layout: Layout) => Layout) => {
    pending.current = true;
    version.current++;
    setLayout(change);
  }, []);
  return [layout, update];
}

/**
 * The wordmark tells how Vidar is: its letters sink into the fog while the service is out of reach, and the V
 * breathes while an agent works (a run or a chat). Styled in `styles.css` under `.product-name`.
 */
function LiveWordmark({ height }: { height: number }) {
  const { connection, workspace } = useStore();
  const working =
    (workspace?.runs ?? []).some((run) => isBusy(run.status)) ||
    (workspace?.chats ?? []).some((chat) => chat.status === "working");
  return (
    <span className="product-name" data-connection={connection.state} data-working={working || undefined}>
      <Wordmark height={height} />
    </span>
  );
}

/**
 * Until the service first answers: Vidar's mark decoding out of the night (`AsciiIntro`), the wordmark and
 * how the connection is going. It fades away once the workspace arrives, and does not come back on a later
 * reconnect (the status bar and the wordmark say that).
 */
function Splash() {
  const { workspace, connection } = useStore();
  const ready = workspace !== undefined;
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => setGone(true), 700);
    return () => clearTimeout(timer);
  }, [ready]);
  if (gone) return null;
  return (
    <div className="splash" data-ready={ready || undefined} aria-hidden={ready || undefined}>
      <AsciiIntro />
      <Wordmark height={22} />
      <p className="splash-state" role="status">
        {connection.state === "incompatible" ? t("Version mismatch") : t("Connecting…")}
      </p>
    </div>
  );
}

export function App() {
  return (
    <ServiceProvider>
      <LanguageScope>
        <MenuProvider>
          <Shell />
          <Splash />
        </MenuProvider>
      </LanguageScope>
    </ServiceProvider>
  );
}

/**
 * Puts the user's language in place before anything renders, and renders everything again when it
 * changes: the key remounts the shell, so every `t` reads the new language at once.
 */
function LanguageScope({ children }: { children: ReactNode }) {
  const { workspace } = useStore();
  const wanted = workspace?.preferences.language ?? language();
  if (wanted !== language() || document.documentElement.lang !== wanted) setLanguage(wanted);
  return <Fragment key={wanted}>{children}</Fragment>;
}

/**
 * The sidebar's groups below New chat, each under a small heading; the conversations follow under Chats.
 * Boxes is the ESP boards' place, Work the pages of the day's work. More is one item that opens a menu with
 * every other place.
 */
type NavGroup = "boxes" | "work" | "more";

const NAV_GROUPS: readonly { id: Exclude<NavGroup, "more">; label: string }[] = [
  { id: "boxes", label: msg("Boxes") },
  { id: "work", label: msg("Work") },
];

/**
 * Every place, in its group and in the order it is listed: Boxes and Work in the sidebar (and the rail), the
 * rest in More's menu. Each opens the first page of its family and shows the others as tabs; Ctrl+K reaches
 * every page all the same. `view` is what a click opens; `current` tells whether the focused pane shows it.
 */
const NAV_ITEMS: {
  id: string;
  group: NavGroup;
  label: string;
  icon: ReactNode;
  view: (owner: boolean) => PaneView;
  current: (view: PaneView) => boolean;
  /** A count worth a badge, e.g. unread inbox items; `badgeLabel` says what it counts to a screen reader. */
  badge?: (workspace: WorkspaceState | undefined) => number;
  badgeLabel?: string;
  /** Shown to the owner only, like the owner's settings sections. */
  ownerOnly?: true;
}[] = [
  {
    id: "devices",
    group: "boxes",
    label: msg("All boxes"),
    icon: <ChipIcon />,
    view: () => ({ page: "devices" }),
    // A box's own pane lights its row below this one (`SIDEBAR_BOXES`).
    current: (view) => view.page === "devices" || view.page === "camera",
    ownerOnly: true,
  },
  {
    id: "today",
    group: "work",
    label: msg("Today"),
    icon: <TodayIcon />,
    view: () => ({ page: "today" }),
    current: (view) => view.page === "today",
    ownerOnly: true,
  },
  {
    id: "talk",
    group: "work",
    label: msg("Agent conversations"),
    icon: <TalkIcon />,
    view: () => ({ page: "talk" }),
    current: (view) => view.page === "talk",
    // A held conversation waits for the owner.
    badge: (workspace) => workspace?.talk.threads.filter((thread) => thread.held).length ?? 0,
    badgeLabel: msg("held"),
    ownerOnly: true,
  },
  {
    id: "jira",
    group: "work",
    label: msg("Jira"),
    icon: <JiraIcon />,
    view: () => ({ page: "jira" }),
    current: (view) => view.page === "jira",
    ownerOnly: true,
  },
  {
    id: "operations",
    group: "work",
    label: msg("Field"),
    icon: <OperationsIcon />,
    view: () => ({ page: "operations" }),
    current: (view) => view.page === "operations" || view.page === "field",
    badge: (workspace) => workspace?.field.incidents.filter((i) => i.status !== "resolved").length ?? 0,
    badgeLabel: msg("open"),
    ownerOnly: true,
  },
  {
    id: "github",
    group: "work",
    label: msg("GitHub"),
    icon: <BranchIcon />,
    view: () => ({ page: "github" }),
    current: (view) => view.page === "github",
    ownerOnly: true,
  },
  {
    id: "inbox",
    group: "more",
    label: msg("Inbox"),
    icon: <InboxIcon />,
    view: () => ({ page: "inbox" }),
    current: (view) => view.page === "inbox" || view.page === "task",
    badge: (workspace) => workspace?.inboxUnread ?? 0,
    badgeLabel: msg("unread"),
  },
  {
    id: "board",
    group: "more",
    label: msg("Board"),
    icon: <BoardIcon />,
    view: () => ({ page: "board" }),
    current: (view) => view.page === "board",
  },
  {
    id: "overview",
    group: "more",
    label: msg("Overview"),
    icon: <OverviewIcon />,
    view: () => ({ page: "overview" }),
    current: (view) => view.page === "overview",
  },
  {
    id: "runs",
    group: "more",
    label: msg("Runs"),
    icon: <RunsIcon />,
    view: () => ({ page: "runs" }),
    current: (view) => view.page === "runs",
  },
  {
    id: "memory",
    group: "more",
    label: msg("Memory"),
    icon: <DocIcon />,
    view: () => ({ page: "memory" }),
    current: (view) => view.page === "memory",
  },
  {
    id: "notebook",
    group: "more",
    label: msg("Notebook"),
    icon: <NotebookIcon />,
    view: () => ({ page: "notebook" }),
    current: (view) => view.page === "notebook",
  },
  {
    id: "artifacts",
    group: "more",
    label: msg("Artifacts"),
    icon: <ArtifactIcon />,
    view: () => ({ page: "artifacts" }),
    current: (view) => view.page === "artifacts",
  },
  {
    id: "designs",
    group: "more",
    label: msg("Designs"),
    icon: <CubeIcon />,
    view: () => ({ page: "designs" }),
    current: (view) => view.page === "designs" || view.page === "design" || view.page === "parts",
  },
  {
    id: "bots",
    group: "more",
    label: msg("Bots"),
    icon: <BotIcon />,
    view: () => ({ page: "bots" }),
    current: (view) => view.page === "bots",
    ownerOnly: true,
  },
  {
    id: "agents",
    group: "more",
    label: msg("Agent map"),
    icon: <AgentIcon />,
    view: () => ({ page: "agents" }),
    current: (view) => view.page === "agents",
    ownerOnly: true,
  },
  {
    id: "mail",
    group: "more",
    label: msg("Mail accounts"),
    icon: <MailIcon />,
    view: () => ({ page: "mail" }),
    current: (view) => view.page === "mail",
    ownerOnly: true,
  },
  {
    id: "settings",
    group: "more",
    label: msg("Settings"),
    icon: <SettingsIcon />,
    view: settingsView,
    current: (view) => isSettingsPage(view.page),
  },
];

/** How many boxes the open sidebar lists by name under All boxes; the Boxes page shows every one. */
const SIDEBAR_BOXES = 8;

/** How many of the conversations that changed last the palette lists under Recent. */
const RECENT_CONVERSATIONS = 5;

/** A repository as the palette's target: the same folder however its path is written. */
const gitTarget = (path: string) =>
  `git:${path
    .replace(/[\\/]+$/, "")
    .replace(/\\/g, "/")
    .toLowerCase()}`;

/** What a view shows, as a palette target (`Command.target`): an open tab and the command that opens it agree. */
function viewTarget(view: PaneView): string | undefined {
  switch (view.page) {
    case "chat":
      return `chat:${view.chatId}`;
    case "run":
      return `run:${view.runId}`;
    case "task":
      return `task:${view.taskId}`;
    case "design":
      return `design:${view.designId}`;
  }
  // A page alone is the page itself; one with a bot or a device chosen in it has no target of its own.
  return Object.keys(view).length === 1 ? `page:${view.page}` : undefined;
}

const isConversation = (view: PaneView) => view.page === "chat" || view.page === "run";

/** A page of the boxes' place or its tabs (bots, the agent map): New chat leaves it in its tab. */
const onDevicesPage = (view: PaneView) => familyOf("devices")?.includes(view.page) || view.page === "device";

interface Binding {
  id: string;
  title: string;
  /** The first combo is the one shown; the others are alternatives (a browser keeps some for itself). */
  combos: readonly string[];
  run: () => void;
}

/** Up to two initials of a name, for the avatar in the sidebar's footer. */
function initials(name: string): string {
  const words = name.trim().split(/s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words.at(-1)] : [words[0]];
  return letters.map((word) => [...(word ?? "")][0]?.toLocaleUpperCase() ?? "").join("") || "?";
}

const ROLE_LABEL = { owner: msg("Owner"), member: msg("Member"), viewer: msg("Viewer") } as const;

/** The sidebar's footer, like Claude's: who you are, and a menu with settings and the theme. */
function ProfileButton({
  name,
  role,
  settingsCurrent,
  entries,
}: {
  name: string;
  role: keyof typeof ROLE_LABEL;
  settingsCurrent: boolean;
  entries: MenuEntry[];
}) {
  const menu = useMenu();
  return (
    <button
      type="button"
      className="profile-button"
      title={`${name} · ${t(ROLE_LABEL[role])}`}
      aria-haspopup="menu"
      aria-current={settingsCurrent ? "page" : undefined}
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        menu.at({ x: box.left, y: box.top - 4 }, entries);
      }}
    >
      <span className="avatar" aria-hidden="true">
        {initials(name)}
      </span>
      <span className="profile-text sidebar-label">
        <span className="profile-name">{name}</span>
        <span className="profile-role">{t(ROLE_LABEL[role])}</span>
      </span>
      <ChevronIcon />
    </button>
  );
}

function Shell() {
  const { workspace, events, request, reconnect } = useStore();
  const { preferences, theme, save: savePreferences } = usePreferences();
  const setTheme = useCallback(
    (next: "light" | "dark") => void savePreferences({ ...preferences, theme: next }),
    [preferences, savePreferences],
  );
  const narrow = useNarrow();
  const [layout, updateShared] = useSharedLayout();
  /** Tabs this window made and has not claimed yet (a window other than the main one claims its own). */
  const madeHere = useRef<string[]>([]);
  const update = useCallback(
    (change: (layout: Layout) => Layout) =>
      updateShared((current) => {
        const next = change(current);
        if (WINDOW_LABEL !== MAIN_WINDOW) {
          const before = new Set(current.tabs.map((tab) => tab.id));
          for (const tab of next.tabs) if (!before.has(tab.id)) madeHere.current.push(tab.id);
        }
        return next;
      }),
    [updateShared],
  );
  useLayoutEffect(() => {
    if (madeHere.current.length === 0) return;
    claimTabs(madeHere.current, WINDOW_LABEL);
    madeHere.current = [];
  });
  const owner = (workspace?.team.me.role ?? "owner") === "owner";
  const [activeTabId, setActiveTabId] = useState(() => activeTabStore.getItem(ACTIVE_TAB_KEY) ?? "");
  const [sidebarOpen, setSidebarOpen] = useState(() => localStorage.getItem(SIDEBAR_KEY) !== "closed");
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newRunFor, setNewRunFor] = useState<{ cwd?: string }>();
  /** The account dialog: `{}` adds an account, `{ relogin }` logs in again to one. */
  const [accountDialog, setAccountDialog] = useState<{ relogin?: AccountView }>();
  /** The chat whose title is being edited in the conversation list. */
  const [renamingChat, setRenamingChat] = useState<string>();
  /** The schedule dialog: `{}` creates a schedule, `{ schedule }` edits one. */
  const [scheduleDialog, setScheduleDialog] = useState<{ schedule?: Schedule }>();
  /** The task dialog: `{}` creates a task (in `status`'s column), `{ task }` edits one. */
  const [taskDialog, setTaskDialog] = useState<{ task?: Task; status?: Task["status"] }>();
  const [docDialog, setDocDialog] = useState(false);

  const selectTab = useCallback((tabId: string) => {
    activeTabStore.setItem(ACTIVE_TAB_KEY, tabId);
    setActiveTabId(tabId);
    setMenuOpen(false);
  }, []);

  // This window's tabs: a tab torn off into a window of its own shows there and not here (`tabWindows.ts`).
  const connected = workspace !== undefined;
  const windows = useTabWindows(layout, workspace?.layout, selectTab);
  const mine = windows.mine;
  /** Shown only for a moment while a window has no tab of its own (it gets one or closes). */
  const [placeholder] = useState(() => newTab());
  const activeTab: LayoutTab = mine.find((t) => t.id === activeTabId) ?? mine[0] ?? placeholder;
  const panes = leaves(activeTab.root);
  const focused = panes.find((leaf) => leaf.id === activeTab.focus) ?? (panes[0] as PaneLeaf);
  const tabIndex = mine.indexOf(activeTab);

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((open) => {
      localStorage.setItem(SIDEBAR_KEY, open ? "closed" : "open");
      return !open;
    });
  }, []);

  /** Shows a tab: here, or in the window of the app that shows it. */
  const showTab = useCallback(
    (tabId: string) => {
      const owner = windows.windowOf(tabId);
      if (owner === WINDOW_LABEL) selectTab(tabId);
      else showInWindow(owner, tabId);
    },
    [windows, selectTab],
  );

  const openTab = useCallback(
    (view: PaneView = { page: "new" }) => {
      const tab = newTab(view);
      update((current) => addTab(current, tab, activeTab.id));
      selectTab(tab.id);
    },
    [update, activeTab.id, selectTab],
  );

  /** Shows a document in a tab of its own, or the tab that already shows it. */
  const openDoc = useCallback(
    (path: string) => {
      const view: PaneView = { page: "doc", path };
      const existing = findView(layout, (v) => sameView(v, view));
      if (!existing) return openTab(view);
      update((current) => focusPane(current, existing.tabId, existing.paneId));
      showTab(existing.tabId);
    },
    [layout, openTab, update, showTab],
  );

  // Files the OS hands the desktop app open once the service's layout is here, so no tab is added to a
  // layout the service would then replace.
  const openDocRef = useRef(openDoc);
  openDocRef.current = openDoc;
  useEffect(() => {
    // The main window takes them; a window a tab was torn off into leaves them to it.
    if (!connected || WINDOW_LABEL !== MAIN_WINDOW) return;
    return onOpenFiles((paths) => {
      for (const path of paths) openDocRef.current(path);
    });
  }, [connected]);

  // Releases (ADR 0044): only the main window looks for one, so torn-off tabs do not ask again.
  useEffect(() => (WINDOW_LABEL === MAIN_WINDOW ? startUpdateChecks() : undefined), []);

  /**
   * Shows a view. A conversation already in a pane is only focused after a plain click, so it is never
   * open twice; asked for a place (a menu entry, a drop), it moves there instead.
   */
  const openView = useCallback(
    (view: PaneView, from: { tabId: string; paneId: string }, how?: OpenModifiers | Placement) => {
      setMenuOpen(false);
      const existing = isConversation(view) ? findView(layout, (v) => sameView(v, view)) : undefined;
      const explicit = typeof how === "string";
      if (existing && (!explicit || existing.paneId === from.paneId)) {
        update((current) => focusPane(current, existing.tabId, existing.paneId));
        showTab(existing.tabId);
        return;
      }
      const placement = placementOf(how);
      const moved = newTab(view);
      update((current) => {
        const base = existing ? closePane(current, existing.tabId, existing.paneId) : current;
        if (placement === "tab") return addTab(base, moved, from.tabId);
        if (placement === "here") return setView(base, from.tabId, from.paneId, view);
        return splitPane(base, from.tabId, from.paneId, placement === "right" ? "row" : "column", view)
          .layout;
      });
      selectTab(placement === "tab" ? moved.id : from.tabId);
    },
    [layout, update, selectTab, showTab],
  );

  const navFor = useCallback(
    (tab: LayoutTab, leaf: PaneLeaf): Nav => ({
      view: leaf.view,
      go: (view) => update((current) => setView(current, tab.id, leaf.id, view)),
      open: (view, modifiers) => openView(view, { tabId: tab.id, paneId: leaf.id }, modifiers),
      openGrid: (views) => {
        const grid = gridTab(views);
        update((current) => addTab(current, grid, tab.id));
        selectTab(grid.id);
      },
      newRun: (cwd) => setNewRunFor({ cwd }),
      addAccount: () => setAccountDialog({}),
      reloginAccount: (account) => setAccountDialog({ relogin: account }),
      renameChat: (chatId) => setRenamingChat(chatId),
      editSchedule: (schedule) => setScheduleDialog({ schedule }),
      editTask: (task, status) => setTaskDialog({ task, status }),
    }),
    [update, openView, selectTab],
  );

  const actions = useMemo<PaneActions>(
    () => ({
      navFor,
      focus: (tab, paneId) => update((current) => focusPane(current, tab.id, paneId)),
      split: (tab, paneId, dir) => update((current) => splitPane(current, tab.id, paneId, dir).layout),
      close: (tab, paneId) => update((current) => closePane(current, tab.id, paneId)),
      zoom: (tab, paneId) => update((current) => toggleZoom(current, tab.id, paneId)),
      resize: (tab, path: SplitPath, ratio) => update((current) => setRatio(current, tab.id, path, ratio)),
      toTab: (tab, paneId) => {
        const leaf = leaves(tab.root).find((l) => l.id === paneId);
        if (!leaf) return;
        const moved = newTab(leaf.view);
        update((current) => addTab(closePane(current, tab.id, paneId), moved, tab.id));
        selectTab(moved.id);
      },
      move: (tab, paneId, targetId, edge) =>
        update((current) => movePane(current, tab.id, paneId, targetId, edge)),
      mergeTab: (tab, fromTabId, targetId, edge) => {
        update((current) => mergeTab(current, fromTabId, tab.id, targetId, edge));
        selectTab(tab.id);
      },
      openMenu: () => setMenuOpen(true),
    }),
    [navFor, update, selectTab],
  );

  const focusedNav = navFor(activeTab, focused);
  const here = useMemo(() => ({ tabId: activeTab.id, paneId: focused.id }), [activeTab.id, focused.id]);

  /**
   * New chat: an empty new conversation already open is focused. Otherwise it takes the focused pane's
   * place, like a link in a browser, except on a Devices page (the list, a watched board, a camera, its
   * bots): a board being watched stays in its tab and the new chat opens in a tab beside it (Ctrl+Tab goes
   * back). Ctrl or Shift with the click pick a tab or a split, as everywhere else.
   */
  const startNewChat = useCallback(
    (event?: OpenModifiers) => {
      if (event && (event.ctrlKey || event.metaKey || event.shiftKey)) {
        openView({ page: "new" }, here, event);
        return;
      }
      const empty = findView(layout, (v) => v.page === "new");
      if (empty) {
        setMenuOpen(false);
        update((current) => focusPane(current, empty.tabId, empty.paneId));
        selectTab(empty.tabId);
        requestAnimationFrame(() =>
          document.querySelector<HTMLTextAreaElement>(".chat-start .chat-composer textarea")?.focus(),
        );
        return;
      }
      openView({ page: "new" }, here, onDevicesPage(focused.view) ? "tab" : "here");
    },
    [layout, here, focused.view, openView, update, selectTab],
  );

  const runs = workspace?.runs ?? [];
  const chats = workspace?.chats ?? [];
  const waitingCount = runs.filter(needsYou).length;
  const view = focused.view;
  const currentRun = view.page === "run" ? runs.find((r) => r.id === view.runId) : undefined;
  const currentChat = view.page === "chat" ? chats.find((c) => c.id === view.chatId) : undefined;

  useEffect(() => {
    document.title = waitingCount > 0 ? `(${waitingCount}) Vidar` : "Vidar";
  }, [waitingCount]);

  useNotifications((target) => openView(target, here), WINDOW_LABEL === MAIN_WINDOW);

  const visibleIds = useMemo(
    () =>
      new Set(
        panes.flatMap((leaf) =>
          leaf.view.page === "chat" ? [leaf.view.chatId] : leaf.view.page === "run" ? [leaf.view.runId] : [],
        ),
      ),
    [panes],
  );
  const focusedConversation =
    focused.view.page === "chat"
      ? focused.view.chatId
      : focused.view.page === "run"
        ? focused.view.runId
        : undefined;

  const moveFocus = useCallback(
    (direction: Direction) => {
      const target = neighbor(activeTab.root, activeTab.focus, direction);
      if (target) update((current) => focusPane(current, activeTab.id, target));
    },
    [activeTab, update],
  );
  const cycleTab = useCallback(
    (step: number) => {
      const next = mine[(tabIndex + step + mine.length) % mine.length];
      if (next) selectTab(next.id);
    },
    [mine, tabIndex, selectTab],
  );

  /** Every shortcut, once: the key handler and the palette both read this list. */
  const bindings = useMemo<Binding[]>(() => {
    const runs: Record<ShortcutId, () => void> = {
      palette: () => setPaletteOpen((o) => !o),
      "new-tab": () => openTab(),
      "close-pane": () => actions.close(activeTab, focused.id),
      "split-right": () => actions.split(activeTab, focused.id, "row"),
      "split-down": () => actions.split(activeTab, focused.id, "column"),
      zoom: () => actions.zoom(activeTab, focused.id),
      "focus-left": () => moveFocus("left"),
      "focus-right": () => moveFocus("right"),
      "focus-up": () => moveFocus("up"),
      "focus-down": () => moveFocus("down"),
      "next-tab": () => cycleTab(1),
      "prev-tab": () => cycleTab(-1),
      sidebar: toggleSidebar,
      "new-run": () => setNewRunFor({}),
    };
    const titles: Partial<Record<ShortcutId, string>> = {
      zoom: activeTab.zoomed ? msg("Restore panes") : msg("Zoom pane"),
      sidebar: sidebarOpen ? msg("Hide sidebar") : msg("Show sidebar"),
    };
    const list: Binding[] = SHORTCUTS.map(({ id, title }) => ({
      id,
      title: t(titles[id] ?? title),
      combos: combosFor(id, preferences.shortcuts),
      run: runs[id],
    }));
    for (let n = 1; n <= 9; n++) {
      const tab = mine[n - 1];
      if (tab)
        list.push({
          id: `tab-${n}`,
          title: t("Go to tab {n}", { n }),
          combos: [`alt+${n}`, `mod+${n}`],
          run: () => selectTab(tab.id),
        });
    }
    return list;
  }, [
    actions,
    activeTab,
    focused.id,
    mine,
    moveFocus,
    cycleTab,
    openTab,
    selectTab,
    sidebarOpen,
    toggleSidebar,
    preferences.shortcuts,
  ]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (shortcutCapture.active) return;
      for (const binding of bindings) {
        if (binding.combos.some((combo) => matchesCombo(event, combo))) {
          event.preventDefault();
          event.stopPropagation();
          binding.run();
          return;
        }
      }
    };
    // Capture: a shortcut works from inside a text field too, like in a terminal.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [bindings]);

  const commands = useMemo<Command[]>(() => {
    const list: Command[] = bindings
      .filter((b) => b.id !== "palette")
      .map((b) => ({ id: b.id, title: b.title, hint: keyLabel(b.combos[0] ?? ""), run: b.run }));
    // The places come first: before anything is typed the palette lists only them and the open tabs.
    for (const item of NAV_ITEMS.filter((nav) => owner || !nav.ownerOnly)) {
      // Settings opens the section used last; its pages (GitHub and Mail too) are each listed below.
      const settings = item.id === "settings";
      if (!settings && isSettingsPage(item.view(owner).page)) continue;
      const label = t(settings ? item.label : (PLACES[item.view(owner).page]?.label ?? item.label));
      list.push({
        id: `go-${item.id}`,
        title: t("Open {label}", { label }),
        name: label,
        target: settings ? "settings" : `page:${item.view(owner).page}`,
        place: true,
        run: () => openView(item.view(owner), here),
      });
    }
    for (const { page, label } of settingsPages(owner))
      list.push({
        id: `go-${page}`,
        title: t("Open {label}", { label: t(label) }),
        name: t(label),
        hint: t("Settings"),
        target: `page:${page}`,
        place: true,
        run: () => openView({ page }, here),
      });
    if (owner)
      list.push(
        { id: "add-account", title: t("Add account"), run: () => setAccountDialog({}) },
        { id: "new-schedule", title: t("New schedule…"), run: () => setScheduleDialog({}) },
        { id: "team-invite", title: t("Team: invite someone"), run: () => openView({ page: "team" }, here) },
        // Documents are read from the service's disk, which only the owner may do.
        { id: "open-doc", title: t("Open a Markdown file…"), run: () => setDocDialog(true) },
        {
          id: "device-add",
          title: t("Add an ESP device…"),
          run: () => {
            requestAddDevice();
            openView({ page: "devices" }, here);
          },
        },
      );
    // Designs open beside the focused pane, like a document beside the chat it belongs to.
    for (const design of workspace?.designs ?? [])
      list.push({
        id: `design-${design.id}`,
        title: t("Design: {name}", { name: design.name }),
        name: design.name,
        target: `design:${design.id}`,
        hint: design.description || t("revision {revision}", { revision: design.revision }),
        run: () => openView({ page: "design", designId: design.id }, here, "right"),
      });
    if (workspace?.team.me.role !== "viewer")
      list.push({
        id: "design-new",
        title: t("New design"),
        run: () =>
          void request({ type: "design_create", name: t("Untitled design") }).then((ack) => {
            if (ack.ok && ack.createdId) openView({ page: "design", designId: ack.createdId }, here, "right");
          }),
      });
    // The Git client reads and changes the project's repository on the service computer: owner only.
    for (const project of owner ? (workspace?.projects ?? []) : [])
      list.push({
        id: `git-${project.id}`,
        title: t("Git: {name}", { name: project.name }),
        name: project.name,
        target: gitTarget(project.path),
        hint: project.path,
        run: () => openView({ page: "git", projectId: project.id }, here),
      });
    // A repository found on the computer becomes a project as it opens: the Git client works on projects.
    for (const path of owner ? (workspace?.suggestions ?? []) : []) {
      const name =
        path
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .at(-1) ?? path;
      list.push({
        id: `git-found-${path}`,
        title: t("Git: {name}", { name }),
        name,
        // A found repository that is a project already is listed once, as the project.
        target: gitTarget(path),
        hint: path,
        run: () =>
          void request({ type: "project_add", path }).then((ack) => {
            if (ack.ok && ack.createdId) openView({ page: "git", projectId: ack.createdId }, here);
          }),
      });
    }
    for (const device of owner ? (workspace?.devices.list ?? []) : [])
      list.push(
        {
          id: `device-open-${device.id}`,
          title: t("Device: {label}", { label: device.label }),
          name: device.label,
          hint: t("status, commands, Wi-Fi, firmware"),
          run: () => {
            requestOpenDevice(device.id);
            openView({ page: "devices" }, here);
          },
        },
        {
          id: `device-status-${device.id}`,
          title: t("Read device status: {label}", { label: device.label }),
          run: () => {
            requestOpenDevice(device.id);
            openView({ page: "devices" }, here);
            void request({ type: "device_refresh", deviceId: device.id }).then((ack) => {
              if (!ack.ok) showDeviceError(device.id, ack.error ?? t("The device did not answer."));
            });
          },
        },
      );
    for (const device of owner ? (workspace?.devices.list ?? []) : [])
      list.push({
        id: `device-chat-${device.id}`,
        title: t("Open device chat: {label}", { label: device.label }),
        run: () =>
          void request({ type: "device_chat", deviceId: device.id }).then((ack) => {
            if (ack.ok && ack.createdId) {
              openView({ page: "chat", chatId: ack.createdId }, here);
              return;
            }
            // The palette has closed; the device's row on the Devices page says why.
            showDeviceError(device.id, ack.error ?? t("The device chat could not open."));
            openView({ page: "devices" }, here);
          }),
      });
    if (owner && workspace && workspace.jira.state !== "off")
      list.push({
        id: "jira-sync",
        title: t("Sync Jira now"),
        run: () =>
          void request({ type: "jira_sync" }).then((ack) => {
            // The palette has closed; the Jira page shows why the sync failed.
            if (!ack.ok) openView({ page: "jira" }, here);
          }),
      });
    if (panes.some((leaf) => leaf.view.page === "doc"))
      list.push({ id: "reload-docs", title: t("Reload documents"), run: reloadDocs });
    if (workspace?.team.me.role !== "viewer")
      list.push({ id: "new-task", title: t("New task…"), run: () => setTaskDialog({}) });
    const unreadIds = (workspace?.inbox ?? []).filter((i) => !i.readAt && !i.archivedAt).map((i) => i.id);
    if (unreadIds.length > 0)
      list.push({
        id: "inbox-read-all",
        title: t("Mark the inbox read ({count})", { count: unreadIds.length }),
        run: () => void request({ type: "inbox_read", itemIds: unreadIds, read: true }),
      });
    // A task is started from the task itself (its page or its card), so the palette only opens it.
    for (const { task, jira } of workspace?.tasks ?? []) {
      list.push({
        id: `task-open-${task.id}`,
        title: t("Open task: {title} ({status})", {
          title: task.title,
          status: t(TASK_STATUS_LABEL[task.status]),
        }),
        name: task.title,
        target: `task:${task.id}`,
        run: () => openView({ page: "task", taskId: task.id }, here),
      });
      if (jira)
        list.push({
          id: `task-jira-${task.id}`,
          title: t("Open in Jira: {key} {title}", { key: jira.key, title: task.title }),
          run: () => void request({ type: "open_external", url: jira.url }),
        });
    }
    for (const { schedule } of workspace?.schedules ?? []) {
      list.push(
        {
          id: `schedule-run-${schedule.id}`,
          title: t("Run schedule now: {name}", { name: schedule.name }),
          run: () => void request({ type: "schedule_run_now", scheduleId: schedule.id }),
        },
        {
          id: `schedule-toggle-${schedule.id}`,
          title: schedule.enabled
            ? t("Turn off schedule: {name}", { name: schedule.name })
            : t("Turn on schedule: {name}", { name: schedule.name }),
          run: () =>
            void request({ type: "schedule_set", schedule: { ...schedule, enabled: !schedule.enabled } }),
        },
        {
          id: `schedule-edit-${schedule.id}`,
          title: t("Edit schedule: {name}", { name: schedule.name }),
          run: () => setScheduleDialog({ schedule }),
        },
      );
    }
    const telegram = workspace?.telegram;
    if (telegram?.state === "connected")
      list.push({
        id: "telegram-pair",
        title: telegram.owner ? t("Telegram: pair another chat") : t("Telegram: pair a chat"),
        run: () => {
          void request({ type: "gateway_pair", gateway: "telegram" });
          openView({ page: "gateways" }, here);
        },
      });
    if (telegram?.owner)
      list.push({
        id: "telegram-test",
        title: t("Telegram: send a test message"),
        run: () => void request({ type: "gateway_test", gateway: "telegram" }),
      });
    const whatsapp = workspace?.whatsapp;
    if (whatsapp?.state === "not_configured")
      list.push({
        id: "whatsapp-setup",
        title: t("WhatsApp: connect"),
        run: () => openView({ page: "gateways" }, here),
      });
    if (whatsapp?.state === "connected")
      list.push({
        id: "whatsapp-pair",
        title:
          whatsapp.owner || whatsapp.selfChat ? t("WhatsApp: pair another chat") : t("WhatsApp: pair a chat"),
        run: () => {
          void request({ type: "gateway_pair", gateway: "whatsapp" });
          openView({ page: "gateways" }, here);
        },
      });
    if (whatsapp?.state === "connected" && (whatsapp.owner || whatsapp.selfChat))
      list.push({
        id: "whatsapp-test",
        title: t("WhatsApp: send a test message"),
        run: () => void request({ type: "gateway_test", gateway: "whatsapp" }),
      });
    const paired = gatewayPaired(workspace);
    if (paired)
      list.push({
        id: "forward-default",
        title: workspace?.forwardByDefault
          ? t("Gateways: stop sending new conversations to Telegram/WhatsApp")
          : t("Gateways: send new conversations to Telegram/WhatsApp"),
        run: () => void request({ type: "gateway_forward_default", forward: !workspace?.forwardByDefault }),
      });
    if (workspace?.voice.speechToText.state === "not_downloaded")
      list.push({
        id: "voice-download",
        title: t("Voice: download speech to text"),
        run: () => {
          void request({ type: "voice_prepare" });
          openView({ page: "gateways" }, here);
        },
      });
    const remote = workspace?.remote;
    if (remote?.listening !== undefined)
      list.push({
        id: "remote-pair",
        title: t("Remote access: pair a device"),
        run: () => {
          void request({ type: "remote_pair" });
          openView({ page: "remote" }, here);
        },
      });
    const tunnel = remote?.tunnels.cloudflared;
    if (remote?.listening !== undefined && tunnel?.installed) {
      const running = tunnel.state === "on" || tunnel.state === "starting";
      list.push({
        id: "remote-tunnel",
        title: running
          ? t("Remote access: stop the Cloudflare tunnel")
          : t("Remote access: start a Cloudflare quick tunnel"),
        run: () => void request({ type: "remote_tunnel", on: !running }),
      });
    }
    if (currentRun) {
      const pending = currentRun.pendingApprovals[0];
      if (pending) {
        const answer = (allow: boolean) =>
          void request({ type: "run_answer", runId: currentRun.id, approvalId: pending.approvalId, allow });
        list.push(
          {
            id: "allow",
            title: t("Allow: {summary}", { summary: pending.summary.split("\n", 1)[0] ?? "" }),
            run: () => answer(true),
          },
          {
            id: "deny",
            title: t("Deny: {summary}", { summary: pending.summary.split("\n", 1)[0] ?? "" }),
            run: () => answer(false),
          },
        );
      }
      const question = currentRun.pendingQuestions[0];
      if (question)
        for (const [index, option] of question.options.entries())
          list.push({
            id: `reply-${index}`,
            title: t("Answer “{question}”: {option}", { question: question.question, option }),
            run: () =>
              void request({
                type: "run_reply_question",
                runId: currentRun.id,
                questionId: question.questionId,
                answer: option,
              }),
          });
      // The newest turn's changes that are still in place; undoing older ones is a click in the run view.
      const runEvents = events.get(currentRun.id) ?? [];
      const undone = new Set(
        runEvents.flatMap(({ event }) => (event.kind === "checkpoint_undone" ? [event.checkpointId] : [])),
      );
      const checkpoint = runEvents.findLast(
        ({ event }) => event.kind === "checkpoint" && !undone.has(event.checkpointId),
      )?.event;
      if (
        checkpoint?.kind === "checkpoint" &&
        !isBusy(currentRun.status) &&
        currentRun.undoable.includes(checkpoint.checkpointId)
      )
        list.push({
          id: "undo-turn",
          title: plural(
            checkpoint.files.length,
            "Undo the changes of turn {turn} ({count} file)",
            "Undo the changes of turn {turn} ({count} files)",
            { turn: checkpoint.turn },
          ),
          run: () =>
            void request({ type: "run_undo", runId: currentRun.id, checkpointId: checkpoint.checkpointId }),
        });
      if (paired)
        list.push({
          id: "forward",
          title: currentRun.forward
            ? t("Stop sending this run to Telegram/WhatsApp")
            : t("Send this run to Telegram/WhatsApp"),
          run: () => void request(toggleForward({ kind: "run", item: currentRun })),
        });
      if (isBusy(currentRun.status))
        list.push({
          id: "stop",
          title: t("Stop this turn"),
          run: () => void request({ type: "run_stop", runId: currentRun.id }),
        });
    }
    if (currentChat) {
      const pending = currentChat.pendingApprovals[0];
      if (pending) {
        const answer = (allow: boolean) =>
          void request({
            type: "chat_answer",
            chatId: currentChat.id,
            approvalId: pending.approvalId,
            allow,
          });
        list.push(
          {
            id: "allow",
            title: t("Allow: {summary}", { summary: pending.summary.split("\n", 1)[0] ?? "" }),
            run: () => answer(true),
          },
          {
            id: "deny",
            title: t("Deny: {summary}", { summary: pending.summary.split("\n", 1)[0] ?? "" }),
            run: () => answer(false),
          },
        );
      }
      if (currentChat.status !== "idle")
        list.push({
          id: "chat-stop",
          title: t("Stop this turn"),
          run: () => void request({ type: "chat_stop", chatId: currentChat.id }),
        });
      if (paired)
        list.push({
          id: "forward",
          title: currentChat.forward
            ? t("Stop sending this chat to Telegram/WhatsApp")
            : t("Send this chat to Telegram/WhatsApp"),
          run: () => void request(toggleForward({ kind: "chat", item: currentChat })),
        });
      list.push(
        { id: "chat-rename", title: t("Rename this chat"), run: () => setRenamingChat(currentChat.id) },
        {
          id: "chat-delete",
          title: t("Delete chat: {title}", { title: currentChat.title }),
          run: () =>
            void request({ type: "chat_delete", chatId: currentChat.id }).then((ack) => {
              if (ack.ok) focusedNav.go({ page: "new" });
            }),
        },
      );
    }
    for (const chat of chats.slice(0, 20))
      list.push({
        id: `chat-${chat.id}`,
        title: t("Open chat: {title}", { title: chat.title }),
        name: chat.title,
        target: `chat:${chat.id}`,
        run: () => openView({ page: "chat", chatId: chat.id }, here),
      });
    for (const run of runs.slice(0, 20))
      list.push({
        id: `open-${run.id}`,
        title: t("Open run: {title}", { title: run.title }),
        name: run.title,
        target: `run:${run.id}`,
        run: () => openView({ page: "run", runId: run.id }, here),
      });
    for (const project of workspace?.projects ?? [])
      list.push({
        id: `new-${project.id}`,
        title: t("New run in {folder}", { folder: project.name }),
        run: () => setNewRunFor({ cwd: project.path }),
      });
    for (const folder of workspace?.recentFolders ?? [])
      list.push({
        id: `new-in-${folder}`,
        title: t("New run in {folder}", { folder: folderLabel(folder, workspace?.homeDir) }),
        run: () => setNewRunFor({ cwd: folder }),
      });
    for (const account of workspace?.accounts ?? [])
      if (account.kind === "oauth")
        list.push({
          id: `relogin-${account.id}`,
          title: t("Log in again: {label} ({provider})", {
            label: account.label,
            provider: account.provider,
          }),
          run: () => setAccountDialog({ relogin: account }),
        });
    list.push(
      {
        id: "theme",
        title: theme === "dark" ? t("Switch to light theme") : t("Switch to dark theme"),
        run: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
      { id: "reconnect", title: t("Reconnect to the service"), run: reconnect },
    );
    return list;
  }, [
    bindings,
    openView,
    here,
    currentRun,
    currentChat,
    chats,
    runs,
    workspace,
    events,
    theme,
    setTheme,
    reconnect,
    request,
    focusedNav,
    owner,
    panes,
  ]);

  /**
   * The palette's Recent: this window's other tabs, each named after its focused pane, then the
   * conversations that changed last (one already in a tab is listed as the tab).
   */
  const recent = useMemo<Command[]>(() => {
    const tabs = mine.flatMap((tab): Command[] => {
      if (tab.id === activeTab.id) return [];
      const panesOf = leaves(tab.root);
      const leaf = panesOf.find((pane) => pane.id === tab.focus) ?? panesOf[0];
      if (!leaf) return [];
      const title = describeView(leaf.view, workspace).title;
      const target = viewTarget(leaf.view);
      return [
        {
          id: `tab-open-${tab.id}`,
          title,
          name: title,
          hint: t("Open tab"),
          ...(target ? { target } : {}),
          run: () => selectTab(tab.id),
        },
      ];
    });
    const latest = [
      ...chats.map((chat) => ({ view: { page: "chat", chatId: chat.id } as const, item: chat })),
      ...runs.map((run) => ({ view: { page: "run", runId: run.id } as const, item: run })),
    ]
      .sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt))
      .slice(0, RECENT_CONVERSATIONS)
      .map(
        ({ view, item }): Command => ({
          id: `recent-${item.id}`,
          title: item.title,
          name: item.title,
          hint: timeAgo(item.updatedAt),
          target: viewTarget(view) ?? item.id,
          run: () => openView(view, here),
        }),
      );
    return unique([...tabs, ...latest]);
  }, [mine, activeTab.id, workspace, selectTab, chats, runs, openView, here]);

  /** Tears a tab off into a window of its own, near the screen point it was dropped at. */
  const tearOff = useCallback((tabId: string, at?: { x: number; y: number }) => {
    const label = newWindowLabel();
    claimTabs([tabId], label);
    void openWindow(label, at);
  }, []);
  /** Moves a tab to another window of the app, which then shows it. */
  const toWindow = useCallback((tabId: string, label: string) => {
    claimTabs([tabId], label);
    showInWindow(label, tabId);
  }, []);
  /**
   * A tab dragged off this tab bar and dropped where nothing took it: dropped over another window of the
   * app it moves there (how a torn-off tab goes back), outside every window it gets one of its own.
   */
  const dragOut = useCallback(
    (tabId: string, at: { x: number; y: number }, outside: boolean) => {
      void dropTarget(outside).then((where) => {
        if (where.window) toWindow(tabId, where.window);
        else if (where.outside && !narrow && mine.length > 1) tearOff(tabId, at);
      });
    },
    [toWindow, tearOff, narrow, mine.length],
  );
  /** A tab dropped on this tab bar: moved among the tabs, and into this window when it came from another. */
  const dropTab = useCallback(
    (tabId: string, target?: { tabId: string; side: "before" | "after" }) => {
      if (!layout.tabs.some((tab) => tab.id === tabId)) return;
      const incoming = windows.windowOf(tabId) !== WINDOW_LABEL;
      if (incoming) claimTabs([tabId], WINDOW_LABEL);
      update((current) =>
        target
          ? moveTabTo(current, tabId, target.tabId, target.side)
          : moveTab(current, tabId, current.tabs.length),
      );
      if (incoming) selectTab(tabId);
    },
    [layout.tabs, windows, update, selectTab],
  );
  /** The other windows, each named after the tab it shows first, for the tab menu's "Move to window". */
  const otherWindows = windows.others.map(({ label, tabs }) => {
    const first = tabs[0];
    const leaf = first && (leaves(first.root).find((l) => l.id === first.focus) ?? leaves(first.root)[0]);
    return {
      label,
      main: label === MAIN_WINDOW,
      title: leaf ? describeView(leaf.view, workspace).title : t("Tab"),
    };
  });

  // A window always has a tab: the main window opens a fresh one when its last tab left, and a window a
  // tab was torn off into closes (at once once it had tabs; while it starts, only if none ever came).
  const hadTabs = useRef(false);
  useEffect(() => {
    if (!connected) return;
    if (mine.length > 0) {
      hadTabs.current = true;
      return;
    }
    if (WINDOW_LABEL === MAIN_WINDOW) {
      update((current) => addTab(current, newTab()));
      return;
    }
    const close = () => (IN_TAURI ? void getCurrentWindow().close() : window.close());
    if (hadTabs.current) return close();
    const timer = window.setTimeout(close, STARTING_MS);
    return () => window.clearTimeout(timer);
  }, [connected, mine.length, update]);

  // Closing a window closes its tabs, as in a browser. Closing the main window quits: the other windows go
  // with it and their tabs are the main window's when Vidar starts again.
  const closing = useRef({ layout, mine, request });
  closing.current = { layout, mine, request };
  useEffect(() => {
    if (!IN_TAURI) return;
    const stop = getCurrentWindow().onCloseRequested(async () => {
      if (WINDOW_LABEL === MAIN_WINDOW) {
        const { getAllWebviewWindows } = await import("@tauri-apps/api/webviewWindow");
        for (const other of await getAllWebviewWindows())
          if (other.label !== MAIN_WINDOW) await other.destroy().catch(() => {});
        return;
      }
      const { layout: current, mine: own, request: send } = closing.current;
      const ids = new Set(own.map((tab) => tab.id));
      if (ids.size > 0) {
        const rest = current.tabs.filter((tab) => !ids.has(tab.id));
        const next: Layout = { tabs: rest.length > 0 ? rest : [newTab()] };
        // The window goes either way; a service out of reach only means the tabs come back in the main window.
        await Promise.race([
          send({ type: "layout_set", layout: next }).catch(() => undefined),
          new Promise((resolve) => window.setTimeout(resolve, 1500)),
        ]);
      }
      releaseWindow(WINDOW_LABEL);
    });
    return () => void stop.then((unlisten) => unlisten());
  }, []);

  /**
   * What a click in the sidebar opens takes the focused pane's place, like a link in a browser: tabs pile up
   * only when asked for. A page or conversation already open anywhere is shown where it is (in another window
   * too). Ctrl/⌘ with the click opens a new tab and Shift a pane to the right, as everywhere else; a narrow
   * window (the phone) keeps one tab and shows it there.
   */
  const openFromSidebar = useCallback(
    (
      view: PaneView,
      how?: OpenModifiers | Placement,
      matches: (open: PaneView) => boolean = (open) => sameView(open, view),
    ) => {
      const modified =
        typeof how === "string" || (how !== undefined && (how.ctrlKey || how.metaKey || how.shiftKey));
      if (modified || narrow) {
        openView(view, here, how);
        return;
      }
      setMenuOpen(false);
      const existing = findView(layout, matches);
      if (existing) {
        update((current) => focusPane(current, existing.tabId, existing.paneId));
        showTab(existing.tabId);
        return;
      }
      // A tab another window holds is not this window's to change: the view gets a tab of its own here.
      if (!mine.includes(activeTab)) {
        openTab(view);
        return;
      }
      update((current) => setView(current, activeTab.id, focused.id, view));
    },
    [narrow, openView, here, layout, update, showTab, focused, mine, activeTab, openTab],
  );
  /** The sidebar's own navigation: the conversation list opens through it. */
  const sidebarNav = useMemo<Nav>(
    () => ({ ...focusedNav, open: (view, how) => openFromSidebar(view, how) }),
    [focusedNav, openFromSidebar],
  );

  const menu = useMenu();
  const navItems = NAV_ITEMS.filter((nav) => owner || !nav.ownerOnly);
  const moreItems = navItems.filter((nav) => nav.group === "more");
  const moreCurrent = moreItems.some((item) => item.current(focused.view));
  // Inbox's unread count stays in sight on More while Inbox sits in its menu.
  const moreCount = moreItems.reduce((sum, item) => sum + (item.badge?.(workspace) ?? 0), 0);
  const badge = (count: number, label: string | undefined) =>
    count > 0 && (
      <span className="nav-badge nav-badge-quiet">
        {count}
        {label && <span className="visually-hidden"> {t(label)}</span>}
      </span>
    );
  const navButton = (item: (typeof NAV_ITEMS)[number]) => {
    const place = PLACES[item.view(owner).page];
    const label = t(item.label);
    return (
      <button
        key={item.id}
        type="button"
        className="nav-item"
        title={place?.hint ? `${label}: ${t(place.hint)}` : label}
        aria-current={item.current(focused.view) ? "page" : undefined}
        onClick={(event) => openFromSidebar(item.view(owner), event, item.current)}
      >
        {item.icon}
        <span className="sidebar-label">{label}</span>
        {badge(item.badge?.(workspace) ?? 0, item.badgeLabel)}
      </button>
    );
  };
  /** More's menu: every other place, opened beside the rail or below the item in the open sidebar. */
  const openMore = (event: React.MouseEvent<HTMLElement>, beside: boolean) => {
    const box = event.currentTarget.getBoundingClientRect();
    menu.at(
      beside ? { x: box.right + 6, y: box.top } : { x: box.left, y: box.bottom + 4 },
      moreItems.map((item) => ({
        label: t(item.label),
        icon: item.icon,
        badge: item.badge?.(workspace),
        run: () => openFromSidebar(item.view(owner), undefined, item.current),
      })),
    );
  };
  const moreButton = (beside: boolean) => (
    <button
      type="button"
      className="nav-item nav-more"
      title={t("More places")}
      aria-haspopup="menu"
      aria-current={moreCurrent ? "page" : undefined}
      onClick={(event) => openMore(event, beside)}
    >
      <MoreIcon />
      <span className="sidebar-label">{t("More")}</span>
      {badge(moreCount, moreItems.find((item) => (item.badge?.(workspace) ?? 0) > 0)?.badgeLabel)}
    </button>
  );
  // Each box by name, with its face (lit while online); the rail keeps to the Boxes icon.
  const boxRows = owner
    ? (workspace?.devices.list ?? []).slice(0, SIDEBAR_BOXES).map((device) => {
        const view: PaneView = { page: "device", deviceId: device.id };
        return (
          <button
            key={device.id}
            type="button"
            className="nav-item nav-box"
            title={`${device.label} · ${device.online ? t("Online") : t("Offline")}`}
            aria-current={sameView(focused.view, view) ? "page" : undefined}
            onClick={(event) => openFromSidebar(view, event)}
          >
            <DeviceAvatar device={device} size="small" />
            <span className="sidebar-label">{device.label}</span>
          </button>
        );
      })
    : [];
  /** Boxes and Work, each under its heading (the rail shows their icons alone), then More. */
  const places = (beside: boolean) => (
    <>
      {NAV_GROUPS.map((group) => {
        const items = navItems.filter((item) => item.group === group.id);
        if (items.length === 0) return null;
        return (
          <section key={group.id} className="sidebar-group" aria-label={t(group.label)}>
            <h2 className="sidebar-group-head sidebar-label">{t(group.label)}</h2>
            {items.map(navButton)}
            {group.id === "boxes" && !beside && boxRows}
          </section>
        );
      })}
      {moreButton(beside)}
    </>
  );
  const profile = (
    <ProfileButton
      name={workspace?.team.me.name ?? t("You")}
      role={workspace?.team.me.role ?? "owner"}
      settingsCurrent={isSettingsPage(focused.view.page)}
      entries={[
        {
          label: t("Settings"),
          icon: <SettingsIcon />,
          run: () => openFromSidebar(settingsView(owner), undefined, (open) => isSettingsPage(open.page)),
        },
        {
          label: theme === "dark" ? t("Light theme") : t("Dark theme"),
          icon: <SunMoonIcon />,
          run: () => setTheme(theme === "dark" ? "light" : "dark"),
        },
        null,
        {
          label: t("Keyboard shortcuts and commands"),
          icon: <SearchIcon />,
          combo: combosFor("palette", preferences.shortcuts)[0],
          run: () => setPaletteOpen(true),
        },
      ]}
    />
  );

  return (
    <NavContext.Provider value={focusedNav}>
      <div className="shell" data-sidebar={sidebarOpen ? "open" : "closed"}>
        <header className="topbar">
          <div className="product">
            <LiveWordmark height={16} />
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label={t("Menu")}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <MenuIcon />
          </button>
        </header>

        <NavContext.Provider value={sidebarNav}>
          <nav className="sidebar" data-open={menuOpen} aria-label={t("Main")}>
            {/* The rail, while the sidebar is collapsed: every place as an icon. Its empty space drags the window. */}
            <div className="sidebar-rail" data-tauri-drag-region>
              <IconButton
                label={sidebarOpen ? t("Collapse sidebar") : t("Expand sidebar")}
                combo={combosFor("sidebar", preferences.shortcuts)[0]}
                onClick={toggleSidebar}
                className="rail-toggle"
                tipSide="right"
              >
                <SidebarIcon />
              </IconButton>
              <IconButton
                label={t("New chat")}
                onClick={(event) => startNewChat(event)}
                className="rail-new"
                tipSide="right"
              >
                <PlusIcon />
              </IconButton>
              <IconButton
                label={t("Search and commands")}
                combo={combosFor("palette", preferences.shortcuts)[0]}
                onClick={() => setPaletteOpen(true)}
                className="rail-search"
                tipSide="right"
              >
                <SearchIcon />
              </IconButton>
              <div className="sidebar-pages">{places(true)}</div>
              {profile}
            </div>
            {/* The open sidebar: search, New chat, the places with their names, the conversations, you. */}
            <div className="sidebar-panel">
              <div className="sidebar-panel-head" data-tauri-drag-region>
                <LiveWordmark height={15} />
                <IconButton
                  label={t("Search and commands")}
                  combo={combosFor("palette", preferences.shortcuts)[0]}
                  onClick={() => setPaletteOpen(true)}
                  className="panel-search"
                >
                  <SearchIcon />
                </IconButton>
                {/* On a phone the menu covers the screen, and this closes it. */}
                {narrow ? (
                  <IconButton
                    label={t("Close menu")}
                    onClick={() => setMenuOpen(false)}
                    className="panel-collapse"
                  >
                    <CloseIcon />
                  </IconButton>
                ) : (
                  <IconButton
                    label={t("Collapse sidebar")}
                    combo={combosFor("sidebar", preferences.shortcuts)[0]}
                    onClick={toggleSidebar}
                    className="panel-collapse"
                  >
                    <SidebarIcon />
                  </IconButton>
                )}
              </div>
              <button
                type="button"
                className="new-button"
                title={t("New chat")}
                onClick={(event) => startNewChat(event)}
              >
                <span className="new-plus">
                  <PlusIcon />
                </span>
                <span className="sidebar-label">{t("New chat")}</span>
              </button>
              <div className="sidebar-places">{places(false)}</div>
              <h2 className="sidebar-group-head sidebar-chats-head">{t("Chats")}</h2>
              <ConversationList
                visibleIds={visibleIds}
                focusedId={focusedConversation}
                renamingId={renamingChat}
                onRenameDone={() => setRenamingChat(undefined)}
              />
              {profile}
            </div>
          </nav>
        </NavContext.Provider>

        <main className="workspace">
          <TabBar
            tabs={mine}
            activeId={activeTab.id}
            onSelect={selectTab}
            onClose={(tabId) => update((current) => closeTab(current, tabId))}
            onCloseOthers={(tabId) => {
              const shown = mine.map((tab) => tab.id);
              update((current) => closeOtherTabs(current, tabId, shown));
              selectTab(tabId);
            }}
            onNew={openTab}
            onMove={dropTab}
            onSplit={(dir) => actions.split(activeTab, focused.id, dir)}
            onPaneOut={(paneId) => actions.toTab(activeTab, paneId)}
            onPin={(tabId, pinned) => update((current) => pinTab(current, tabId, pinned))}
            onNewWindow={narrow ? undefined : tearOff}
            windows={otherWindows}
            onToWindow={toWindow}
            onDragOut={dragOut}
          />
          <EscalationAlert />
          <TabBody tab={activeTab} actions={actions} narrow={narrow} />
          <StatusBar
            onOpenRuns={() => openView({ page: "runs" }, here)}
            onOpenSpend={() => openView({ page: "spend" }, here)}
            onOpenAccounts={() => openView({ page: "accounts" }, here)}
            onOpenOverview={() => openView({ page: "overview" }, here)}
          />
        </main>

        {paletteOpen && (
          <CommandPalette commands={commands} recent={recent} onClose={() => setPaletteOpen(false)} />
        )}
        {newRunFor && <NewRunDialog cwd={newRunFor.cwd} onClose={() => setNewRunFor(undefined)} />}
        {scheduleDialog && (
          <ScheduleDialog schedule={scheduleDialog.schedule} onClose={() => setScheduleDialog(undefined)} />
        )}
        {taskDialog && (
          <TaskDialog
            task={taskDialog.task}
            status={taskDialog.status}
            onClose={() => setTaskDialog(undefined)}
          />
        )}
        {docDialog && <OpenDocDialog onOpen={openDoc} onClose={() => setDocDialog(false)} />}
        {accountDialog && (
          <AccountDialog
            relogin={
              accountDialog.relogin && {
                accountId: accountDialog.relogin.id,
                provider: accountDialog.relogin.provider,
                label: accountDialog.relogin.label,
              }
            }
            onClose={() => setAccountDialog(undefined)}
          />
        )}
        <FileDrop onOpenDoc={openDoc} />
        {WINDOW_LABEL === MAIN_WINDOW && <UpdatePrompt />}
        <PeekLayer />
      </div>
    </NavContext.Provider>
  );
}
