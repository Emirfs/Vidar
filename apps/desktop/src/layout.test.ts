import { expect, test } from "bun:test";
import { Layout, type PaneNode, type PaneView } from "@vidar/protocol";
import {
  addTab,
  closeOtherTabs,
  closePane,
  defaultLayout,
  gridTab,
  leaves,
  mergeTab,
  movePane,
  moveTab,
  moveTabTo,
  neighbor,
  newTab,
  pinTab,
  setRatio,
  splitPane,
  toggleZoom,
} from "./layout.ts";

const firstTab = (layout: Layout) => {
  const tab = layout.tabs[0];
  if (!tab) throw new Error("no tab");
  return tab;
};

test("splitting right then down gives three panes that arrow keys move between like on screen", () => {
  let layout = defaultLayout();
  const tab = firstTab(layout);
  const left = tab.focus;
  const right = splitPane(layout, tab.id, left, "row");
  layout = right.layout;
  const bottomRight = splitPane(layout, tab.id, right.paneId, "column");
  layout = bottomRight.layout;
  const root = firstTab(layout).root;

  expect(leaves(root).map((leaf) => leaf.id)).toEqual([left, right.paneId, bottomRight.paneId]);
  expect(firstTab(layout).focus).toBe(bottomRight.paneId);
  expect(neighbor(root, left, "right")).toBe(right.paneId); // the top-right pane is level with the cursor's top
  expect(neighbor(root, bottomRight.paneId, "left")).toBe(left);
  expect(neighbor(root, bottomRight.paneId, "up")).toBe(right.paneId);
  expect(neighbor(root, left, "left")).toBeUndefined();
  // Every layout the model produces is one the service accepts.
  expect(Layout.safeParse(layout).success).toBe(true);
});

test("closing a pane gives its space to the sibling; closing the last pane closes the tab, never the last tab", () => {
  let layout = defaultLayout();
  const tab = firstTab(layout);
  const split = splitPane(layout, tab.id, tab.focus, "row");
  layout = toggleZoom(split.layout, tab.id, split.paneId);

  layout = closePane(layout, tab.id, split.paneId);
  expect(firstTab(layout).root).toMatchObject({ kind: "pane", id: tab.focus });
  expect(firstTab(layout).focus).toBe(tab.focus);
  expect(firstTab(layout).zoomed).toBeUndefined();

  const second = newTab({ page: "devices" });
  layout = closePane(addTab(layout, second, tab.id), tab.id, tab.focus);
  expect(layout.tabs.map((t) => t.id)).toEqual([second.id]);

  const only = firstTab(layout);
  layout = closePane(layout, only.id, only.focus);
  expect(layout.tabs).toHaveLength(1);
  expect(firstTab(layout).id).not.toBe(only.id);
  expect(firstTab(layout).root).toMatchObject({ kind: "pane", view: { page: "new" } });
});

test("dragging a divider changes only that split and stays within bounds", () => {
  const start = defaultLayout();
  const tab = firstTab(start);
  const once = splitPane(start, tab.id, tab.focus, "row");
  const twice = splitPane(once.layout, tab.id, once.paneId, "column");
  const resized = setRatio(twice.layout, tab.id, ["b"], 0.99);
  const root = firstTab(resized).root;
  expect(root).toMatchObject({ kind: "split", dir: "row", ratio: 0.5, b: { dir: "column", ratio: 0.9 } });
});

test("a dragged pane lands beside a target's edge or swaps in its centre", () => {
  // Two panes side by side: A | B. Drag B onto A's top edge: B above A, one column.
  let layout = defaultLayout();
  const tab = firstTab(layout);
  const a = tab.focus;
  const split = splitPane(layout, tab.id, a, "row", { page: "board" });
  layout = split.layout;
  const b = split.paneId;
  const top = movePane(layout, tab.id, b, a, "top");
  expect(firstTab(top).root).toMatchObject({
    kind: "split",
    dir: "column",
    a: { id: b, view: { page: "board" } },
    b: { id: a },
  });
  expect(firstTab(top).focus).toBe(b);

  // The centre swaps them: B | A.
  const swapped = movePane(layout, tab.id, b, a, "center");
  expect(leaves(firstTab(swapped).root).map((leaf) => leaf.id)).toEqual([b, a]);
  expect(leaves(firstTab(swapped).root).map((leaf) => leaf.view.page)).toEqual(["board", "home"]);

  // On itself nothing changes.
  expect(movePane(layout, tab.id, b, b, "left")).toBe(layout);
});

test("a grid tab lays views out row by row in equal panes (the device wall)", () => {
  const views = (n: number) =>
    Array.from({ length: n }, (_, i): PaneView => ({ page: "device", deviceId: `fa-${i}` }));
  const shape = (node: PaneNode): unknown =>
    node.kind === "pane"
      ? (node.view as { deviceId: string }).deviceId
      : { [node.dir]: [Math.round(node.ratio * 100), shape(node.a), shape(node.b)] };
  expect(shape(gridTab(views(1)).root)).toBe("fa-0");
  expect(shape(gridTab(views(2)).root)).toEqual({ row: [50, "fa-0", "fa-1"] });
  expect(shape(gridTab(views(3)).root)).toEqual({
    column: [50, { row: [50, "fa-0", "fa-1"] }, "fa-2"],
  });
  const nine = gridTab(views(9));
  expect(leaves(nine.root)).toHaveLength(9);
  expect((shape(nine.root) as { column: unknown[] }).column[0]).toBe(33);
  expect(nine.focus).toBe(leaves(nine.root)[0]?.id);
});

const ids = (layout: Layout) => layout.tabs.map((tab) => tab.id);

test("pinned tabs stay left: pinning, moving and opening tabs never mix the two groups", () => {
  const [a, b, c, d] = [newTab(), newTab(), newTab(), newTab()];
  let layout: Layout = { tabs: [a, b, c, d] };
  layout = pinTab(layout, c.id, true);
  expect(ids(layout)).toEqual([c.id, a.id, b.id, d.id]);
  layout = pinTab(layout, d.id, true);
  expect(ids(layout)).toEqual([c.id, d.id, a.id, b.id]);
  // An unpinned tab dragged onto a pinned one stays after the pinned ones, and the other way round.
  expect(ids(moveTabTo(layout, b.id, c.id))).toEqual([c.id, d.id, b.id, a.id]);
  // Dropped on a tab's left or right half, a tab lands before or after it.
  expect(ids(moveTabTo(layout, b.id, a.id, "before"))).toEqual([c.id, d.id, b.id, a.id]);
  expect(ids(moveTabTo(layout, a.id, b.id, "after"))).toEqual([c.id, d.id, b.id, a.id]);
  expect(ids(moveTabTo(layout, a.id, b.id, "before"))).toEqual(ids(layout));
  expect(ids(moveTab(layout, c.id, 3))).toEqual([d.id, c.id, a.id, b.id]);
  // A tab opened from a pinned tab goes right after the pinned ones.
  const opened = newTab();
  expect(ids(addTab(layout, opened, c.id))).toEqual([c.id, d.id, opened.id, a.id, b.id]);
  // Unpinning makes it the first of the others.
  layout = pinTab(layout, c.id, false);
  expect(ids(layout)).toEqual([d.id, c.id, a.id, b.id]);
  expect(layout.tabs[1]?.pinned).toBeUndefined();
  expect(Layout.safeParse(layout).success).toBe(true);
});

test("close other tabs keeps the pinned tabs and the tabs other windows show", () => {
  const [a, b, c, d] = [newTab(), newTab(), newTab(), newTab()];
  const layout = pinTab({ tabs: [a, b, c, d] }, a.id, true);
  // This window shows a, b and c; d belongs to another window.
  expect(ids(closeOtherTabs(layout, b.id, [a.id, b.id, c.id]))).toEqual([a.id, b.id, d.id]);
});

test("a tab dropped on a pane moves in beside it with its panes, and the tab goes away", () => {
  const into = newTab({ page: "devices" });
  let from = newTab({ page: "board" });
  const split = splitPane({ tabs: [from] }, from.id, from.focus, "column", { page: "notebook" });
  from = firstTab(split.layout);
  const layout: Layout = { tabs: [into, from] };
  const target = into.focus;

  const merged = mergeTab(layout, from.id, into.id, target, "left");
  expect(ids(merged)).toEqual([into.id]);
  const root = firstTab(merged).root;
  expect(root.kind === "split" && root.dir).toBe("row");
  expect(leaves(root).map((leaf) => leaf.view.page)).toEqual(["board", "notebook", "devices"]);
  expect(firstTab(merged).focus).toBe(from.focus);
  expect(Layout.safeParse(merged).success).toBe(true);

  // The middle counts as the right edge; a tab dropped on itself changes nothing.
  const centre = firstTab(mergeTab(layout, from.id, into.id, target, "center")).root;
  expect(leaves(centre).map((leaf) => leaf.view.page)).toEqual(["devices", "board", "notebook"]);
  expect(mergeTab(layout, into.id, into.id, target, "left")).toBe(layout);
});

test("a stored layout naming a page the simple shell removed opens Home there and keeps the rest", () => {
  const stored = {
    tabs: [
      {
        id: "t1",
        focus: "p2",
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.5,
          a: { kind: "pane", id: "p1", view: { page: "today", day: "2026-12-01" } },
          b: {
            kind: "split",
            dir: "column",
            ratio: 0.5,
            a: { kind: "pane", id: "p2", view: { page: "operations", reportId: "r1" } },
            b: { kind: "pane", id: "p3", view: { page: "chat", chatId: "c1" } },
          },
        },
      },
      { id: "t2", focus: "p4", root: { kind: "pane", id: "p4", view: { page: "inbox" } } },
      { id: "t3", focus: "p5", root: { kind: "pane", id: "p5", view: { page: "runs" } } },
      { id: "t4", focus: "p6", root: { kind: "pane", id: "p6", view: { page: "overview" } } },
    ],
  };
  const parsed = Layout.safeParse(stored);
  expect(parsed.success).toBe(true);
  const layout = parsed.data as Layout;
  expect(layout.tabs.flatMap((tab) => leaves(tab.root).map((leaf) => [leaf.id, leaf.view]))).toEqual([
    ["p1", { page: "home" }],
    ["p2", { page: "home" }],
    ["p3", { page: "chat", chatId: "c1" }],
    ["p4", { page: "home" }],
    ["p5", { page: "home" }],
    ["p6", { page: "home" }],
  ]);
  // A page kind nobody ever had is still refused, so a broken layout does not load as Home.
  expect(
    Layout.safeParse({
      tabs: [{ id: "t", focus: "p", root: { kind: "pane", id: "p", view: { page: "nope" } } }],
    }).success,
  ).toBe(false);
});
