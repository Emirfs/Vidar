/**
 * Tabs and panes as plain data: every change returns a new layout, so the UI, the service copy and the
 * tests all see the same thing. The shapes live in packages/protocol (`Layout`).
 */
import type { Layout, LayoutTab, PaneLeaf, PaneNode, PaneView } from "@vidar/protocol";

export type Direction = "left" | "right" | "up" | "down";
/** Which child to follow from the root to reach a split: `a` (left/top) or `b` (right/bottom). */
export type SplitPath = readonly ("a" | "b")[];

const newId = () => crypto.randomUUID().slice(0, 8);

export const newPane = (view: PaneView): PaneLeaf => ({ kind: "pane", id: newId(), view });

export function newTab(view: PaneView = { page: "new" }): LayoutTab {
  const pane = newPane(view);
  return { id: newId(), root: pane, focus: pane.id };
}

export const defaultLayout = (): Layout => ({ tabs: [newTab()] });

/** Every pane in reading order: left before right, top before bottom. */
export function leaves(node: PaneNode): PaneLeaf[] {
  return node.kind === "pane" ? [node] : [...leaves(node.a), ...leaves(node.b)];
}

function replaceTab(layout: Layout, tabId: string, change: (tab: LayoutTab) => LayoutTab): Layout {
  return { tabs: layout.tabs.map((tab) => (tab.id === tabId ? change(tab) : tab)) };
}

function mapLeaf(node: PaneNode, paneId: string, change: (leaf: PaneLeaf) => PaneNode): PaneNode {
  if (node.kind === "pane") return node.id === paneId ? change(node) : node;
  const a = mapLeaf(node.a, paneId, change);
  const b = mapLeaf(node.b, paneId, change);
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

export function setView(layout: Layout, tabId: string, paneId: string, view: PaneView): Layout {
  return replaceTab(layout, tabId, (tab) => ({
    ...tab,
    root: mapLeaf(tab.root, paneId, (leaf) => ({ ...leaf, view })),
  }));
}

export function focusPane(layout: Layout, tabId: string, paneId: string): Layout {
  return replaceTab(layout, tabId, (tab) => (tab.focus === paneId ? tab : { ...tab, focus: paneId }));
}

/** Splits a pane in two; the new pane goes right (`row`) or below (`column`) and takes the focus. */
export function splitPane(
  layout: Layout,
  tabId: string,
  paneId: string,
  dir: "row" | "column",
  view: PaneView = { page: "new" },
): { layout: Layout; paneId: string } {
  const created = newPane(view);
  const next = replaceTab(layout, tabId, (tab) => ({
    ...tab,
    root: mapLeaf(tab.root, paneId, (leaf) => ({ kind: "split", dir, ratio: 0.5, a: leaf, b: created })),
    focus: created.id,
    zoomed: undefined,
  }));
  return { layout: next, paneId: created.id };
}

function removeLeaf(node: PaneNode, paneId: string): PaneNode | undefined {
  if (node.kind === "pane") return node.id === paneId ? undefined : node;
  const a = removeLeaf(node.a, paneId);
  const b = removeLeaf(node.b, paneId);
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

export function closeTab(layout: Layout, tabId: string): Layout {
  const tabs = layout.tabs.filter((tab) => tab.id !== tabId);
  // A workspace always has a tab to type into, like a terminal that opens a fresh shell.
  return { tabs: tabs.length > 0 ? tabs : [newTab()] };
}

/** Closes a pane; its sibling takes the space. The last pane of a tab closes the tab. */
export function closePane(layout: Layout, tabId: string, paneId: string): Layout {
  const tab = layout.tabs.find((t) => t.id === tabId);
  if (!tab) return layout;
  const root = removeLeaf(tab.root, paneId);
  if (root === undefined) return closeTab(layout, tabId);
  const order = leaves(tab.root).map((leaf) => leaf.id);
  const remaining = leaves(root).map((leaf) => leaf.id);
  // Focus moves to the pane that was before the closed one, like closing a split in an editor.
  const index = order.indexOf(paneId);
  const focus =
    tab.focus !== paneId && remaining.includes(tab.focus)
      ? tab.focus
      : (remaining[Math.max(0, index - 1)] ?? remaining[0] ?? "");
  return replaceTab(layout, tabId, () => ({
    ...tab,
    root,
    focus,
    zoomed: tab.zoomed === paneId ? undefined : tab.zoomed,
  }));
}

/** Inserts a tab after another (or at the end). The caller builds it, so it knows the new tab's id. */
export function addTab(layout: Layout, tab: LayoutTab, afterTabId?: string): Layout {
  const at = afterTabId === undefined ? -1 : layout.tabs.findIndex((t) => t.id === afterTabId);
  const tabs = [...layout.tabs];
  tabs.splice(at < 0 ? tabs.length : at + 1, 0, tab);
  return { tabs };
}

export function moveTab(layout: Layout, tabId: string, to: number): Layout {
  const from = layout.tabs.findIndex((t) => t.id === tabId);
  if (from < 0) return layout;
  const tabs = [...layout.tabs];
  const [tab] = tabs.splice(from, 1);
  if (tab) tabs.splice(Math.max(0, Math.min(to, tabs.length)), 0, tab);
  return { tabs };
}

export function toggleZoom(layout: Layout, tabId: string, paneId: string): Layout {
  return replaceTab(layout, tabId, (tab) => ({
    ...tab,
    zoomed: tab.zoomed === paneId ? undefined : paneId,
    focus: paneId,
  }));
}

export function setRatio(layout: Layout, tabId: string, path: SplitPath, ratio: number): Layout {
  const clamped = Math.min(0.9, Math.max(0.1, ratio));
  const walk = (node: PaneNode, depth: number): PaneNode => {
    if (node.kind === "pane") return node;
    if (depth === path.length) return { ...node, ratio: clamped };
    return path[depth] === "a"
      ? { ...node, a: walk(node.a, depth + 1) }
      : { ...node, b: walk(node.b, depth + 1) };
  };
  return replaceTab(layout, tabId, (tab) => ({ ...tab, root: walk(tab.root, 0) }));
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rects(node: PaneNode, box: Rect, out: Map<string, Rect>): Map<string, Rect> {
  if (node.kind === "pane") return out.set(node.id, box);
  if (node.dir === "row") {
    const w = box.w * node.ratio;
    rects(node.a, { ...box, w }, out);
    rects(node.b, { ...box, x: box.x + w, w: box.w - w }, out);
  } else {
    const h = box.h * node.ratio;
    rects(node.a, { ...box, h }, out);
    rects(node.b, { ...box, y: box.y + h, h: box.h - h }, out);
  }
  return out;
}

/**
 * The pane next to `paneId` in a direction, as the eye sees it: among the panes on that side whose
 * edge touches, the one overlapping most with the current pane. Undefined at the edge of the tab.
 */
export function neighbor(root: PaneNode, paneId: string, direction: Direction): string | undefined {
  const boxes = rects(root, { x: 0, y: 0, w: 1, h: 1 }, new Map());
  const from = boxes.get(paneId);
  if (!from) return undefined;
  const eps = 1e-6;
  let best: { id: string; overlap: number } | undefined;
  for (const [id, box] of boxes) {
    if (id === paneId) continue;
    const touches =
      (direction === "right" && Math.abs(box.x - (from.x + from.w)) < eps) ||
      (direction === "left" && Math.abs(box.x + box.w - from.x) < eps) ||
      (direction === "down" && Math.abs(box.y - (from.y + from.h)) < eps) ||
      (direction === "up" && Math.abs(box.y + box.h - from.y) < eps);
    if (!touches) continue;
    const horizontal = direction === "left" || direction === "right";
    const overlap = horizontal
      ? Math.min(from.y + from.h, box.y + box.h) - Math.max(from.y, box.y)
      : Math.min(from.x + from.w, box.x + box.w) - Math.max(from.x, box.x);
    if (overlap > eps && (best === undefined || overlap > best.overlap)) best = { id, overlap };
  }
  return best?.id;
}

/** Where a dragged pane lands on another: beside one of its edges, or in its place (the two swap). */
export type DropEdge = "left" | "right" | "top" | "bottom" | "center";

/**
 * Moves a pane by dragging it onto another pane of the same tab. On an edge it leaves its place (its
 * sibling takes the space) and splits the target there, half and half; in the centre the two panes swap
 * places. The moved pane keeps its id and view and takes the focus. Nothing changes for a pane dropped on
 * itself.
 */
export function movePane(
  layout: Layout,
  tabId: string,
  paneId: string,
  targetId: string,
  edge: DropEdge,
): Layout {
  if (paneId === targetId) return layout;
  const tab = layout.tabs.find((t) => t.id === tabId);
  const all = tab ? leaves(tab.root) : [];
  const moving = all.find((leaf) => leaf.id === paneId);
  const target = all.find((leaf) => leaf.id === targetId);
  if (!tab || !moving || !target) return layout;
  if (edge === "center") {
    const swapped = mapLeaf(
      mapLeaf(tab.root, paneId, () => ({ ...target, id: `${target.id}~` })),
      targetId,
      () => moving,
    );
    const root = mapLeaf(swapped, `${target.id}~`, () => target);
    return replaceTab(layout, tabId, () => ({ ...tab, root, focus: paneId, zoomed: undefined }));
  }
  const rest = removeLeaf(tab.root, paneId);
  if (rest === undefined) return layout;
  const dir = edge === "left" || edge === "right" ? "row" : "column";
  const first = edge === "left" || edge === "top";
  const root = mapLeaf(rest, targetId, (leaf) => ({
    kind: "split",
    dir,
    ratio: 0.5,
    a: first ? moving : leaf,
    b: first ? leaf : moving,
  }));
  return replaceTab(layout, tabId, () => ({ ...tab, root, focus: paneId, zoomed: undefined }));
}

/** Where a view is already open, so opening it again jumps there instead of showing it twice. */
export function findView(
  layout: Layout,
  matches: (view: PaneView) => boolean,
): { tabId: string; paneId: string } | undefined {
  for (const tab of layout.tabs)
    for (const leaf of leaves(tab.root)) if (matches(leaf.view)) return { tabId: tab.id, paneId: leaf.id };
  return undefined;
}

export const sameView = (a: PaneView, b: PaneView): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Panes in one direction with equal shares: `[a, b, c]` → a | (b | c) with a third, then a half. */
function evenly(nodes: PaneNode[], dir: "row" | "column"): PaneNode {
  const [first, ...rest] = nodes;
  if (!first) throw new Error("No panes to lay out.");
  if (rest.length === 0) return first;
  const ratio = Math.min(0.9, Math.max(0.1, 1 / nodes.length));
  return { kind: "split", dir, ratio, a: first, b: evenly(rest, dir) };
}

/**
 * A tab that shows the views in a grid of equal panes, filled row by row (ADR 0035 phase 4: the device
 * wall): 2 side by side, 4 as 2×2, 5 or 6 as 3 + 3, 7 to 9 as 3×3 and so on.
 */
export function gridTab(views: PaneView[]): LayoutTab {
  if (views.length === 0) return newTab();
  const columns = Math.ceil(Math.sqrt(views.length));
  const panes = views.map(newPane);
  const rows: PaneNode[] = [];
  for (let at = 0; at < panes.length; at += columns) rows.push(evenly(panes.slice(at, at + columns), "row"));
  const first = panes[0] as PaneLeaf;
  return { id: newId(), root: evenly(rows, "column"), focus: first.id };
}
