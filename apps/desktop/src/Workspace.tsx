/**
 * The workspace: a tab bar, the focused tab's tree of panes, and a status bar, after Tern's window.
 * Layout changes go through `Workspace` callbacks; the shell owns the state and the keys.
 */
import type { LayoutTab, PaneLeaf, PaneNode, PaneView, RunStatus, WorkspaceState } from "@vidar/protocol";
import { isBusy } from "@vidar/protocol";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccountsPage } from "./AccountsPage.tsx";
import { ArtifactsPage } from "./Artifacts.tsx";
import { BoardPage } from "./BoardPage.tsx";
import { DeviceFace } from "./BoxFace.tsx";
import { money } from "./Budgets.tsx";
import { DesignPane } from "./CadPanel.tsx";
import { ClaudeImportPage } from "./ClaudeImportPage.tsx";
import { ConnectionsPage } from "./ConnectionsPage.tsx";
import { ChatPane, ForwardButton, NewConversation } from "./Conversations.tsx";
import { CrewPage } from "./CrewPage.tsx";
import { crewWaiting } from "./crewMap.ts";
import { DesignsPage } from "./DesignsPage.tsx";
import { CameraPane } from "./DeviceCameras.tsx";
import { DevicePane } from "./DevicePane.tsx";
import { DevicesPage } from "./DevicesPage.tsx";
import { DocPane } from "./DocView.tsx";
import { docFolder, docName } from "./docPath.ts";
import { chatFace, Face, type FaceLook } from "./Face.tsx";
import { FieldPage } from "./FieldPage.tsx";
import { formatClock } from "./format.ts";
import { GatewaysPage } from "./GatewaysPage.tsx";
import { GitClient } from "./GitClient.tsx";
import { GithubPage } from "./GithubPage.tsx";
import { HomePage, useWaitingCount } from "./Home.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import {
  AppearanceIcon,
  ArtifactIcon,
  AutopilotIcon,
  BackIcon,
  BoardIcon,
  BranchIcon,
  CardsIcon,
  ChatIcon,
  ChipIcon,
  CloseIcon,
  CodeIcon,
  CrewIcon,
  CubeIcon,
  DocIcon,
  FieldIcon,
  FolderIcon,
  GatewayIcon,
  HomeIcon,
  JiraIcon,
  KeyIcon,
  MailIcon,
  NewTabIcon,
  NewWindowIcon,
  NoteIcon,
  PinIcon,
  PlusIcon,
  PullIcon,
  RemoteIcon,
  RightPanelIcon,
  RunsIcon,
  SidebarIcon,
  SparkIcon,
  SpendIcon,
  SplitDownIcon,
  SplitRightIcon,
  TeamIcon,
  TerminalIcon,
  ZoomIcon,
} from "./icons.tsx";
import { JiraPage } from "./JiraPage.tsx";
import { IconButton, Keys } from "./keys.tsx";
import { LookPopover } from "./LookPopover.tsx";
import { type DropEdge, leaves, type SplitPath } from "./layout.ts";
import { MailPage } from "./MailPage.tsx";
import { carriesView, droppedView, type MenuEntry, useMenu } from "./menu.tsx";
import { useEnterOn } from "./motion.ts";
import { NotesPage } from "./NotesPage.tsx";
import {
  type Nav,
  NavContext,
  PaneBackContext,
  PaneFocusContext,
  PaneHeadBackContext,
  type Placement,
} from "./nav.tsx";
import { isNotesView } from "./notesStore.ts";
import { PaneError } from "./PaneError.tsx";
import { PartsPage } from "./PartsPage.tsx";
import { PlaceTabs } from "./PlaceTabs.tsx";
import { PreviewButton } from "./PreviewPane.tsx";
import { ProjectsPage } from "./ProjectsPage.tsx";
import { noteScroll, noteView, paneBacks, popView, restoreScroll, useCanGoBack } from "./paneHistory.ts";
import { familyOf, PLACES } from "./places.ts";
import { mostUrgent, urgentLine } from "./quota.ts";
import { RemotePage } from "./RemotePage.tsx";
import { RunView } from "./RunView.tsx";
import { SchedulesPage } from "./SchedulesPage.tsx";
import { SettingsFrame, type SettingsPage } from "./Settings.tsx";
import { isUnseen, type SeenState, useSeen } from "./seen.ts";
import { IN_TAURI, useShortcut } from "./shortcuts.ts";
import { type Connection, useStore } from "./store.tsx";
import { TaskPage } from "./TaskPage.tsx";
import { TeamPage } from "./TeamPage.tsx";
import { useRestartToUpdate } from "./UpdatePrompt.tsx";
import { UsageFreshness, UsagePage } from "./UsagePage.tsx";
import {
  Elapsed,
  ENGINE_LABEL,
  folderLabel,
  formatCost,
  formatTokens,
  projectName,
  runPlace,
  STATUS_LABEL,
  StatusMark,
  TASK_STATUS_LABEL,
} from "./ui.tsx";
import { checkForUpdate, UPDATES_ENABLED, type UpdateState, useAppVersion, useUpdate } from "./updater.ts";
import { WindowControls } from "./WindowControls.tsx";
import { AppearanceSettings, WorkspaceSettings } from "./WorkspaceSettings.tsx";

/** How a pane presents itself in its header and in the tab bar. */
export interface ViewInfo {
  title: string;
  icon: ReactNode;
  status?: RunStatus;
  meta?: string;
  /** The header line's tooltip, when `meta` is the short form of something longer. */
  metaTitle?: string;
  /** A conversation's face, in place of the icon in its pane's header. */
  face?: FaceLook;
  /** When its agent's turn began, while it works: the header's pill counts from it. */
  since?: string;
}

export function describeView(view: PaneView, workspace: WorkspaceState | undefined): ViewInfo {
  const info = viewInfo(view, workspace);
  // A page's own name comes from PLACES, in the user's language.
  const place = PLACES[view.page];
  return place ? { ...info, title: t(place.label) } : info;
}

function viewInfo(view: PaneView, workspace: WorkspaceState | undefined): ViewInfo {
  switch (view.page) {
    case "new":
      return { title: t("New conversation"), icon: <SparkIcon /> };
    case "home":
      return { title: "Home", icon: <HomeIcon /> };
    case "chat": {
      const chat = workspace?.chats.find((c) => c.id === view.chatId);
      if (!chat || !workspace) return { title: t("Chat"), icon: <ChatIcon /> };
      return {
        title: chat.title,
        icon: <ChatIcon />,
        face: chatFace(chat, workspace),
        ...(chat.turn ? { since: chat.turn.startedAt } : {}),
        status: chat.status === "idle" ? undefined : chat.status,
        // The project's name only; the folder, model, tokens and cost on hover.
        meta: chat.topic
          ? `${projectName(chat.cwd, workspace)} › ${chat.topic}`
          : projectName(chat.cwd, workspace),
        metaTitle: `${folderLabel(chat.cwd, workspace?.homeDir)} · ${chat.model} · ${t("{count} tokens", { count: formatTokens(chat.inputTokens + chat.outputTokens) })} · ${formatCost(chat)}`,
      };
    }
    case "run": {
      const run = workspace?.runs.find((r) => r.id === view.runId);
      if (!run || !workspace) return { title: t("Run"), icon: <RunsIcon /> };
      return {
        title: run.title,
        icon: <RunsIcon />,
        face: chatFace(run, workspace),
        ...(run.turn ? { since: run.turn.startedAt } : {}),
        status: run.status,
        meta: run.machineId === undefined ? projectName(run.cwd, workspace) : runPlace(run, workspace),
        metaTitle: `${runPlace(run, workspace)} · ${ENGINE_LABEL[run.engine]}${run.model ? ` · ${run.model}` : ""} · ${t("{count} tokens", { count: formatTokens(run.inputTokens + run.outputTokens) })} · ${formatCost(run)}`,
      };
    }
    case "projects":
      return { title: "Projects", icon: <FolderIcon /> };
    case "accounts":
      return { title: "Accounts", icon: <KeyIcon /> };
    case "spend":
      return { title: "Usage", icon: <SpendIcon /> };
    case "schedules":
      return { title: "Schedules", icon: <AutopilotIcon /> };
    case "gateways":
      return { title: "Telegram & WhatsApp", icon: <GatewayIcon /> };
    case "connections":
      return { title: "Connections", icon: <GatewayIcon /> };
    case "jira":
      return { title: "Jira", icon: <JiraIcon /> };
    case "mail":
      return { title: "Mail accounts", icon: <MailIcon /> };
    case "github":
      return { title: "GitHub", icon: <BranchIcon /> };
    case "board":
      return { title: "Board", icon: <BoardIcon /> };
    case "notebook":
      return { title: "Notes", icon: <NoteIcon /> };
    case "artifacts":
      return { title: "Artifacts", icon: <ArtifactIcon /> };
    case "memory":
      return { title: "Memory", icon: <CardsIcon /> };
    case "remote":
      return { title: "Remote access", icon: <RemoteIcon /> };
    case "team":
      return { title: "Team", icon: <TeamIcon /> };
    case "appearance":
      return { title: "Appearance", icon: <AppearanceIcon /> };
    case "import":
      return { title: "Import", icon: <PullIcon /> };
    case "devices":
      return { title: "Boxes", icon: <ChipIcon /> };
    case "camera": {
      const device = workspace?.devices.list.find((d) => d.id === view.deviceId);
      const feed = view.camera >= 0 ? device?.cameras?.[view.camera] : undefined;
      return {
        title: feed?.name ?? t("Board camera"),
        icon: <ChipIcon />,
        ...(device ? { meta: device.label } : {}),
      };
    }
    case "device": {
      const device = workspace?.devices.list.find((d) => d.id === view.deviceId);
      // Its face is the icon: the same colour and letters as its pane, so a tab or a wall of panes tells
      // the boards apart at a glance. The pane itself shows whether it is online.
      return {
        title: device?.label ?? t("Device"),
        icon: device ? <DeviceFace device={device} size="xs" /> : <ChipIcon />,
      };
    }
    case "crew": {
      const waiting = workspace ? crewWaiting(workspace) : 0;
      return {
        title: "Crew",
        icon: <CrewIcon />,
        ...(waiting > 0 ? { meta: plural(waiting, "{count} waits for you", "{count} wait for you") } : {}),
      };
    }
    case "field": {
      const open = workspace?.field.incidents.filter((i) => i.status !== "resolved").length ?? 0;
      return {
        title: "Field",
        icon: <FieldIcon />,
        ...(open > 0 ? { meta: plural(open, "{count} open incident", "{count} open incidents") } : {}),
      };
    }
    case "workspace":
      return { title: "Workspace", icon: <SplitRightIcon /> };
    case "task": {
      const task = workspace?.tasks.find((t) => t.task.id === view.taskId);
      const run = task?.runs[0];
      return {
        title: task?.task.title ?? t("Task"),
        icon: <BoardIcon />,
        ...(run && isBusy(run.status) ? { status: run.status } : {}),
        ...(task
          ? { meta: `${ENGINE_LABEL[task.task.engine]} · ${t(TASK_STATUS_LABEL[task.task.status])}` }
          : {}),
      };
    }
    case "designs":
      return { title: "Designs", icon: <CubeIcon /> };
    case "parts":
      return { title: t("Parts"), icon: <ChipIcon /> };
    case "design": {
      const design = workspace?.designs.find((d) => d.id === view.designId);
      return {
        title: design?.name ?? t("Design"),
        icon: <CubeIcon />,
        ...(design
          ? {
              meta: `${design.kind === "board" ? t("Circuit board") : "CAD"} · ${t("revision {revision}", { revision: design.revision })}${design.sharing === "team" ? ` · ${t("shared")}` : ""}`,
            }
          : {}),
      };
    }
    case "doc":
      return {
        title: docName(view.path),
        icon: <DocIcon />,
        meta: folderLabel(docFolder(view.path), workspace?.homeDir),
      };
    case "git": {
      const project = workspace?.projects.find((entry) => entry.id === view.projectId);
      return {
        title: t("Git: {name}", { name: project?.name ?? t("project") }),
        icon: <CodeIcon />,
        ...(project ? { meta: folderLabel(project.path, workspace?.homeDir) } : {}),
      };
    }
  }
}

type TabState = "working" | "waiting" | "done";

/**
 * The loudest state among a tab's panes: one waiting on you beats one working, and that beats a
 * conversation that finished while you were not looking.
 */
function tabState(
  tab: LayoutTab,
  workspace: WorkspaceState | undefined,
  seen: SeenState,
): TabState | undefined {
  let state: TabState | undefined;
  for (const leaf of leaves(tab.root)) {
    const own = describeView(leaf.view, workspace).status;
    if (own === "waiting") return "waiting";
    if (own === "working" || own === "starting") state = "working";
    else if (state === undefined && workspace) {
      const { view } = leaf;
      const chat = view.page === "chat" ? workspace.chats.find((c) => c.id === view.chatId) : undefined;
      const run = view.page === "run" ? workspace.runs.find((r) => r.id === view.runId) : undefined;
      if ((chat && isUnseen(seen, "chat", chat)) || (run && isUnseen(seen, "run", run))) state = "done";
    }
  }
  return state;
}

/** A tab's state in one glyph: a spinner while it works, an amber dot when it asks, ✓ when it finished unseen. */
function StateGlyph({ state }: { state: TabState }) {
  return state === "done" ? (
    <span className="state-glyph" data-state="done" aria-hidden="true">
      ✓
    </span>
  ) : (
    <span className="state-glyph" data-state={state} aria-hidden="true" />
  );
}

/** A run fills its pane like a chat; its thread scrolls by itself, so the pane does not. */
function RunPane({
  runId,
  rawOpen,
  onToggleRaw,
}: {
  runId: string;
  rawOpen: boolean;
  onToggleRaw: () => void;
}) {
  return (
    <div className="pane-run">
      <RunView runId={runId} rawOpen={rawOpen} onToggleRaw={onToggleRaw} />
    </div>
  );
}

/** A page that scrolls inside its pane; the `pane` container its layout folds by. */
const Page = ({ children }: { children: ReactNode }) => (
  <div className="pane-scroll pane-page">{children}</div>
);

function SettingsBody({ page }: { page: SettingsPage }) {
  const { workspace } = useStore();
  const owner = (workspace?.team.me.role ?? "owner") === "owner";
  const body =
    page === "accounts" ? (
      <AccountsPage />
    ) : page === "connections" ? (
      <ConnectionsPage />
    ) : page === "gateways" ? (
      <GatewaysPage />
    ) : page === "schedules" ? (
      <SchedulesPage />
    ) : page === "projects" ? (
      <ProjectsPage />
    ) : page === "remote" ? (
      <RemotePage />
    ) : page === "workspace" ? (
      <WorkspaceSettings />
    ) : page === "appearance" ? (
      <AppearanceSettings />
    ) : page === "import" ? (
      <ClaudeImportPage />
    ) : (
      <TeamPage />
    );
  return (
    <Page>
      <SettingsFrame page={page} owner={owner}>
        {body}
      </SettingsFrame>
    </Page>
  );
}

function PaneBody({
  view,
  rawOpen,
  onToggleRaw,
}: {
  view: PaneView;
  /** A run pane's raw engine output, switched from the pane header. */
  rawOpen: boolean;
  onToggleRaw: () => void;
}) {
  switch (view.page) {
    case "accounts":
    case "connections":
    case "gateways":
    case "schedules":
    case "projects":
    case "remote":
    case "team":
    case "workspace":
    case "appearance":
    case "import":
      return <SettingsBody page={view.page} />;
    case "mail":
      return (
        <Page>
          <MailPage />
        </Page>
      );
    case "github":
      // The board fills the pane and scrolls its own list; the app's settings scroll as a page of their own.
      return <GithubPage />;
    case "new":
      return <NewConversation />;
    case "home":
      return (
        <Page>
          <HomePage />
        </Page>
      );
    case "spend":
      return (
        <Page>
          <UsagePage />
        </Page>
      );
    case "chat":
      return <ChatPane chatId={view.chatId} />;
    case "run":
      return <RunPane runId={view.runId} rawOpen={rawOpen} onToggleRaw={onToggleRaw} />;
    case "board":
      return (
        <Page>
          <BoardPage />
        </Page>
      );
    case "jira":
      return (
        <Page>
          <JiraPage />
        </Page>
      );
    case "notebook":
    case "memory":
      // A full-height app of its own, like the Git client: its list and editor scroll by themselves.
      return <NotesPage view={view} />;
    case "crew":
      // A full-height map and goals board (and, on a phone, the conversation), like the notes app.
      return <CrewPage botId={view.botId} thread={view.thread} />;
    case "field":
      return (
        <Page>
          <FieldPage incidentId={view.incidentId} tab={view.tab} />
        </Page>
      );
    case "artifacts":
      return (
        <Page>
          <ArtifactsPage />
        </Page>
      );
    case "devices":
      // The board scrolls as a page; an opened box is a full-height screen of its own.
      return <DevicesPage />;
    case "device":
      // A full-height live view of its own, like the Git client.
      return <DevicePane deviceId={view.deviceId} />;
    case "camera":
      return <CameraPane deviceId={view.deviceId} camera={view.camera} />;
    case "task":
      return (
        <Page>
          <TaskPage taskId={view.taskId} />
        </Page>
      );
    case "doc":
      return <DocPane path={view.path} />;
    case "git":
      return <GitClient projectId={view.projectId} />;
    case "designs":
      return (
        <Page>
          <DesignsPage />
        </Page>
      );
    case "design":
      // A full-height editor of its own, like the Git client.
      return <DesignPane designId={view.designId} />;
    case "parts":
      return (
        <Page>
          <PartsPage />
        </Page>
      );
  }
}

export interface PaneActions {
  navFor(tab: LayoutTab, leaf: PaneLeaf): Nav;
  focus(tab: LayoutTab, paneId: string): void;
  split(tab: LayoutTab, paneId: string, dir: "row" | "column"): void;
  close(tab: LayoutTab, paneId: string): void;
  zoom(tab: LayoutTab, paneId: string): void;
  resize(tab: LayoutTab, path: SplitPath, ratio: number): void;
  /** Moves a pane out of its tab into a new tab of its own. */
  toTab(tab: LayoutTab, paneId: string): void;
  /** Moves a pane dragged by its header beside another pane's edge, or swaps the two (centre). */
  move(tab: LayoutTab, paneId: string, targetId: string, edge: DropEdge): void;
  /** Moves a whole tab dragged from the tab bar beside a pane of this tab (the middle counts as right). */
  mergeTab(tab: LayoutTab, fromTabId: string, targetId: string, edge: DropEdge): void;
}

/**
 * The drag type of a tab picked up from the tab bar; the data is its id. Another window of the app can
 * read it on the drop, so a tab moves between windows by dragging it from one tab bar to the other.
 */
export const TAB_TYPE = "application/x-vidar-tab";
/** The tab being dragged in this window, so a pane of that same tab is no target for it. */
let draggedTab: string | undefined;
export const carriesTab = (event: React.DragEvent): boolean => event.dataTransfer.types.includes(TAB_TYPE);

/** The drag type of a pane picked up by its header; its id travels in `draggedPane` (see below). */
export const PANE_TYPE = "application/x-vidar-pane";
/**
 * The pane being dragged. A drag's data cannot be read until the drop, but the drop zones must know
 * which pane it is while it moves (a pane is no target for itself), so the header keeps it here.
 */
let draggedPane: { tabId: string; paneId: string } | undefined;
export const paneBeingDragged = () => draggedPane;
export const carriesPane = (event: React.DragEvent): boolean => event.dataTransfer.types.includes(PANE_TYPE);

/** Which edge of a pane the pointer is nearest; the middle (more than a quarter in from every edge) swaps. */
function dropEdge(event: React.DragEvent<HTMLElement>): DropEdge {
  const box = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  const near: [DropEdge, number][] = [
    ["left", x],
    ["right", 1 - x],
    ["top", y],
    ["bottom", 1 - y],
  ];
  const [edge, distance] = near.reduce((best, next) => (next[1] < best[1] ? next : best));
  return distance < 0.25 ? edge : "center";
}

/** Where a conversation dropped on a pane goes: its right or bottom edge splits, the rest replaces. */
function dropPlacement(event: React.DragEvent<HTMLElement>): Exclude<Placement, "tab"> {
  const box = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  if (x > 0.65 && x - 0.65 >= y - 0.65) return "right";
  if (y > 0.65) return "down";
  return "here";
}

/**
 * Pages whose head carries their name and controls, so alone they need no pane header (`data-bare`). Usage
 * keeps the header for its plan readings' freshness; Jira's family shows its tabs there.
 */
const HEADS_ITSELF: Partial<Record<PaneView["page"], true>> = {
  home: true,
  github: true,
  crew: true,
  devices: true,
};

function Pane({
  tab,
  leaf,
  actions,
  single,
  solo = false,
}: {
  tab: LayoutTab;
  leaf: PaneLeaf;
  actions: PaneActions;
  /** The only pane on screen: no focus ring, no close-into-sibling. */
  single: boolean;
  /** Shown by itself although its tab has others (the phone shows one pane at a time). */
  solo?: boolean;
}) {
  const { workspace } = useStore();
  const info = describeView(leaf.view, workspace);
  const focused = tab.focus === leaf.id;
  const zoomed = tab.zoomed === leaf.id;
  const ref = useRef<HTMLElement>(null);
  // The notes app keeps itself (its open note, its editor) while its filter or group changes.
  const viewKey = JSON.stringify(isNotesView(leaf.view) ? { page: "notebook" } : leaf.view);
  // A new view in this pane, or the pane itself arriving, fades in (ADR 0043).
  const bodyRef = useEnterOn<HTMLDivElement>(viewKey);
  const menu = useMenu();
  const [drop, setDrop] = useState<Exclude<Placement, "tab">>();
  /** Where a pane dragged over this one would land. */
  const [paneDrop, setPaneDrop] = useState<DropEdge>();
  const [dragging, setDragging] = useState(false);
  const multiple = !single || zoomed;
  // A pane is moved by its header among the panes of its tab; a lone or zoomed pane has nowhere to go.
  const movable = !single && !zoomed;
  // The only pane in view, a phone's included: nothing beside it needs telling apart.
  const lone = !zoomed && (single || solo);
  const nav = actions.navFor(tab, leaf);
  // A place names itself: its pages' tabs, or the title at the top of the page. Its header carries the tabs
  // instead of the name, and a lone pane leaves the name to the page (a pane beside others keeps it, so it
  // still reads once the page scrolls). A chosen bot keeps its own name.
  const family = familyOf(leaf.view.page);
  const namesItself = PLACES[leaf.view.page] !== undefined;
  // The Usage page keeps its name in the header, beside how fresh its plan readings are.
  const usage = leaf.view.page === "spend";
  const titled = !namesItself || (!family && !lone) || usage;
  // A lone page that draws its own head steps out of the pane header, which would only hold ✕ above it: the
  // notes app (its own cards too, ADR 0048) and the boards below. Its head takes the ← (`PageBack`).
  const notes = isNotesView(leaf.view);
  const bare = !lone ? undefined : notes ? "notes" : HEADS_ITSELF[leaf.view.page] ? "page" : undefined;
  // Which run's raw output is open: switching the pane to another run closes it.
  const [rawRunId, setRawRunId] = useState<string>();
  const runId = leaf.view.page === "run" ? leaf.view.runId : undefined;
  const rawOpen = runId !== undefined && rawRunId === runId;
  const toggleRaw = () => setRawRunId(rawOpen ? undefined : runId);

  // The pane's way back (`paneHistory.ts`): the page's own step first (an open issue), else the view before.
  const [pageBack, setPageBack] = useState<() => void>();
  const registerBack = useCallback((back: () => void) => {
    setPageBack(() => back);
    return () => setPageBack((now) => (now === back ? undefined : now));
  }, []);
  const canGoBack = useCanGoBack(leaf.id);
  const goBack =
    pageBack ??
    (canGoBack
      ? () => {
          const view = popView(leaf.id);
          if (view) nav.go(view);
        }
      : undefined);
  // What Back does changes with every render: no dependency list.
  useEffect(() => {
    if (!goBack) return;
    paneBacks.set(leaf.id, goBack);
    return () => {
      if (paneBacks.get(leaf.id) === goBack) paneBacks.delete(leaf.id);
    };
  });
  const backKeys = useShortcut("back");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `viewKey` names the view.
  useLayoutEffect(() => {
    const scroll = noteView(leaf.id, leaf.view, viewKey);
    const scroller = bodyRef.current?.querySelector<HTMLElement>(".pane-scroll");
    if (scroll !== undefined && scroll > 0 && scroller) restoreScroll(scroller, scroll);
  }, [leaf.id, viewKey]);

  const closeKeys = useShortcut("close-pane");
  const zoomKeys = useShortcut("zoom");
  const entries: MenuEntry[] = [
    {
      label: t("Split right"),
      icon: <SplitRightIcon />,
      combo: "mod+d",
      run: () => actions.split(tab, leaf.id, "row"),
    },
    {
      label: t("Split down"),
      icon: <SplitDownIcon />,
      combo: "mod+shift+d",
      run: () => actions.split(tab, leaf.id, "column"),
    },
    ...(multiple
      ? [
          {
            label: zoomed ? t("Restore panes") : t("Zoom pane"),
            icon: <ZoomIcon />,
            combo: zoomKeys,
            run: () => actions.zoom(tab, leaf.id),
          },
          { label: t("Move to new tab"), icon: <NewTabIcon />, run: () => actions.toTab(tab, leaf.id) },
        ]
      : []),
    null,
    {
      label: t("Close pane"),
      icon: <CloseIcon />,
      combo: closeKeys,
      run: () => actions.close(tab, leaf.id),
    },
  ];

  // Keys go where the focus is, like in a terminal: a pane that becomes focused (by a shortcut, a
  // split, a new view) takes the keyboard, its message box first. Panes that are not focused never do,
  // so a pane that remounts when the tree around it changes cannot steal the keyboard.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the pane shows something else.
  useEffect(() => {
    const pane = ref.current;
    if (!focused || !pane || pane.contains(document.activeElement)) return;
    if (document.activeElement?.closest("[role=dialog], .palette")) return;
    const field = pane.querySelector<HTMLElement>(".pane-body textarea[data-composer]:not([disabled])");
    (field ?? pane).focus({ preventScroll: true });
  }, [focused, viewKey]);

  return (
    <section
      ref={ref}
      tabIndex={-1}
      className="pane"
      data-focused={focused && !single ? "true" : undefined}
      // A lone pane: with several tabs its name is already on its tab, so the header leaves it out.
      data-alone={lone ? "true" : undefined}
      data-bare={bare}
      data-dragging={dragging || undefined}
      aria-label={info.title}
      onDragOver={(event) => {
        if (carriesPane(event)) {
          const from = paneBeingDragged();
          if (!from || from.tabId !== tab.id || from.paneId === leaf.id) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setPaneDrop(dropEdge(event));
          return;
        }
        if (carriesTab(event)) {
          // A tab joins this one beside the pane; the middle means the right edge.
          if (draggedTab === tab.id) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const edge = dropEdge(event);
          setPaneDrop(edge === "center" ? "right" : edge);
          return;
        }
        if (!carriesView(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDrop(dropPlacement(event));
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDrop(undefined);
        setPaneDrop(undefined);
      }}
      onDrop={(event) => {
        if (carriesPane(event)) {
          const from = paneBeingDragged();
          const edge = dropEdge(event);
          setPaneDrop(undefined);
          if (!from || from.tabId !== tab.id || from.paneId === leaf.id) return;
          event.preventDefault();
          actions.move(tab, from.paneId, leaf.id, edge);
          return;
        }
        if (carriesTab(event)) {
          const fromTabId = event.dataTransfer.getData(TAB_TYPE);
          const edge = dropEdge(event);
          setPaneDrop(undefined);
          if (!fromTabId || fromTabId === tab.id) return;
          event.preventDefault();
          actions.mergeTab(tab, fromTabId, leaf.id, edge);
          return;
        }
        const view = droppedView(event);
        const placement = dropPlacement(event);
        setDrop(undefined);
        if (!view) return;
        event.preventDefault();
        actions.navFor(tab, leaf).open(view, placement);
      }}
      onMouseDownCapture={() => {
        if (!focused) actions.focus(tab, leaf.id);
      }}
      onFocusCapture={() => {
        if (!focused) actions.focus(tab, leaf.id);
      }}
      // The mouse's back button, as in a browser.
      onMouseUp={(event) => {
        if (event.button !== 3 || !goBack) return;
        event.preventDefault();
        goBack();
      }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: double-click to zoom is a mouse shortcut; the button does the same. */}
      <header
        className="pane-head"
        // Pick a pane up by its header and drop it beside another pane, in its middle to swap, or on
        // the tab bar for a tab of its own.
        draggable={movable}
        data-movable={movable || undefined}
        // While its agent works, a light sweeps along the header's foot (ADR 0043).
        data-working={info.status === "working" || info.status === "starting" || undefined}
        title={movable ? t("Drag to move this pane") : undefined}
        onDragStart={(event) => {
          if (!movable || (event.target as HTMLElement).closest("button")) {
            event.preventDefault();
            return;
          }
          draggedPane = { tabId: tab.id, paneId: leaf.id };
          event.dataTransfer.setData(PANE_TYPE, leaf.id);
          event.dataTransfer.effectAllowed = "move";
          setDragging(true);
        }}
        onDragEnd={() => {
          draggedPane = undefined;
          setDragging(false);
        }}
        onContextMenu={menu.onContextMenu(entries)}
        onDoubleClick={(event) => {
          if (multiple && !(event.target as HTMLElement).closest("button")) actions.zoom(tab, leaf.id);
        }}
      >
        {goBack && (
          <IconButton label={t("Back")} combo={backKeys} className="pane-back" onClick={goBack}>
            <BackIcon />
          </IconButton>
        )}
        {info.face ? (
          <Face {...info.face} size="small" />
        ) : (
          (titled || family) && <span className="pane-icon">{info.icon}</span>
        )}
        {titled && <span className="pane-title">{info.title}</span>}
        {family && (
          <NavContext.Provider value={nav}>
            <PlaceTabs page={leaf.view.page} />
          </NavContext.Provider>
        )}
        {info.meta && (
          <span className="pane-meta" title={info.metaTitle}>
            {info.face && <FolderIcon />}
            {info.meta}
          </span>
        )}
        {info.status && (
          <span className="pane-status" data-status={info.status}>
            <StatusMark status={info.status} />
            {(info.status === "working" || info.status === "starting") && info.since ? (
              <Elapsed since={info.since} />
            ) : info.status === "waiting" ? (
              t("question")
            ) : (
              t(STATUS_LABEL[info.status])
            )}
          </span>
        )}
        {usage && <UsageFreshness />}
        <div className="pane-actions">
          {runId !== undefined && (
            <IconButton
              label={rawOpen ? t("Hide raw engine output") : t("Raw engine output")}
              pressed={rawOpen}
              onClick={toggleRaw}
            >
              <TerminalIcon />
            </IconButton>
          )}
          <PreviewButton view={leaf.view} />
          <ForwardButton view={leaf.view} />
          {/* Splitting lives once in the tab bar, the header's right-click menu and its keys. */}
          {multiple ? (
            <IconButton
              label={zoomed ? t("Restore panes") : t("Zoom pane")}
              combo={zoomKeys}
              pressed={zoomed}
              onClick={() => actions.zoom(tab, leaf.id)}
            >
              <ZoomIcon />
            </IconButton>
          ) : null}
          <IconButton label={t("Close pane")} combo={closeKeys} onClick={() => actions.close(tab, leaf.id)}>
            <CloseIcon />
          </IconButton>
        </div>
      </header>
      <div
        className="pane-body"
        ref={bodyRef}
        onScrollCapture={(event) => {
          const target = event.target as HTMLElement;
          if (target.classList.contains("pane-scroll")) noteScroll(leaf.id, target.scrollTop);
        }}
      >
        <NavContext.Provider value={nav}>
          <PaneFocusContext.Provider value={focused}>
            <PaneBackContext.Provider value={registerBack}>
              <PaneHeadBackContext.Provider value={bare ? goBack : undefined}>
                {/* A view that fails shows its error here, with the way back and ✕ a bare page's head held. */}
                <PaneError key={viewKey} onBack={goBack} onClose={() => actions.close(tab, leaf.id)}>
                  <PaneBody view={leaf.view} rawOpen={rawOpen} onToggleRaw={toggleRaw} />
                </PaneError>
              </PaneHeadBackContext.Provider>
            </PaneBackContext.Provider>
          </PaneFocusContext.Provider>
        </NavContext.Provider>
      </div>
      {drop && <div className="drop-zone" data-place={drop} aria-hidden="true" />}
      {paneDrop && <div className="pane-drop" data-edge={paneDrop} aria-hidden="true" />}
    </section>
  );
}

/** A draggable (and arrow-key adjustable) border between the two sides of a split. */
function Divider({
  dir,
  ratio,
  onChange,
}: {
  dir: "row" | "column";
  ratio: number;
  onChange: (ratio: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    // A focusable separator is the ARIA splitter pattern; <hr> cannot take focus or be dragged.
    // biome-ignore lint/a11y/useSemanticElements: see above.
    <div
      ref={ref}
      className="divider"
      data-dir={dir}
      role="separator"
      tabIndex={0}
      aria-orientation={dir === "row" ? "vertical" : "horizontal"}
      aria-valuemin={10}
      aria-valuemax={90}
      aria-valuenow={Math.round(ratio * 100)}
      aria-label={t("Resize panes")}
      onPointerDown={(event) => {
        const parent = ref.current?.parentElement;
        if (!parent) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const box = parent.getBoundingClientRect();
        const move = (e: PointerEvent) =>
          onChange(dir === "row" ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height);
        const target = event.currentTarget;
        const up = () => {
          target.removeEventListener("pointermove", move);
          target.removeEventListener("pointerup", up);
        };
        target.addEventListener("pointermove", move);
        target.addEventListener("pointerup", up);
      }}
      onKeyDown={(event) => {
        const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -0.05 : 0.05;
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          onChange(ratio + step);
        }
      }}
    />
  );
}

function PaneTree({
  node,
  path,
  tab,
  actions,
  single,
}: {
  node: PaneNode;
  path: SplitPath;
  tab: LayoutTab;
  actions: PaneActions;
  single: boolean;
}) {
  if (node.kind === "pane") return <Pane tab={tab} leaf={node} actions={actions} single={single} />;
  return (
    <div className="split" data-dir={node.dir}>
      <div className="split-side" style={{ flexGrow: node.ratio }}>
        <PaneTree node={node.a} path={[...path, "a"]} tab={tab} actions={actions} single={false} />
      </div>
      <Divider dir={node.dir} ratio={node.ratio} onChange={(ratio) => actions.resize(tab, path, ratio)} />
      <div className="split-side" style={{ flexGrow: 1 - node.ratio }}>
        <PaneTree node={node.b} path={[...path, "b"]} tab={tab} actions={actions} single={false} />
      </div>
    </div>
  );
}

/** On a phone a split tab shows one pane; a chip per pane switches to another (ADR 0039). */
function PaneSwitcher({
  tab,
  panes,
  current,
  actions,
}: {
  tab: LayoutTab;
  panes: readonly PaneLeaf[];
  current: string;
  actions: PaneActions;
}) {
  const { workspace } = useStore();
  return (
    <nav className="pane-switcher" aria-label={t("Panes in this tab")}>
      {panes.map((leaf) => {
        const info = describeView(leaf.view, workspace);
        return (
          <button
            key={leaf.id}
            type="button"
            className="pane-switcher-item"
            aria-pressed={leaf.id === current}
            onClick={() => actions.focus(tab, leaf.id)}
          >
            {info.icon}
            <span>{info.title}</span>
          </button>
        );
      })}
    </nav>
  );
}

/** The focused tab's panes. A zoomed pane, or a narrow window, shows one pane at a time. */
export function TabBody({ tab, actions, narrow }: { tab: LayoutTab; actions: PaneActions; narrow: boolean }) {
  const all = leaves(tab.root);
  const solo =
    all.find((leaf) => leaf.id === tab.zoomed) ?? (narrow ? all.find((l) => l.id === tab.focus) : undefined);
  return (
    <div className="tab-body">
      {solo && narrow && !tab.zoomed && all.length > 1 && (
        <PaneSwitcher tab={tab} panes={all} current={solo.id} actions={actions} />
      )}
      {solo ? (
        <Pane tab={tab} leaf={solo} actions={actions} single={all.length === 1 || !narrow} solo />
      ) : (
        <PaneTree node={tab.root} path={[]} tab={tab} actions={actions} single={all.length === 1} />
      )}
    </div>
  );
}

/** Another window of the app a tab can be moved to, named after the tab it shows. */
export interface OtherWindow {
  label: string;
  /** The window Vidar opened with, not one a tab was torn off into. */
  main: boolean;
  title: string;
}

/** Which half of a tab the pointer is over: a tab dropped there lands before or after it. */
function dropSide(event: React.DragEvent<HTMLElement>): "before" | "after" {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientX < box.left + box.width / 2 ? "before" : "after";
}

/** Whether a drag ended outside this window, where a tab torn off the bar opens a window of its own. */
function outsideWindow(event: React.DragEvent): boolean {
  const { screenX: x, screenY: y } = event;
  // Some engines report 0, 0 for a drop they did not see; that is no place to open a window.
  if (x === 0 && y === 0) return false;
  return (
    x < window.screenX ||
    y < window.screenY ||
    x > window.screenX + window.outerWidth ||
    y > window.screenY + window.outerHeight
  );
}

export function TabBar({
  tabs,
  activeId,
  onSelect,
  onClose,
  onCloseOthers,
  onNew,
  onMove,
  panes,
  onPanes,
  onSidebar,
  waiting,
  panel,
  onPaneOut,
  onPin,
  onNewWindow,
  windows = [],
  onToWindow,
  onDragOut,
}: {
  /** A pane of the active tab dragged onto the bar: it moves into a tab of its own. */
  onPaneOut?: (paneId: string) => void;
  /** The tabs this window shows, pinned ones first. */
  tabs: readonly LayoutTab[];
  activeId: string;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onCloseOthers: (tabId: string) => void;
  /** Opens a new tab, on the start screen or showing a view dropped on the tab bar. */
  onNew: (view?: PaneView) => void;
  /**
   * Moves a tab onto another tab's place, or to the end of the bar (no target). The tab may come from
   * another window of the app; it then moves into this one.
   */
  onMove: (tabId: string, target?: { tabId: string; side: "before" | "after" }) => void;
  /** How many panes the active tab shows; the 1/2 toggle splits the focused pane or closes the other. */
  panes: number;
  onPanes: (count: 1 | 2) => void;
  /** Cycles the sidebar (full, icons only, hidden); on a phone it opens the drawer. */
  onSidebar: () => void;
  /** What waits for you, counted on the sidebar's button while the sidebar's own count is out of sight. */
  waiting: number;
  /** The right panel: whether it shows something, whether there is anything to show, and the toggle. */
  panel: { open: boolean; some: boolean; onToggle: () => void };
  onPin: (tabId: string, pinned: boolean) => void;
  /** Tears a tab off into a window of its own, near a screen point; absent where there is no such window. */
  onNewWindow?: (tabId: string, at?: { x: number; y: number }) => void;
  /** The app's other windows, for "Move to window". */
  windows?: readonly OtherWindow[];
  onToWindow?: (tabId: string, label: string) => void;
  /**
   * A tab dragged off the bar and dropped where nothing in this window took it, at a screen point;
   * `outside` says whether the drag event puts that point outside this window.
   */
  onDragOut?: (tabId: string, at: { x: number; y: number }, outside: boolean) => void;
}) {
  const { workspace } = useStore();
  const seen = useSeen();
  const menu = useMenu();
  const [dropping, setDropping] = useState(false);
  /** Where a dragged tab would land: before or after a tab, by the half of it under the pointer. */
  const [dropOn, setDropOn] = useState<{ tabId: string; side: "before" | "after" }>();
  const [lookOpen, setLookOpen] = useState(false);
  const closeLook = useCallback(() => setLookOpen(false), []);
  const newTabKeys = useShortcut("new-tab");
  const sidebarKeys = useShortcut("sidebar");
  const panelKeys = useShortcut("right-panel");
  // A window's only tab stays: tearing it off would leave an empty window behind.
  const tearOff = tabs.length > 1 ? onNewWindow : undefined;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dropping a conversation here and double-clicking are mouse shortcuts for "New tab".
    <div
      className="tabbar"
      data-window={IN_TAURI ? "true" : undefined}
      data-dropping={dropping ? "true" : undefined}
      // Empty space drags the window, and a double click there maximizes it (Tauri handles both).
      data-tauri-drag-region
      onDoubleClick={(event) => {
        // In the window a double click on the strip maximizes, as Windows does; in a browser it opens a tab.
        if (IN_TAURI) return;
        const target = event.target as HTMLElement;
        if (target === event.currentTarget || target.classList.contains("tabs")) onNew();
      }}
      onDragOver={(event) => {
        // A conversation dragged here opens in a new tab; a pane dragged here moves into one; a tab of
        // another window moves into this one.
        const tab = carriesTab(event);
        if (!carriesView(event) && !(carriesPane(event) && onPaneOut) && !tab) return;
        event.preventDefault();
        if (tab) {
          event.dataTransfer.dropEffect = "move";
          // A tab of this window over the empty bar goes to its end; no frame for that.
          if (draggedTab !== undefined) return;
        }
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        setDropping(false);
        if (carriesTab(event)) {
          const tabId = event.dataTransfer.getData(TAB_TYPE);
          if (!tabId) return;
          event.preventDefault();
          onMove(tabId);
          return;
        }
        if (carriesPane(event)) {
          const from = paneBeingDragged();
          if (!from || !onPaneOut) return;
          event.preventDefault();
          onPaneOut(from.paneId);
          return;
        }
        const view = droppedView(event);
        if (!view) return;
        event.preventDefault();
        onNew(view);
      }}
    >
      <IconButton label={t("Sidebar")} combo={sidebarKeys} className="tabbar-sidebar" onClick={onSidebar}>
        <SidebarIcon />
        {waiting > 0 && (
          <span className="tabbar-badge num">
            {waiting}
            <span className="visually-hidden"> {t("waiting for you")}</span>
          </span>
        )}
      </IconButton>
      <div className="tabs" role="tablist" aria-label={t("Tabs")} data-tauri-drag-region>
        {tabs.map((tab) => {
          const focused = leaves(tab.root).find((leaf) => leaf.id === tab.focus) ?? leaves(tab.root)[0];
          const info = focused ? describeView(focused.view, workspace) : { title: t("Tab"), icon: null };
          const state = tabState(tab, workspace, seen);
          const count = leaves(tab.root).length;
          const active = tab.id === activeId;
          const pinned = tab.pinned === true;
          const entries: MenuEntry[] = [
            pinned
              ? { label: t("Unpin tab"), icon: <PinIcon />, run: () => onPin(tab.id, false) }
              : { label: t("Pin tab"), icon: <PinIcon />, run: () => onPin(tab.id, true) },
            ...(tearOff
              ? [{ label: t("Move to new window"), icon: <NewWindowIcon />, run: () => tearOff(tab.id) }]
              : []),
            ...(onToWindow
              ? windows.map((win) => ({
                  label: win.main
                    ? t("Move to the main window")
                    : t("Move to the window with {title}", { title: win.title }),
                  icon: <NewWindowIcon />,
                  run: () => onToWindow(tab.id, win.label),
                }))
              : []),
            null,
            { label: t("New tab"), icon: <PlusIcon />, combo: newTabKeys, run: () => onNew() },
            null,
            { label: t("Close tab"), icon: <CloseIcon />, run: () => onClose(tab.id) },
            ...(tabs.some((other) => other.id !== tab.id && !other.pinned)
              ? [{ label: t("Close other tabs"), icon: <CloseIcon />, run: () => onCloseOthers(tab.id) }]
              : []),
          ];
          return (
            <div
              key={tab.id}
              role="tab"
              tabIndex={active ? 0 : -1}
              aria-selected={active}
              aria-label={pinned ? t("{title} (pinned)", { title: info.title }) : undefined}
              className="tab"
              data-pinned={pinned || undefined}
              data-drop-on={dropOn?.tabId === tab.id ? dropOn.side : undefined}
              title={info.title}
              draggable
              onDragStart={(event) => {
                draggedTab = tab.id;
                event.dataTransfer.setData(TAB_TYPE, tab.id);
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={(event) => {
                draggedTab = undefined;
                setDropOn(undefined);
                // Dropped where nothing took it: over another window of the app it moves there, elsewhere
                // outside this window it gets a window of its own (the app decides, `onDragOut`).
                if (onDragOut && event.dataTransfer.dropEffect === "none")
                  onDragOut(tab.id, { x: event.screenX, y: event.screenY }, outsideWindow(event));
              }}
              onDragOver={(event) => {
                if (!carriesTab(event)) return;
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = "move";
                if (draggedTab !== tab.id) setDropOn({ tabId: tab.id, side: dropSide(event) });
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOn(undefined);
              }}
              onDrop={(event) => {
                if (!carriesTab(event)) return;
                event.preventDefault();
                event.stopPropagation();
                setDropOn(undefined);
                setDropping(false);
                const tabId = event.dataTransfer.getData(TAB_TYPE);
                if (tabId && tabId !== tab.id) onMove(tabId, { tabId: tab.id, side: dropSide(event) });
              }}
              onClick={() => onSelect(tab.id)}
              onAuxClick={(event) => {
                // A middle click closes a tab, as in a browser; a pinned tab is closed only on purpose.
                if (event.button === 1 && !pinned) onClose(tab.id);
              }}
              onContextMenu={menu.onContextMenu(entries)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") onSelect(tab.id);
              }}
            >
              <span className="tab-icon">{state ? <StateGlyph state={state} /> : info.icon}</span>
              {!pinned && <span className="tab-title">{info.title}</span>}
              {count > 1 && !pinned && <span className="tab-count">{count}</span>}
              {!pinned && (
                <button
                  type="button"
                  className="tab-close"
                  aria-label={t("Close tab {title}", { title: info.title })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(tab.id);
                  }}
                >
                  <CloseIcon />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <IconButton label={t("New tab")} combo={newTabKeys} className="tabbar-new" onClick={() => onNew()}>
        <PlusIcon />
      </IconButton>
      <div className="tabbar-actions">
        <fieldset className="pane-count" aria-label={t("Panes")}>
          <button
            type="button"
            aria-pressed={panes === 1}
            title={t("One chat")}
            aria-label={t("One chat")}
            onClick={() => onPanes(1)}
          >
            <i />
          </button>
          <button
            type="button"
            aria-pressed={panes > 1}
            title={t("Two chats")}
            aria-label={t("Two chats")}
            onClick={() => onPanes(2)}
          >
            <i />
            <i />
          </button>
        </fieldset>
        <span className="tabbar-look" data-look-trigger>
          <IconButton label={t("Look")} pressed={lookOpen} onClick={() => setLookOpen((open) => !open)}>
            <AppearanceIcon />
          </IconButton>
        </span>
        <IconButton
          label={
            panel.some || panel.open ? t("Right panel") : t("Right panel: nothing is open beside this page")
          }
          combo={panelKeys}
          pressed={panel.open}
          disabled={!panel.some && !panel.open}
          className="tabbar-panel"
          onClick={panel.onToggle}
        >
          <RightPanelIcon />
        </IconButton>
      </div>
      {lookOpen && <LookPopover onClose={closeLook} />}
      <WindowControls />
    </div>
  );
}

const CONNECTION_LABEL: Record<Connection["state"], string> = {
  connecting: msg("Connecting"),
  connected: msg("Connected"),
  retrying: msg("Reconnecting"),
  incompatible: msg("Version mismatch"),
};

/**
 * The bottom line, quiet unless something needs a look: the connection (the version in its tooltip), how
 * many agents work and how many things wait for you (a click opens Home) only while there are some, today's
 * spend, plan quotas and the status widget on the left; the app's version (and a downloaded update) and the
 * command palette's key on the right.
 */
export function StatusBar({ onOpenHome, onOpenSpend }: { onOpenHome: () => void; onOpenSpend: () => void }) {
  const { connection, workspace } = useStore();
  const appVersion = useAppVersion();
  const update = useUpdate();
  const restartToUpdate = useRestartToUpdate();
  const paletteKeys = useShortcut("palette");
  const waiting = useWaitingCount();
  const working =
    (workspace?.runs ?? []).filter((run) => run.status === "starting" || run.status === "working").length +
    (workspace?.chats ?? []).filter((chat) => chat.status === "working").length;
  const budgets = workspace?.budgets ?? [];
  const budgetState = budgets.some((b) => b.state === "reached")
    ? "reached"
    : budgets.some((b) => b.state === "warning")
      ? "warning"
      : undefined;
  const spend = workspace?.spendToday;
  const widget = workspace?.statusWidget;
  const now = Date.now();
  const plan = mostUrgent(workspace?.accounts ?? [], now);
  // Before the first run "…"; a failed run keeps the last good line beside its error.
  const widgetText =
    widget && (widget.text === undefined ? (widget.error ? undefined : "…") : widget.text || t("No output"));
  return (
    <footer className="statusbar">
      <span
        className="status-item status-connection"
        data-state={connection.state}
        title={
          connection.state === "connected"
            ? `${t(CONNECTION_LABEL.connected)} · Vidar v${connection.status.serviceVersion}`
            : undefined
        }
      >
        <span className="state-dot" data-state={connection.state} />
        {t(CONNECTION_LABEL[connection.state])}
      </span>
      {(working > 0 || waiting > 0) && (
        <button type="button" className="status-item status-button" onClick={onOpenHome}>
          {working > 0 && (
            <>
              <StatusMark status="working" /> {t("{count} working", { count: working })}
            </>
          )}
          {working > 0 && waiting > 0 && " · "}
          {waiting > 0 && (
            <>
              <StatusMark status="waiting" /> {t("{count} need you", { count: waiting })}
            </>
          )}
        </button>
      )}
      <button
        type="button"
        className="status-item status-button"
        data-budget={budgetState}
        title={t("Today's spend: billed, and estimated at API prices")}
        onClick={onOpenSpend}
      >
        <SpendIcon />{" "}
        {t("{billed} · ≈{estimated} today", {
          billed: money(spend?.billedUsd ?? 0),
          estimated: money(spend?.estimatedUsd ?? 0),
        })}
        {budgetState && ` · ${budgetState === "reached" ? t("budget reached") : t("budget over 80%")}`}
      </button>
      {plan && (
        <button
          type="button"
          className="status-item status-button"
          data-risk={plan.forecast.risk}
          title={t("The plan limit closest to running out; open Usage for all of them")}
          onClick={onOpenSpend}
        >
          {urgentLine(plan.account, plan.forecast, now)}
        </button>
      )}
      {widget && (
        <span
          className="status-item status-widget"
          data-state={widget.error ? "error" : undefined}
          title={`${widget.command}${widget.error ? `\n${widget.error}` : ""}${widget.at ? `\n${t("At {time}", { time: new Date(widget.at).toLocaleTimeString(locale()) })}` : ""}`}
        >
          <TerminalIcon />
          {widgetText && <span className="status-widget-text">{widgetText}</span>}
          {widget.error && <span className="status-widget-error">{widget.error}</span>}
        </span>
      )}
      <span className="status-spacer" />
      {appVersion && (
        <button
          type="button"
          className="status-item status-button status-version"
          data-update={update.phase === "ready" ? "ready" : update.phase === "failed" ? "failed" : undefined}
          disabled={update.phase === "installing"}
          title={`${t("App v{version}", { version: appVersion })} · ${UPDATES_ENABLED ? updateLine(update) : t("A development build; it does not update itself")}`}
          onClick={
            !UPDATES_ENABLED
              ? undefined
              : update.phase === "ready"
                ? restartToUpdate
                : () => void checkForUpdate()
          }
        >
          {versionLabel(appVersion, update)}
        </button>
      )}
      <span className="status-item status-hints">
        <Keys combo={paletteKeys} /> {t("Commands")}
      </span>
    </footer>
  );
}

/** What the last look for a newer release found (ADR 0044): the status bar version's tooltip. */
function updateLine(update: UpdateState): string {
  switch (update.phase) {
    case "idle":
      return t("Not checked yet");
    case "checking":
      return t("Checking for updates…");
    case "current":
      return t("Up to date · checked at {time}", { time: formatClock(new Date(update.checkedAt)) });
    case "downloading":
      return t("Downloading {version}…", { version: update.version });
    case "ready":
      return t("{version} is ready to install", { version: update.version });
    case "installing":
      return t("Installing {version}…", { version: update.version });
    case "failed":
      return t("Could not check: {error}", { error: update.error });
  }
}

/** The status bar's version button says the update's state; a click takes its next step (check, or restart). */
function versionLabel(version: string, update: UpdateState): string {
  switch (update.phase) {
    case "checking":
      return t("Checking for updates…");
    case "downloading":
      return t("Downloading {version}…", { version: update.version });
    case "ready":
      return t("{version} ready · Restart", { version: update.version });
    case "installing":
      return t("Installing {version}…", { version: update.version });
    case "failed":
      return t("v{version} · update failed", { version });
    default:
      return `v${version}`;
  }
}
