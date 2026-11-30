/**
 * The workspace: a tab bar, the focused tab's tree of panes, and a status bar, after Tern's window.
 * Layout changes go through `Workspace` callbacks; the shell owns the state and the keys.
 */
import type { LayoutTab, PaneLeaf, PaneNode, PaneView, RunStatus, WorkspaceState } from "@cockpit/protocol";
import { isBusy } from "@cockpit/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccountsPage } from "./AccountsPage.tsx";
import { AgentCanvas } from "./AgentCanvas.tsx";
import { AppearancePage } from "./AppearancePage.tsx";
import { ArtifactsPage } from "./Artifacts.tsx";
import { BoardPage } from "./BoardPage.tsx";
import { BotsPage } from "./BotsPage.tsx";
import { ChatPane, ForwardButton, NewConversation } from "./Conversations.tsx";
import { DevicesPage } from "./DevicesPage.tsx";
import { DocPane } from "./DocView.tsx";
import { docFolder, docName } from "./docPath.ts";
import { FieldPage } from "./FieldPage.tsx";
import { GatewaysPage } from "./GatewaysPage.tsx";
import { GitClient } from "./GitClient.tsx";
import { InboxPage } from "./InboxPage.tsx";
import {
  AgentIcon,
  AppearanceIcon,
  ArtifactIcon,
  AutopilotIcon,
  BoardIcon,
  BotIcon,
  ChatIcon,
  ChipIcon,
  CloseIcon,
  CodeIcon,
  DocIcon,
  FieldIcon,
  FolderIcon,
  GatewayIcon,
  InboxIcon,
  JiraIcon,
  KeyIcon,
  NewTabIcon,
  NotebookIcon,
  OperationsIcon,
  OverviewIcon,
  PlusIcon,
  RemoteIcon,
  RunsIcon,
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
import { type DropEdge, leaves, type SplitPath } from "./layout.ts";
import { MemoryPage } from "./MemoryPage.tsx";
import { carriesView, droppedView, type MenuEntry, useMenu } from "./menu.tsx";
import { NotebookPage } from "./NotebookPage.tsx";
import { type Nav, NavContext, type Placement } from "./nav.tsx";
import { OperationsPage } from "./OperationsPage.tsx";
import { Overview } from "./Overview.tsx";
import { PaneError } from "./PaneError.tsx";
import { ProjectsPage } from "./ProjectsPage.tsx";
import { quotaDetail, quotaSummary } from "./quota.ts";
import { RemotePage } from "./RemotePage.tsx";
import { RunsPage } from "./RunsPage.tsx";
import { RunView } from "./RunView.tsx";
import { SchedulesPage } from "./SchedulesPage.tsx";
import { SettingsFrame, type SettingsPage } from "./Settings.tsx";
import { money, SpendPage } from "./SpendPage.tsx";
import { IN_TAURI, useShortcut } from "./shortcuts.ts";
import { type Connection, useStore } from "./store.tsx";
import { TaskPage } from "./TaskPage.tsx";
import { TeamPage } from "./TeamPage.tsx";
import {
  ENGINE_LABEL,
  folderLabel,
  formatCost,
  formatTokens,
  needsYou,
  runPlace,
  STATUS_LABEL,
  StatusMark,
  TASK_STATUS_LABEL,
} from "./ui.tsx";
import { WindowControls } from "./WindowControls.tsx";
import { FlowButton } from "./WorkflowPanel.tsx";
import { WorkspaceSettings } from "./WorkspaceSettings.tsx";

/** How a pane presents itself in its header and in the tab bar. */
export interface ViewInfo {
  title: string;
  icon: ReactNode;
  status?: RunStatus;
  meta?: string;
}

export function describeView(view: PaneView, workspace: WorkspaceState | undefined): ViewInfo {
  switch (view.page) {
    case "new":
      return { title: "New conversation", icon: <SparkIcon /> };
    case "chat": {
      const chat = workspace?.chats.find((c) => c.id === view.chatId);
      if (!chat) return { title: "Chat", icon: <ChatIcon /> };
      return {
        title: chat.title,
        icon: <ChatIcon />,
        status: chat.status === "idle" ? undefined : chat.status,
        meta: `${folderLabel(chat.cwd, workspace?.homeDir)} · ${chat.model} · ${formatTokens(chat.inputTokens + chat.outputTokens)} tokens · ${formatCost(chat)}`,
      };
    }
    case "run": {
      const run = workspace?.runs.find((r) => r.id === view.runId);
      if (!run) return { title: "Run", icon: <RunsIcon /> };
      return {
        title: run.title,
        icon: <RunsIcon />,
        status: run.status,
        meta: `${runPlace(run, workspace)} · ${ENGINE_LABEL[run.engine]}${run.model ? ` · ${run.model}` : ""} · ${formatTokens(run.inputTokens + run.outputTokens)} tokens · ${formatCost(run)}`,
      };
    }
    case "overview":
      return { title: "Overview", icon: <OverviewIcon /> };
    case "runs":
      return { title: "Runs", icon: <RunsIcon /> };
    case "projects":
      return { title: "Projects", icon: <FolderIcon /> };
    case "accounts":
      return { title: "Accounts", icon: <KeyIcon /> };
    case "spend":
      return { title: "Spend", icon: <SpendIcon /> };
    case "schedules":
      return { title: "Schedules", icon: <AutopilotIcon /> };
    case "gateways":
      return { title: "Telegram & WhatsApp", icon: <GatewayIcon /> };
    case "jira":
      return { title: "Jira", icon: <JiraIcon /> };
    case "board":
      return { title: "Board", icon: <BoardIcon /> };
    case "inbox":
      return { title: "Inbox", icon: <InboxIcon /> };
    case "notebook":
      return { title: "Notebook", icon: <NotebookIcon /> };
    case "artifacts":
      return { title: "Artifacts", icon: <ArtifactIcon /> };
    case "memory":
      return { title: "Memory", icon: <DocIcon /> };
    case "remote":
      return { title: "Remote access", icon: <RemoteIcon /> };
    case "team":
      return { title: "Team", icon: <TeamIcon /> };
    case "appearance":
      return { title: "Appearance", icon: <AppearanceIcon /> };
    case "devices":
      return { title: "Devices", icon: <ChipIcon /> };
    case "agents":
      return { title: "Agents", icon: <AgentIcon /> };
    case "bots": {
      const bot = view.botId ? workspace?.bots.find((b) => b.id === view.botId) : undefined;
      return bot
        ? { title: bot.name, icon: <BotIcon />, meta: `@${bot.handle} · ${bot.state}` }
        : { title: "Bots", icon: <BotIcon /> };
    }
    case "operations": {
      const ringing = workspace?.reach.escalations.filter((e) => e.step !== "notified").length ?? 0;
      return {
        title: "Operations",
        icon: <OperationsIcon />,
        ...(ringing > 0 ? { meta: `${ringing} escalating` } : {}),
      };
    }
    case "field": {
      const open = workspace?.field.incidents.filter((i) => i.status !== "resolved").length ?? 0;
      return {
        title: "Field",
        icon: <FieldIcon />,
        ...(open > 0 ? { meta: `${open} open incident${open === 1 ? "" : "s"}` } : {}),
      };
    }
    case "workspace":
      return { title: "Workspace", icon: <SplitRightIcon /> };
    case "task": {
      const task = workspace?.tasks.find((t) => t.task.id === view.taskId);
      const run = task?.runs[0];
      return {
        title: task?.task.title ?? "Task",
        icon: <BoardIcon />,
        ...(run && isBusy(run.status) ? { status: run.status } : {}),
        ...(task
          ? { meta: `${ENGINE_LABEL[task.task.engine]} · ${TASK_STATUS_LABEL[task.task.status]}` }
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
        title: `Git: ${project?.name ?? "project"}`,
        icon: <CodeIcon />,
        ...(project ? { meta: folderLabel(project.path, workspace?.homeDir) } : {}),
      };
    }
  }
}

/** The loudest state among a tab's panes: one waiting on you beats one working. */
function tabStatus(tab: LayoutTab, workspace: WorkspaceState | undefined): RunStatus | undefined {
  let status: RunStatus | undefined;
  for (const leaf of leaves(tab.root)) {
    const own = describeView(leaf.view, workspace).status;
    if (own === "waiting") return "waiting";
    if (own === "working" || own === "starting") status = "working";
  }
  return status;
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
    ) : page === "gateways" ? (
      <GatewaysPage />
    ) : page === "jira" ? (
      <JiraPage />
    ) : page === "schedules" ? (
      <SchedulesPage />
    ) : page === "projects" ? (
      <ProjectsPage />
    ) : page === "spend" ? (
      <SpendPage />
    ) : page === "remote" ? (
      <RemotePage />
    ) : page === "workspace" ? (
      <WorkspaceSettings />
    ) : page === "appearance" ? (
      <AppearancePage />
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
    case "gateways":
    case "jira":
    case "schedules":
    case "projects":
    case "spend":
    case "remote":
    case "team":
    case "workspace":
    case "appearance":
      return <SettingsBody page={view.page} />;
    case "new":
      return <NewConversation />;
    case "chat":
      return <ChatPane chatId={view.chatId} />;
    case "run":
      return <RunPane runId={view.runId} rawOpen={rawOpen} onToggleRaw={onToggleRaw} />;
    case "overview":
      return (
        <Page>
          <Overview />
        </Page>
      );
    case "runs":
      return (
        <Page>
          <RunsPage />
        </Page>
      );
    case "board":
      return (
        <Page>
          <BoardPage />
        </Page>
      );
    case "notebook":
      // A full-height app of its own, like the Git client: its list and editor scroll by themselves.
      return <NotebookPage />;
    case "agents":
      // A full-height canvas with its own inspector, like the notebook.
      return <AgentCanvas />;
    case "bots":
      return (
        <Page>
          <BotsPage botId={view.botId} />
        </Page>
      );
    case "operations":
      return (
        <Page>
          <OperationsPage reportId={view.reportId} />
        </Page>
      );
    case "field":
      return (
        <Page>
          <FieldPage incidentId={view.incidentId} tab={view.tab} />
        </Page>
      );
    case "memory":
      return (
        <Page>
          <MemoryPage />
        </Page>
      );
    case "artifacts":
      return (
        <Page>
          <ArtifactsPage />
        </Page>
      );
    case "inbox":
      return (
        <Page>
          <InboxPage />
        </Page>
      );
    case "devices":
      return (
        <Page>
          <DevicesPage />
        </Page>
      );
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
}

/** The drag type of a pane picked up by its header; its id travels in `draggedPane` (see below). */
export const PANE_TYPE = "application/x-cockpit-pane";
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

function Pane({
  tab,
  leaf,
  actions,
  single,
}: {
  tab: LayoutTab;
  leaf: PaneLeaf;
  actions: PaneActions;
  /** The only pane on screen: no focus ring, no close-into-sibling. */
  single: boolean;
}) {
  const { workspace } = useStore();
  const info = describeView(leaf.view, workspace);
  const focused = tab.focus === leaf.id;
  const zoomed = tab.zoomed === leaf.id;
  const ref = useRef<HTMLElement>(null);
  const viewKey = JSON.stringify(leaf.view);
  const menu = useMenu();
  const [drop, setDrop] = useState<Exclude<Placement, "tab">>();
  /** Where a pane dragged over this one would land. */
  const [paneDrop, setPaneDrop] = useState<DropEdge>();
  const [dragging, setDragging] = useState(false);
  const multiple = !single || zoomed;
  // A pane is moved by its header among the panes of its tab; a lone or zoomed pane has nowhere to go.
  const movable = !single && !zoomed;
  // Which run's raw output is open: switching the pane to another run closes it.
  const [rawRunId, setRawRunId] = useState<string>();
  const runId = leaf.view.page === "run" ? leaf.view.runId : undefined;
  const rawOpen = runId !== undefined && rawRunId === runId;
  const toggleRaw = () => setRawRunId(rawOpen ? undefined : runId);

  const closeKeys = useShortcut("close-pane");
  const zoomKeys = useShortcut("zoom");
  const splitRightKeys = useShortcut("split-right");
  const splitDownKeys = useShortcut("split-down");
  const entries: MenuEntry[] = [
    {
      label: "Split right",
      icon: <SplitRightIcon />,
      combo: "mod+d",
      run: () => actions.split(tab, leaf.id, "row"),
    },
    {
      label: "Split down",
      icon: <SplitDownIcon />,
      combo: "mod+shift+d",
      run: () => actions.split(tab, leaf.id, "column"),
    },
    ...(multiple
      ? [
          {
            label: zoomed ? "Restore panes" : "Zoom pane",
            icon: <ZoomIcon />,
            combo: zoomKeys,
            run: () => actions.zoom(tab, leaf.id),
          },
          { label: "Move to new tab", icon: <NewTabIcon />, run: () => actions.toTab(tab, leaf.id) },
        ]
      : []),
    null,
    { label: "Close pane", icon: <CloseIcon />, combo: closeKeys, run: () => actions.close(tab, leaf.id) },
  ];

  // Keys go where the focus is, like in a terminal: a pane that becomes focused (by a shortcut, a
  // split, a new view) takes the keyboard, its message box first. Panes that are not focused never do,
  // so a pane that remounts when the tree around it changes cannot steal the keyboard.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the pane shows something else.
  useEffect(() => {
    const pane = ref.current;
    if (!focused || !pane || pane.contains(document.activeElement)) return;
    if (document.activeElement?.closest("[role=dialog], .palette")) return;
    const field = pane.querySelector<HTMLElement>(".pane-body textarea:not([disabled])");
    (field ?? pane).focus({ preventScroll: true });
  }, [focused, viewKey]);

  return (
    <section
      ref={ref}
      tabIndex={-1}
      className="pane"
      data-focused={focused && !single ? "true" : undefined}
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
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: double-click to zoom is a mouse shortcut; the button does the same. */}
      <header
        className="pane-head"
        // Pick a pane up by its header and drop it beside another pane, in its middle to swap, or on
        // the tab bar for a tab of its own.
        draggable={movable}
        data-movable={movable || undefined}
        title={movable ? "Drag to move this pane" : undefined}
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
        <span className="pane-icon">{info.icon}</span>
        <span className="pane-title">{info.title}</span>
        {info.status && (
          <span className="pane-status" data-status={info.status}>
            <StatusMark status={info.status} />
            {STATUS_LABEL[info.status]}
          </span>
        )}
        {info.meta && <span className="pane-meta">{info.meta}</span>}
        <div className="pane-actions">
          {runId !== undefined && (
            <IconButton
              label={rawOpen ? "Hide raw engine output" : "Raw engine output"}
              pressed={rawOpen}
              onClick={toggleRaw}
            >
              <TerminalIcon />
            </IconButton>
          )}
          <FlowButton view={leaf.view} />
          <ForwardButton view={leaf.view} />
          <IconButton
            label="Split right"
            combo={splitRightKeys}
            onClick={() => actions.split(tab, leaf.id, "row")}
          >
            <SplitRightIcon />
          </IconButton>
          <IconButton
            label="Split down"
            combo={splitDownKeys}
            onClick={() => actions.split(tab, leaf.id, "column")}
          >
            <SplitDownIcon />
          </IconButton>
          {multiple ? (
            <IconButton
              label={zoomed ? "Restore panes" : "Zoom pane"}
              combo={zoomKeys}
              pressed={zoomed}
              onClick={() => actions.zoom(tab, leaf.id)}
            >
              <ZoomIcon />
            </IconButton>
          ) : null}
          <IconButton label="Close pane" combo={closeKeys} onClick={() => actions.close(tab, leaf.id)}>
            <CloseIcon />
          </IconButton>
        </div>
      </header>
      <div className="pane-body">
        <NavContext.Provider value={actions.navFor(tab, leaf)}>
          {/* A view that fails shows its error here; the rest of the window keeps working. */}
          <PaneError key={viewKey}>
            <PaneBody view={leaf.view} rawOpen={rawOpen} onToggleRaw={toggleRaw} />
          </PaneError>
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
      aria-label="Resize panes"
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

/** The focused tab's panes. A zoomed pane, or a narrow window, shows one pane at a time. */
export function TabBody({ tab, actions, narrow }: { tab: LayoutTab; actions: PaneActions; narrow: boolean }) {
  const all = leaves(tab.root);
  const solo =
    all.find((leaf) => leaf.id === tab.zoomed) ?? (narrow ? all.find((l) => l.id === tab.focus) : undefined);
  return (
    <div className="tab-body">
      {solo ? (
        <Pane tab={tab} leaf={solo} actions={actions} single={all.length === 1 || !narrow} />
      ) : (
        <PaneTree node={tab.root} path={[]} tab={tab} actions={actions} single={all.length === 1} />
      )}
    </div>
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
  onSplit,
  onPaneOut,
}: {
  /** A pane of the active tab dragged onto the bar: it moves into a tab of its own. */
  onPaneOut?: (paneId: string) => void;
  tabs: readonly LayoutTab[];
  activeId: string;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onCloseOthers: (tabId: string) => void;
  /** Opens a new tab, on the start screen or showing a view dropped on the tab bar. */
  onNew: (view?: PaneView) => void;
  onMove: (tabId: string, to: number) => void;
  onSplit: (dir: "row" | "column") => void;
}) {
  const { workspace } = useStore();
  const dragged = useRef<string | undefined>(undefined);
  const menu = useMenu();
  const [dropping, setDropping] = useState(false);
  const newTabKeys = useShortcut("new-tab");
  const splitRightKeys = useShortcut("split-right");
  const splitDownKeys = useShortcut("split-down");
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dropping a conversation here and double-clicking are mouse shortcuts for "New tab".
    <div
      className="tabbar"
      // One tab reads like Claude's window: no tab strip, the pane's own header names the conversation.
      // The desktop window keeps the strip, which is its title bar.
      data-single={tabs.length === 1 ? "true" : undefined}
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
        // A conversation dragged here opens in a new tab; a pane dragged here moves into one.
        if (!carriesView(event) && !(carriesPane(event) && onPaneOut)) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        setDropping(false);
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
      <div className="tabs" role="tablist" aria-label="Tabs" data-tauri-drag-region>
        {tabs.map((tab, index) => {
          const focused = leaves(tab.root).find((leaf) => leaf.id === tab.focus) ?? leaves(tab.root)[0];
          const info = focused ? describeView(focused.view, workspace) : { title: "Tab", icon: null };
          const status = tabStatus(tab, workspace);
          const count = leaves(tab.root).length;
          const active = tab.id === activeId;
          return (
            <div
              key={tab.id}
              role="tab"
              tabIndex={active ? 0 : -1}
              aria-selected={active}
              className="tab"
              title={info.title}
              draggable
              onDragStart={() => {
                dragged.current = tab.id;
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => {
                if (dragged.current && dragged.current !== tab.id) onMove(dragged.current, index);
                dragged.current = undefined;
              }}
              onClick={() => onSelect(tab.id)}
              onAuxClick={(event) => {
                if (event.button === 1) onClose(tab.id);
              }}
              onContextMenu={menu.onContextMenu([
                { label: "New tab", icon: <PlusIcon />, combo: newTabKeys, run: () => onNew() },
                null,
                { label: "Close tab", icon: <CloseIcon />, run: () => onClose(tab.id) },
                ...(tabs.length > 1
                  ? [{ label: "Close other tabs", icon: <CloseIcon />, run: () => onCloseOthers(tab.id) }]
                  : []),
              ])}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") onSelect(tab.id);
              }}
            >
              <span className="tab-icon">{status ? <StatusMark status={status} /> : info.icon}</span>
              <span className="tab-title">{info.title}</span>
              {count > 1 && <span className="tab-count">{count}</span>}
              <button
                type="button"
                className="tab-close"
                aria-label={`Close tab ${info.title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onClose(tab.id);
                }}
              >
                <CloseIcon />
              </button>
            </div>
          );
        })}
      </div>
      <IconButton label="New tab" combo={newTabKeys} onClick={() => onNew()}>
        <PlusIcon />
      </IconButton>
      <div className="tabbar-actions">
        <IconButton label="Split right" combo={splitRightKeys} onClick={() => onSplit("row")}>
          <SplitRightIcon />
        </IconButton>
        <IconButton label="Split down" combo={splitDownKeys} onClick={() => onSplit("column")}>
          <SplitDownIcon />
        </IconButton>
      </div>
      <WindowControls />
    </div>
  );
}

const CONNECTION_LABEL: Record<Connection["state"], string> = {
  connecting: "Connecting",
  connected: "Connected",
  retrying: "Reconnecting",
  incompatible: "Version mismatch",
};

export function StatusBar({
  tabIndex,
  tabCount,
  paneCount,
  onOpenRuns,
  onOpenSpend,
  onOpenAccounts,
}: {
  tabIndex: number;
  tabCount: number;
  paneCount: number;
  onOpenRuns: () => void;
  onOpenSpend: () => void;
  onOpenAccounts: () => void;
}) {
  const { connection, workspace } = useStore();
  const paletteKeys = useShortcut("palette");
  const splitKeys = useShortcut("split-right");
  const moveKeys = useShortcut("focus-right");
  const runs = workspace?.runs ?? [];
  const waiting = runs.filter(needsYou).length;
  const working = runs.filter((r) => isBusy(r.status) && !needsYou(r)).length;
  const budgets = workspace?.budgets ?? [];
  const budgetState = budgets.some((b) => b.state === "reached")
    ? "reached"
    : budgets.some((b) => b.state === "warning")
      ? "warning"
      : undefined;
  const spend = workspace?.spendToday;
  const widget = workspace?.statusWidget;
  const now = Date.now();
  const plans = (workspace?.accounts ?? []).flatMap((account) => {
    const summary = quotaSummary(account.quota, now);
    return summary && account.quota
      ? [{ id: account.id, text: `${account.label} ${summary}`, detail: quotaDetail(account.quota, now) }]
      : [];
  });
  // Before the first run "…"; a failed run keeps the last good line beside its error.
  const widgetText =
    widget && (widget.text === undefined ? (widget.error ? undefined : "…") : widget.text || "No output");
  return (
    <footer className="statusbar">
      <span className="status-item">
        <span className="state-dot" data-state={connection.state} />
        {CONNECTION_LABEL[connection.state]}
        {connection.state === "connected" && ` · v${connection.status.serviceVersion}`}
      </span>
      <button type="button" className="status-item status-button" onClick={onOpenRuns}>
        <StatusMark status="working" /> {working} working
        {waiting > 0 && (
          <>
            {" "}
            · <StatusMark status="waiting" /> {waiting} need you
          </>
        )}
      </button>
      <button
        type="button"
        className="status-item status-button"
        data-budget={budgetState}
        title="Today's spend: billed, and estimated at API prices"
        onClick={onOpenSpend}
      >
        <SpendIcon /> {money(spend?.billedUsd ?? 0)} · ≈{money(spend?.estimatedUsd ?? 0)} today
        {budgetState && ` · ${budgetState === "reached" ? "budget reached" : "budget over 80%"}`}
      </button>
      {plans.map((plan) => (
        <button
          key={plan.id}
          type="button"
          className="status-item status-button"
          title={`${plan.detail}\nFrom the provider's last answer; ~ means stale.`}
          onClick={onOpenAccounts}
        >
          {plan.text}
        </button>
      ))}
      {widget && (
        <span
          className="status-item status-widget"
          data-state={widget.error ? "error" : undefined}
          title={`${widget.command}${widget.error ? `\n${widget.error}` : ""}${widget.at ? `\nAt ${new Date(widget.at).toLocaleTimeString()}` : ""}`}
        >
          <TerminalIcon />
          {widgetText && <span className="status-widget-text">{widgetText}</span>}
          {widget.error && <span className="status-widget-error">{widget.error}</span>}
        </span>
      )}
      <span className="status-spacer" />
      <span className="status-item">
        Tab {tabIndex + 1}/{tabCount} · {paneCount} {paneCount === 1 ? "pane" : "panes"}
      </span>
      <span className="status-item status-hints">
        <Keys combo={paletteKeys} /> Commands
        <Keys combo={splitKeys} /> Split
        <Keys combo={moveKeys} /> Move
      </span>
    </footer>
  );
}
