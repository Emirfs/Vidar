import { expect, test } from "bun:test";
import { Layout, type PaneNode, type PaneView } from "@vidar/protocol";
import {
  addTab,
  closePane,
  defaultLayout,
  gridTab,
  leaves,
  movePane,
  neighbor,
  newTab,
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

  const second = newTab({ page: "runs" });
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
  expect(leaves(firstTab(swapped).root).map((leaf) => leaf.view.page)).toEqual(["board", "new"]);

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
