import { beforeEach, expect, test } from "bun:test";
import {
  closePanel,
  hidePanel,
  type PanelView,
  panelState,
  publishPanelViews,
  resetPanel,
  showPanelView,
  togglePanel,
} from "./panelViews.ts";

const view = (id: string, more: Partial<PanelView> = {}): PanelView => ({
  id,
  label: id,
  body: null,
  ...more,
});
const shown = () => panelState().current?.id;
/** Lets the store drop a view whose owner went away. */
const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve));

beforeEach(resetPanel);

test("nothing shows until a view is asked for", () => {
  publishPanelViews("chat:a", [view("chat:a/changes"), view("chat:a/doc")]);
  expect(shown()).toBeUndefined();
  showPanelView("chat:a/doc");
  expect(shown()).toBe("chat:a/doc");
});

test("a view asked for before its owner publishes it shows once it is there", () => {
  showPanelView("chat:a/doc");
  expect(shown()).toBeUndefined();
  publishPanelViews("chat:a", [view("chat:a/doc")]);
  expect(shown()).toBe("chat:a/doc");
});

test("one conversation's document never opens on another conversation", async () => {
  const leave = publishPanelViews("chat:a", [view("chat:a/doc")]);
  showPanelView("chat:a/doc");
  leave();
  publishPanelViews("chat:b", [view("chat:b/doc")]);
  await settle();
  expect(shown()).toBeUndefined();
});

test("a view that went away with its owner stays closed when the owner comes back", async () => {
  const leave = publishPanelViews("chat:a", [view("chat:a/doc")]);
  showPanelView("chat:a/doc");
  leave();
  await settle();
  publishPanelViews("chat:a", [view("chat:a/doc")]);
  expect(shown()).toBeUndefined();
});

test("an owner that publishes again in the same turn keeps its view open", async () => {
  const first = publishPanelViews("chat:a", [view("chat:a/doc")]);
  showPanelView("chat:a/doc");
  first();
  publishPanelViews("chat:a", [view("chat:a/doc", { label: "newer" })]);
  await settle();
  expect(panelState().current?.label).toBe("newer");
});

test("closing tells the owner, hiding does not", () => {
  let closed = 0;
  publishPanelViews("github", [view("github/pull", { onClose: () => closed++ })]);
  showPanelView("github/pull");
  hidePanel();
  expect(shown()).toBeUndefined();
  expect(closed).toBe(0);
  showPanelView("github/pull");
  closePanel();
  expect(shown()).toBeUndefined();
  expect(closed).toBe(1);
});

test("the toggle hides what is open and brings back what was closed last", () => {
  publishPanelViews("chat:a", [view("chat:a/changes"), view("chat:a/doc")]);
  showPanelView("chat:a/doc");
  togglePanel();
  expect(shown()).toBeUndefined();
  togglePanel();
  expect(shown()).toBe("chat:a/doc");
});

test("with nothing closed before, the toggle opens the focused pane's first view", () => {
  publishPanelViews("chat:b", [view("chat:b/doc")], false);
  publishPanelViews("chat:a", [view("chat:a/changes"), view("chat:a/doc")], true);
  togglePanel();
  expect(shown()).toBe("chat:a/changes");
});

test("the toggle does nothing while there is nothing to show", () => {
  togglePanel();
  expect(shown()).toBeUndefined();
  expect(panelState().views).toEqual([]);
});
