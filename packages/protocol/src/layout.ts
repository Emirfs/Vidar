/**
 * The workspace layout: tabs, each holding a tree of panes split right or down, each pane showing one
 * view. The service owns it (like Tern's daemon and herdr's server), so every window shows the same
 * tabs and they survive restarts. Which tab and pane a window looks at stays with that window.
 */
import { z } from "zod";

/**
 * Page kinds the simple shell removed (ADR 0045): Home took their place, so a stored layout, a layout
 * template or an old notification that names one opens Home instead of failing to load.
 */
export const REMOVED_PAGES: Readonly<Record<string, true>> = {
  overview: true,
  today: true,
  runs: true,
  inbox: true,
  operations: true,
};

/**
 * The pages the Crew page took over: the bots, the agent map and the agents' conversations. A view that names
 * one opens the Crew page on the same bot or thread.
 */
function crewView(value: { page: string; botId?: unknown; thread?: unknown }): unknown {
  if (value.page === "bots")
    return typeof value.botId === "string" ? { page: "crew", botId: value.botId } : { page: "crew" };
  if (value.page === "talk")
    return typeof value.thread === "string" ? { page: "crew", thread: value.thread } : { page: "crew" };
  return { page: "crew" };
}
const CREW_PAGES: Readonly<Record<string, true>> = { bots: true, agents: true, talk: true };

/** What one pane shows. `new` is the start screen of a conversation; the rest are pages. */
export const PaneView = z.preprocess(
  (value) =>
    typeof value === "object" && value !== null && "page" in value && typeof value.page === "string"
      ? Object.hasOwn(REMOVED_PAGES, value.page)
        ? { page: "home" }
        : Object.hasOwn(CREW_PAGES, value.page)
          ? crewView(value as { page: string })
          : value
      : value,
  z.discriminatedUnion("page", [
    z.object({ page: z.literal("new") }),
    /** Home: what waits for the owner, the day in one line and the team (ADR 0045). */
    z.object({ page: z.literal("home") }),
    z.object({ page: z.literal("chat"), chatId: z.string() }),
    z.object({ page: z.literal("run"), runId: z.string() }),
    z.object({ page: z.literal("projects") }),
    z.object({ page: z.literal("accounts") }),
    z.object({ page: z.literal("spend") }),
    z.object({ page: z.literal("schedules") }),
    z.object({ page: z.literal("gateways") }),
    z.object({ page: z.literal("board") }),
    /** The notes app on its notes (ADR 0048): `filter` is `pinned`, `todo` or `tag:<tag>`; none is all of them. */
    z.object({ page: z.literal("notebook"), filter: z.string().max(120).optional() }),
    /** Every artifact the agent made in the user's conversations, like Claude's Artifacts page. */
    z.object({ page: z.literal("artifacts") }),
    /**
     * The notes app on its memory cards (ADR 0048): `filter` is `claude-code`, a card kind, `graph` or `pool`;
     * none is every card.
     */
    z.object({ page: z.literal("memory"), filter: z.string().max(120).optional() }),
    z.object({ page: z.literal("remote") }),
    z.object({ page: z.literal("team") }),
    /** The asker's own theme, text, reading width, fonts and shortcuts. */
    z.object({ page: z.literal("appearance") }),
    /** Settings › Import: the asker's conversations from Claude brought in (ADR 0025). */
    z.object({ page: z.literal("import") }),
    /** Settings › Connections: every connection on one page, those in use first. */
    z.object({ page: z.literal("connections") }),
    /** ESP devices (ADR 0017); the owner's. */
    z.object({ page: z.literal("devices") }),
    /** One device, watched live: numbers, the wire, its bot's steps, memory and files (ADR 0035 phase 4). */
    z.object({ page: z.literal("device"), deviceId: z.string().min(1) }),
    /** One camera of a device, large; -1 is the board's own camera over MQTT (ADR 0035 phase 5). */
    z.object({
      page: z.literal("camera"),
      deviceId: z.string().min(1),
      camera: z.number().int().min(-1).max(7),
    }),
    /**
     * The crew (Ekip): the owner's bots on a map of who wrote to whom today, their conversation and their
     * goals board; `botId` opens one bot, `thread` one pair's conversation.
     */
    z.object({ page: z.literal("crew"), botId: z.string().optional(), thread: z.string().optional() }),
    /** The field (sites, incidents, maintenance); `incidentId` opens one incident, `tab` another of its tabs. */
    z.object({
      page: z.literal("field"),
      incidentId: z.string().optional(),
      tab: z.enum(["work_orders", "notices", "stock"]).optional(),
    }),
    /** The Jira board with Jira's connection settings (ADR 0019); the owner's. */
    z.object({ page: z.literal("jira") }),
    /** Settings › Mail accounts (ADR 0033); the owner's. */
    z.object({ page: z.literal("mail") }),
    /** The GitHub page: the pull request board and Vidar's GitHub App (ADR 0034); the owner's. */
    z.object({ page: z.literal("github") }),
    /** Settings › Workspace: quick actions, layouts, notifications, the status bar command. */
    z.object({ page: z.literal("workspace") }),
    z.object({ page: z.literal("task"), taskId: z.string() }),
    /** A Markdown document from the service's disk, read with `doc_read`. */
    z.object({ page: z.literal("doc"), path: z.string().min(1) }),
    /** The Git client of a saved project (owner only). */
    z.object({ page: z.literal("git"), projectId: z.string().min(1) }),
    /** Every design the user may open (ADR 0023). */
    z.object({ page: z.literal("designs") }),
    /** The parts library circuit boards take real parts from (ADR 0027, phase 5). */
    z.object({ page: z.literal("parts") }),
    /** The CAD pane: one design in SolidCraft's editor. */
    z.object({ page: z.literal("design"), designId: z.string().min(1) }),
  ]),
);
export type PaneView = z.infer<typeof PaneView>;

export interface PaneLeaf {
  kind: "pane";
  id: string;
  view: PaneView;
}

/** `row` puts `a` left of `b` (split right); `column` puts `a` above `b` (split down). */
export interface PaneSplit {
  kind: "split";
  dir: "row" | "column";
  /** Share of the space `a` takes, 0.1–0.9. */
  ratio: number;
  a: PaneNode;
  b: PaneNode;
}

export type PaneNode = PaneLeaf | PaneSplit;

export const PaneNode: z.ZodType<PaneNode> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("pane"), id: z.string().min(1), view: PaneView }),
    z.object({
      kind: z.literal("split"),
      dir: z.enum(["row", "column"]),
      ratio: z.number().min(0.1).max(0.9),
      a: PaneNode,
      b: PaneNode,
    }),
  ]),
);

export const LayoutTab = z.object({
  id: z.string().min(1),
  root: PaneNode,
  /** The pane a window focuses when it switches to this tab. */
  focus: z.string(),
  /** A pane filling the whole tab for now (Tern's zoom); the tree under it is kept. */
  zoomed: z.string().optional(),
  /**
   * A pinned tab, as in a browser: it sits left of the others, shows only its icon, comes back after a
   * restart and is left open by "Close other tabs". Pinned tabs always come first in `tabs`.
   */
  pinned: z.boolean().optional(),
});
export type LayoutTab = z.infer<typeof LayoutTab>;

/** Limits keep a runaway client from storing a layout no window can draw. */
export const MAX_TABS = 32;

export const Layout = z.object({
  tabs: z.array(LayoutTab).min(1).max(MAX_TABS),
});
export type Layout = z.infer<typeof Layout>;
