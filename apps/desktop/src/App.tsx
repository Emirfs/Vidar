import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AccountView,
  Layout,
  LayoutTab,
  PaneLeaf,
  PaneView,
  Preferences,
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
import { columnOf } from "./boxBoard.ts";
import { type Command, CommandPalette } from "./CommandPalette.tsx";
import { ConversationList } from "./Conversations.tsx";
import { crewWaiting } from "./crewMap.ts";
import { requestAddDevice, requestOpenDevice, showDeviceError } from "./DevicesPage.tsx";
import { DocPane, OpenDocDialog, reloadDocs } from "./DocView.tsx";
import { onOpenFiles } from "./desktop.ts";
import { docName } from "./docPath.ts";
import { EscalationAlert } from "./EscalationAlert.tsx";
import { botHue, chatFace, Face, moodOf } from "./Face.tsx";
import { FileDrop } from "./FileDrop.tsx";
import { useGithubPrs, usePrsPolling } from "./githubPrs.ts";
import { healthErrors } from "./HealthStrip.tsx";
import { useWaitingCount } from "./Home.tsx";
import { language, msg, plural, setLanguage, t } from "./i18n.tsx";
import {
  ArtifactIcon,
  BoardIcon,
  BranchIcon,
  CardsIcon,
  ChipIcon,
  CloseIcon,
  CrewIcon,
  CubeIcon,
  DocIcon,
  FieldIcon,
  HomeIcon,
  JiraIcon,
  MailIcon,
  Mark,
  NoteIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SidebarIcon,
  SpendIcon,
  Wordmark,
  ZoomIcon,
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
import { MenuProvider } from "./menu.tsx";
import { NewRunDialog } from "./NewRunDialog.tsx";
import { NotesNav } from "./NotesNav.tsx";
import { type Nav, NavContext, type OpenModifiers, type Placement, placementOf } from "./nav.tsx";
import { isNotesView } from "./notesStore.ts";
import { useNotifications } from "./notify.ts";
import { PeekLayer } from "./Peek.tsx";
import { unique } from "./paletteMatch.ts";
import { paneBacks } from "./paneHistory.ts";
import { publishPanelViews, showPanelView, togglePanel } from "./panelViews.ts";
import { familyOf, PLACES } from "./places.ts";
import { usePreferences } from "./preferences.ts";
import { waitingPulls } from "./prSteps.ts";
import { lookSocket } from "./pwa.ts";
import { RightPanel, usePanel } from "./RightPanel.tsx";
import { onRail } from "./railPlaces.ts";
import { ScheduleDialog } from "./ScheduleDialog.tsx";
import { isSettingsPage, settingsPages, settingsView } from "./Settings.tsx";
import { SideHome } from "./SideHome.tsx";
import { markSeen } from "./seen.ts";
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
import { folderLabel, gatewayPaired, TASK_STATUS_LABEL, timeAgo, toggleForward, useNarrow } from "./ui.tsx";
import { startUpdateChecks } from "./updater.ts";
import { describeView, type PaneActions, StatusBar, TabBar, TabBody } from "./Workspace.tsx";

/**
 * Which tab this window shows. The main window remembers it across restarts; a window a tab was torn off
 * into keeps it for as long as it is open.
 */
const activeTabStore: Pick<Storage, "getItem" | "setItem"> =
  WINDOW_LABEL === MAIN_WINDOW ? localStorage : sessionStorage;
const ACTIVE_TAB_KEY = "vidar.activeTab";
/** The right panel's view of a Markdown file opened beside the panes. */
const SIDE_DOC = "file/doc";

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
  // Every state frame parses a new layout object: the effect follows its content, not its identity, so a
  // burst of frames (memory cards written one after another) does not set the layout once per frame.
  const serverLayout = workspace?.layout;
  const serverKey = serverLayout === undefined ? undefined : JSON.stringify(serverLayout);
  const connected = workspace !== undefined;
  const shown = useRef(layout);
  shown.current = layout;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `serverKey` is `serverLayout`'s content.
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
    if (JSON.stringify(shown.current) !== serverKey) setLayout(serverLayout);
  }, [connected, serverKey]);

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
 * Until the service first answers: the wordmark, still, and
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
 * Where a place sits on the sidebar's rail (ADR 0045, amended): `main` the places at its top (Home, Boxes,
 * Jira, GitHub, Usage), `boxes` an icon under Boxes (Field, once the field has records), `tools` the icons
 * under the divider (Notes; Mail, Memory, Designs once turned on in Settings › Appearance › Places in the
 * rail, `railPlaces.ts`), `tabs` a page reached as a tab of its place (and from
 * Ctrl+K), `settings` the gear at the foot.
 */
type NavSpot = "main" | "boxes" | "tools" | "tabs" | "settings";

/** What the rail's badges count: what waits for the owner in conversations, and on the GitHub board. */
interface RailCounts {
  waiting: number;
  pulls: number;
}

/**
 * Every place, in the order it is listed. Each opens the first page of its family and shows the others as
 * tabs. `view` is what a click opens; `current` tells whether the focused pane shows it.
 */
const NAV_ITEMS: {
  id: string;
  spot: NavSpot;
  label: string;
  icon: ReactNode;
  view: (owner: boolean) => PaneView;
  current: (view: PaneView) => boolean;
  /** A count worth a badge; `badgeLabel` says what it counts to a screen reader. */
  badge?: (workspace: WorkspaceState | undefined, counts: RailCounts) => number;
  badgeLabel?: string;
  /** The badge in red: it counts trouble, not things waiting for you. */
  badgeAlarm?: true;
  /** Trouble counted apart from `badge`, as a red badge in the lower corner; `alarmLabel` names it. */
  alarm?: (workspace: WorkspaceState | undefined) => number;
  alarmLabel?: string;
  /** Listed only while this says so, e.g. Field once the field has records. */
  shown?: (workspace: WorkspaceState | undefined) => boolean;
  /** Shown to the owner only, like the owner's settings sections. */
  ownerOnly?: true;
}[] = [
  {
    id: "home",
    spot: "main",
    label: msg("Home"),
    icon: <HomeIcon />,
    view: () => ({ page: "home" }),
    current: (view) => view.page === "home",
    badge: (_, counts) => counts.waiting,
    badgeLabel: msg("waiting for you"),
    // Health's errors (a schedule that keeps failing, an account refused); its warnings only show on Home.
    alarm: healthErrors,
    alarmLabel: msg("problems"),
  },
  {
    id: "crew",
    spot: "main",
    label: msg("Crew"),
    icon: <CrewIcon />,
    view: () => ({ page: "crew" }),
    current: (view) => view.page === "crew",
    badge: (workspace) => (workspace ? crewWaiting(workspace) : 0),
    badgeLabel: msg("waiting for you"),
    ownerOnly: true,
  },
  {
    id: "devices",
    spot: "main",
    label: msg("Boxes"),
    icon: <ChipIcon />,
    view: () => ({ page: "devices" }),
    // A box's own pane lights its row below this one.
    current: (view) => view.page === "devices" || view.page === "camera",
    badge: (workspace) => workspace?.devices.list.filter((d) => columnOf(d) === "fault").length ?? 0,
    badgeLabel: msg("with a fault"),
    badgeAlarm: true,
    ownerOnly: true,
  },
  {
    id: "field",
    spot: "boxes",
    label: msg("Field"),
    icon: <FieldIcon />,
    view: () => ({ page: "field" }),
    current: (view) => view.page === "field",
    badge: (workspace) => workspace?.field.incidents.filter((i) => i.status !== "resolved").length ?? 0,
    badgeLabel: msg("open"),
    shown: (workspace) =>
      workspace !== undefined &&
      (workspace.field.sites.length > 0 ||
        workspace.field.incidents.length > 0 ||
        workspace.field.maintenance.length > 0 ||
        workspace.field.ops.workOrders.length > 0),
    ownerOnly: true,
  },
  {
    id: "jira",
    spot: "main",
    label: msg("Jira"),
    icon: <JiraIcon />,
    view: () => ({ page: "jira" }),
    current: (view) => view.page === "jira" || view.page === "board" || view.page === "task",
    ownerOnly: true,
  },
  {
    id: "github",
    spot: "main",
    label: msg("GitHub"),
    icon: <BranchIcon />,
    view: () => ({ page: "github" }),
    current: (view) => view.page === "github",
    badge: (_, counts) => counts.pulls,
    badgeLabel: msg("waiting for you"),
    ownerOnly: true,
  },
  {
    id: "spend",
    spot: "main",
    label: msg("Usage"),
    icon: <SpendIcon />,
    view: () => ({ page: "spend" }),
    current: (view) => view.page === "spend",
  },
  {
    id: "mail",
    spot: "tools",
    label: msg("Mail accounts"),
    icon: <MailIcon />,
    view: () => ({ page: "mail" }),
    current: (view) => view.page === "mail",
    ownerOnly: true,
  },
  {
    id: "notebook",
    spot: "tools",
    label: msg("Notes"),
    icon: <NoteIcon />,
    view: () => ({ page: "notebook" }),
    // Artifacts is its tab.
    current: (view) => familyOf("notebook")?.includes(view.page) === true,
  },
  {
    id: "memory",
    spot: "tools",
    label: msg("Memory"),
    icon: <CardsIcon />,
    view: () => ({ page: "memory" }),
    current: (view) => view.page === "memory",
  },
  {
    id: "designs",
    spot: "tools",
    label: msg("Designs"),
    icon: <CubeIcon />,
    view: () => ({ page: "designs" }),
    current: (view) => view.page === "designs" || view.page === "design" || view.page === "parts",
  },
  {
    id: "artifacts",
    spot: "tabs",
    label: msg("Artifacts"),
    icon: <ArtifactIcon />,
    view: () => ({ page: "artifacts" }),
    current: (view) => view.page === "artifacts",
  },
  {
    id: "board",
    spot: "tabs",
    label: msg("Board"),
    icon: <BoardIcon />,
    view: () => ({ page: "board" }),
    current: (view) => view.page === "board",
  },
  {
    id: "settings",
    spot: "settings",
    label: msg("Settings"),
    icon: <SettingsIcon />,
    view: settingsView,
    current: (view) => isSettingsPage(view.page),
  },
];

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

interface Binding {
  id: string;
  title: string;
  /** The first combo is the one shown; the others are alternatives (a browser keeps some for itself). */
  combos: readonly string[];
  run: () => void;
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
  // The GitHub board's reading, for its badge on the rail.
  usePrsPolling(request, workspace?.team.me.role === "owner");
  const pullsWaiting = waitingPulls(useGithubPrs().view);
  const [activeTabId, setActiveTabId] = useState(() => activeTabStore.getItem(ACTIVE_TAB_KEY) ?? "");
  /** On a phone: the sidebar's drawer is open over the chat. */
  const [menuOpen, setMenuOpen] = useState(false);
  /** The filter field above the conversations, opened by the list's search button. */
  const [searchOpen, setSearchOpen] = useState(false);
  const panel = usePanel();
  /** The Markdown file open in the right panel, beside whatever the panes show. */
  const [sideDoc, setSideDoc] = useState<string>();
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
  /** The Home board is on screen: the sidebar's Home summary stays small, the board already says it. */
  const homeShown = panes.some((leaf) => leaf.view.page === "home");
  /** The Home board, opened where the rail's Home opens it; set once `openFromSidebar` exists below. */
  const openHomeRef = useRef(() => {});

  // The sidebar is the look's (`look.sidebar`): the rail and the list, the rail alone, or nothing. Ctrl+B goes
  // round the three; on a phone it opens and closes the drawer instead.
  const sidebarMode = preferences.look.sidebar;
  const setSidebarMode = useCallback(
    (sidebar: Preferences["look"]["sidebar"]) =>
      void savePreferences({ ...preferences, look: { ...preferences.look, sidebar } }),
    [preferences, savePreferences],
  );
  const cycleSidebar = useCallback(() => {
    if (narrow) setMenuOpen((open) => !open);
    else setSidebarMode(sidebarMode === "full" ? "rail" : sidebarMode === "rail" ? "none" : "full");
  }, [narrow, sidebarMode, setSidebarMode]);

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
  const openDocTab = useCallback(
    (path: string) => {
      const view: PaneView = { page: "doc", path };
      const existing = findView(layout, (v) => sameView(v, view));
      if (!existing) return openTab(view);
      update((current) => focusPane(current, existing.tabId, existing.paneId));
      showTab(existing.tabId);
    },
    [layout, openTab, update, showTab],
  );

  /**
   * Opens Markdown files: one opens in the right panel, beside what is on screen, as an artifact does (the
   * tab that already shows it is shown instead); several at once get a tab each, since the panel shows one.
   */
  const openDocs = useCallback(
    (paths: readonly string[]) => {
      const [only] = paths;
      if (paths.length !== 1 || only === undefined) {
        for (const path of paths) openDocTab(path);
        return;
      }
      if (findView(layout, (v) => sameView(v, { page: "doc", path: only }))) return openDocTab(only);
      setSideDoc(only);
      showPanelView(SIDE_DOC);
    },
    [layout, openDocTab],
  );
  const openDoc = useCallback((path: string) => openDocs([path]), [openDocs]);

  // The document in the right panel is this window's to offer: it stays until it is closed.
  useEffect(() => {
    if (sideDoc === undefined) return;
    const path = sideDoc;
    const toTab = () => {
      setSideDoc(undefined);
      openDocTab(path);
    };
    return publishPanelViews(
      "file",
      [
        {
          id: SIDE_DOC,
          label: docName(path),
          icon: <DocIcon />,
          wide: true,
          actions: (
            <IconButton label={t("Open in a tab")} onClick={toTab}>
              <ZoomIcon />
            </IconButton>
          ),
          body: <DocPane key={path} path={path} onOpenDoc={openDoc} />,
          onClose: () => setSideDoc(undefined),
        },
      ],
      false,
    );
  }, [sideDoc, openDocTab, openDoc]);

  // Files the OS hands the desktop app open once the service's layout is here, so no tab is added to a
  // layout the service would then replace.
  const openDocsRef = useRef(openDocs);
  openDocsRef.current = openDocs;
  useEffect(() => {
    // The main window takes them; a window a tab was torn off into leaves them to it.
    if (!connected || WINDOW_LABEL !== MAIN_WINDOW) return;
    return onOpenFiles((paths) => openDocsRef.current(paths));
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
    }),
    [navFor, update, selectTab],
  );

  const focusedNav = navFor(activeTab, focused);
  const here = useMemo(() => ({ tabId: activeTab.id, paneId: focused.id }), [activeTab.id, focused.id]);

  /**
   * New chat: an empty new conversation already open is focused. Otherwise it opens in a tab of its own, one
   * chat per tab as in the tab strip. Ctrl or Shift with the click pick a tab or a split, as everywhere else.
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
      openView({ page: "new" }, here, "tab");
    },
    [layout, here, openView, update, selectTab],
  );

  const runs = workspace?.runs ?? [];
  const chats = workspace?.chats ?? [];
  const waitingCount = useWaitingCount();
  const view = focused.view;
  const currentRun = view.page === "run" ? runs.find((r) => r.id === view.runId) : undefined;
  const currentChat = view.page === "chat" ? chats.find((c) => c.id === view.chatId) : undefined;

  useEffect(() => {
    document.title = waitingCount > 0 ? `(${waitingCount}) Vidar` : "Vidar";
  }, [waitingCount]);

  // A notification about what waits opens the Home board where the rail's Home would.
  useNotifications(
    (target) => (target.page === "home" ? openHomeRef.current() : openView(target, here)),
    WINDOW_LABEL === MAIN_WINDOW,
  );

  const visibleIds = useMemo(
    () =>
      new Set(
        panes.flatMap((leaf) =>
          leaf.view.page === "chat" ? [leaf.view.chatId] : leaf.view.page === "run" ? [leaf.view.runId] : [],
        ),
      ),
    [panes],
  );
  // What is on screen is seen, including what arrives while it is open.
  useEffect(() => {
    for (const item of [...chats, ...runs]) if (visibleIds.has(item.id)) markSeen(item.id, item.updatedAt);
  }, [chats, runs, visibleIds]);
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
      back: () => paneBacks.get(focused.id)?.(),
      "focus-left": () => moveFocus("left"),
      "focus-right": () => moveFocus("right"),
      "focus-up": () => moveFocus("up"),
      "focus-down": () => moveFocus("down"),
      "next-tab": () => cycleTab(1),
      "prev-tab": () => cycleTab(-1),
      sidebar: cycleSidebar,
      "right-panel": togglePanel,
      "new-run": () => setNewRunFor({}),
    };
    const titles: Partial<Record<ShortcutId, string>> = {
      zoom: activeTab.zoomed ? msg("Restore panes") : msg("Zoom pane"),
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
    cycleSidebar,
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
    for (const item of NAV_ITEMS.filter(
      (nav) => (owner || !nav.ownerOnly) && (nav.shown?.(workspace) ?? true),
    )) {
      // Settings opens the section used last; its pages are each listed below.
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
    if (sideDoc !== undefined || panes.some((leaf) => leaf.view.page === "doc"))
      list.push({ id: "reload-docs", title: t("Reload documents"), run: reloadDocs });
    if (workspace?.team.me.role !== "viewer")
      list.push({ id: "new-task", title: t("New task…"), run: () => setTaskDialog({}) });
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
    sideDoc,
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
   * What a click in the sidebar (or on a Home card) opens. The focused pane, when it is an empty new chat
   * (a fresh tab, the second pane of the 1/2 toggle), takes it, moving it there if it is open elsewhere.
   * Otherwise a page or conversation already open anywhere is shown where it is (in another window too), and
   * anything else gets a tab of its own, one chat per tab as the strip shows them. Ctrl/⌘ with the click
   * opens a new tab and Shift a pane to the right, as everywhere else.
   */
  const openFromSidebar = useCallback(
    (
      view: PaneView,
      how?: OpenModifiers | Placement,
      matches: (open: PaneView) => boolean = (open) => sameView(open, view),
    ) => {
      const modified =
        typeof how === "string" || (how !== undefined && (how.ctrlKey || how.metaKey || how.shiftKey));
      if (modified) {
        openView(view, here, how);
        return;
      }
      setMenuOpen(false);
      // A tab another window holds is not this window's to change.
      if (mine.includes(activeTab) && focused.view.page === "new") {
        openView(view, here, "here");
        return;
      }
      // Notes and Memory are one app (ADR 0048): from one, the other's icon switches the same pane.
      if (mine.includes(activeTab) && isNotesView(view) && isNotesView(focused.view)) {
        if (focused.view.page !== view.page || focused.view.filter !== undefined)
          openView(view, here, "here");
        return;
      }
      const existing = findView(layout, matches);
      if (existing) {
        update((current) => focusPane(current, existing.tabId, existing.paneId));
        showTab(existing.tabId);
        return;
      }
      openTab(view);
    },
    [openView, here, layout, update, showTab, focused, mine, activeTab, openTab],
  );
  const openHome = useCallback(() => openFromSidebar({ page: "home" }), [openFromSidebar]);
  openHomeRef.current = openHome;
  /** The sidebar's own navigation: the conversation list opens through it. */
  const sidebarNav = useMemo<Nav>(
    () => ({ ...focusedNav, open: (view, how) => openFromSidebar(view, how) }),
    [focusedNav, openFromSidebar],
  );

  // The rail's places are the owner's choice (`look.places`); off the rail they still open from Ctrl+K.
  const navItems = NAV_ITEMS.filter(
    (nav) =>
      (owner || !nav.ownerOnly) &&
      (nav.spot === "tabs" || nav.spot === "settings"
        ? (nav.shown?.(workspace) ?? true)
        : onRail(nav.id, preferences.look.places, nav.shown?.(workspace) ?? true)),
  );
  const inSpot = (spot: NavSpot) => navItems.filter((item) => item.spot === spot);
  /** A place on the rail: its icon, its name and hint in the tooltip, its count as a badge. */
  const railButton = (item: (typeof NAV_ITEMS)[number]) => {
    const place = PLACES[item.view(owner).page];
    const label = t(item.label);
    const count = item.badge?.(workspace, { waiting: waitingCount, pulls: pullsWaiting }) ?? 0;
    const alarm = item.alarm?.(workspace) ?? 0;
    return (
      <IconButton
        key={item.id}
        label={place?.hint ? `${label}: ${t(place.hint)}` : label}
        className="side-place"
        tipSide="right"
        pressed={item.current(focused.view)}
        onClick={(event) => openFromSidebar(item.view(owner), event, item.current)}
      >
        {item.icon}
        {count > 0 && (
          <span className="side-badge num" data-alarm={item.badgeAlarm}>
            {count}
            {item.badgeLabel && <span className="visually-hidden"> {t(item.badgeLabel)}</span>}
          </span>
        )}
        {alarm > 0 && (
          <span className="side-badge num" data-alarm="" data-corner="low">
            {alarm}
            {item.alarmLabel && <span className="visually-hidden"> {t(item.alarmLabel)}</span>}
          </span>
        )}
      </IconButton>
    );
  };
  // With the rail alone the bots are on it as their faces; a click opens the bot's chat.
  const devices = workspace?.devices.list ?? [];
  const botFaces =
    sidebarMode === "rail" && !narrow
      ? (workspace?.bots ?? []).map((bot) => {
          const chat = bot.chatId ? chats.find((c) => c.id === bot.chatId) : undefined;
          const face =
            chat && workspace
              ? chatFace(chat, workspace)
              : { hue: botHue(bot, devices), mood: moodOf(bot.state), seed: bot.id };
          const view: PaneView = chat ? { page: "chat", chatId: chat.id } : { page: "crew", botId: bot.id };
          return (
            <IconButton
              key={bot.id}
              label={bot.name}
              className="side-bot"
              tipSide="right"
              pressed={sameView(focused.view, view)}
              onClick={(event) => openFromSidebar(view, event)}
            >
              <Face {...face} size="small" />
            </IconButton>
          );
        })
      : [];

  // Home's summary at the foot of the list (the conversations', or the notes'): small until something waits.
  const sideHome = (
    <SideHome
      current={focused.view.page === "home"}
      boardShown={homeShown}
      onOpen={(event) => openFromSidebar({ page: "home" }, event)}
    />
  );
  // With the list out of sight (the sidebar hidden, a phone's drawer closed) the strip's sidebar button counts
  // what waits; the rail's Home badge does while the rail shows.
  const listHidden = narrow ? !menuOpen : sidebarMode === "none";

  return (
    <NavContext.Provider value={focusedNav}>
      <div className="shell" data-side={narrow ? "drawer" : sidebarMode}>
        <NavContext.Provider value={sidebarNav}>
          {/* The rail of places, always there, and the list of conversations beside it (ADR 0045). On a phone both
              are a drawer over the chat. */}
          <nav className="side" data-open={menuOpen || undefined} aria-label={t("Main")}>
            <div className="side-rail" data-tauri-drag-region>
              <span className="side-logo" title="Vidar">
                <Mark size={16} />
              </span>
              {inSpot("main").flatMap((item) => [
                railButton(item),
                ...(item.id === "devices" ? inSpot("boxes").map(railButton) : []),
              ])}
              {inSpot("tools").length > 0 && <hr />}
              {inSpot("tools").map(railButton)}
              {botFaces.length > 0 && <div className="side-bots">{botFaces}</div>}
              <span className="side-gap" data-tauri-drag-region />
              {inSpot("settings").map(railButton)}
            </div>
            {(sidebarMode === "full" || narrow) && isNotesView(focused.view) ? (
              // The notes app in the focused pane: its notes, tags and memory in place of the conversations.
              <NotesNav
                view={focused.view}
                narrow={narrow}
                onCloseMenu={() => setMenuOpen(false)}
                onCollapse={() => setSidebarMode("rail")}
                collapseCombo={combosFor("sidebar", preferences.shortcuts)[0]}
                foot={sideHome}
              />
            ) : (
              (sidebarMode === "full" || narrow) && (
                <div className="side-list">
                  <div className="side-list-head" data-tauri-drag-region>
                    <LiveWordmark height={14} />
                    <IconButton
                      label={t("Filter conversations")}
                      pressed={searchOpen}
                      onClick={() => setSearchOpen((open) => !open)}
                    >
                      <SearchIcon />
                    </IconButton>
                    {narrow ? (
                      <IconButton label={t("Close menu")} onClick={() => setMenuOpen(false)}>
                        <CloseIcon />
                      </IconButton>
                    ) : (
                      <IconButton
                        label={t("Collapse sidebar")}
                        combo={combosFor("sidebar", preferences.shortcuts)[0]}
                        onClick={() => setSidebarMode("rail")}
                      >
                        <SidebarIcon />
                      </IconButton>
                    )}
                  </div>
                  <button type="button" className="side-new" onClick={(event) => startNewChat(event)}>
                    <PlusIcon />
                    {t("New chat")}
                  </button>
                  <ConversationList
                    visibleIds={visibleIds}
                    focusedId={focusedConversation}
                    renamingId={renamingChat}
                    onRenameDone={() => setRenamingChat(undefined)}
                    searching={searchOpen}
                  />
                  {sideHome}
                </div>
              )
            )}
          </nav>
          {narrow && menuOpen && (
            <button
              type="button"
              className="side-scrim"
              aria-label={t("Close menu")}
              onClick={() => setMenuOpen(false)}
            />
          )}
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
            panes={panes.length}
            onPanes={(count) => {
              if (count === 2 && panes.length === 1) actions.split(activeTab, focused.id, "row");
              if (count === 1)
                for (const leaf of panes) if (leaf.id !== focused.id) actions.close(activeTab, leaf.id);
            }}
            onSidebar={cycleSidebar}
            waiting={listHidden ? waitingCount : 0}
            panel={{ open: panel.current !== undefined, some: panel.views.length > 0, onToggle: togglePanel }}
            onPaneOut={(paneId) => actions.toTab(activeTab, paneId)}
            onPin={(tabId, pinned) => update((current) => pinTab(current, tabId, pinned))}
            onNewWindow={narrow ? undefined : tearOff}
            windows={otherWindows}
            onToWindow={toWindow}
            onDragOut={dragOut}
          />
          <EscalationAlert />
          <div className="workspace-row">
            <TabBody tab={activeTab} actions={actions} narrow={narrow} />
            <NavContext.Provider value={sidebarNav}>
              <RightPanel />
            </NavContext.Provider>
          </div>
          <StatusBar onOpenHome={openHome} onOpenSpend={() => openFromSidebar({ page: "spend" })} />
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
        <FileDrop onOpenDocs={openDocs} />
        {WINDOW_LABEL === MAIN_WINDOW && <UpdatePrompt />}
        <PeekLayer />
      </div>
    </NavContext.Provider>
  );
}
