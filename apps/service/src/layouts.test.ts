import { afterEach, beforeEach, expect, test } from "bun:test";
import { type Layout, OWNER_USER_ID } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { Layouts, MAX_SNAPSHOTS, SNAPSHOT_EVERY_MS } from "./layouts.ts";

let db: ServiceDatabase;
let now: number;

beforeEach(() => {
  db = openDatabase(":memory:");
  now = Date.parse("2026-11-24T10:00:00Z");
});

afterEach(() => db.close());

/** A layout of `tabs` tabs, each one pane showing the start screen; `tag` makes layouts tell apart. */
const layoutOf = (tag: string, tabs = 1): Layout => ({
  tabs: Array.from({ length: tabs }, (_, i) => ({
    id: `${tag}-${i}`,
    root: { kind: "pane", id: `${tag}-p${i}`, view: { page: "new" } },
    focus: `${tag}-p${i}`,
  })),
});

test("layout changes are snapshotted at most every few minutes, and the ring keeps the last ten", () => {
  const layouts = new Layouts(db, () => now);
  layouts.set(OWNER_USER_ID, layoutOf("a"));
  // The first layout replaced nothing; a burst of changes keeps only what came before it.
  layouts.set(OWNER_USER_ID, layoutOf("b"));
  layouts.set(OWNER_USER_ID, layoutOf("c"));
  expect(layouts.snapshots(OWNER_USER_ID)).toHaveLength(1);
  now += SNAPSHOT_EVERY_MS;
  layouts.set(OWNER_USER_ID, layoutOf("d", 2));
  expect(layouts.snapshots(OWNER_USER_ID).map((s) => s.tabs)).toEqual([1, 1]);

  for (let i = 0; i < MAX_SNAPSHOTS + 3; i++) {
    now += SNAPSHOT_EVERY_MS;
    layouts.set(OWNER_USER_ID, layoutOf(`x${i}`));
  }
  expect(layouts.snapshots(OWNER_USER_ID)).toHaveLength(MAX_SNAPSHOTS);
  // Kept across restarts.
  expect(new Layouts(db).snapshots(OWNER_USER_ID)).toHaveLength(MAX_SNAPSHOTS);
});

test("restoring a snapshot keeps it and the replaced layout, and applying a template keeps the old one", () => {
  const layouts = new Layouts(db, () => now);
  layouts.set(OWNER_USER_ID, layoutOf("good", 3));
  layouts.set(OWNER_USER_ID, layoutOf("broken"));
  const [good] = layouts.snapshots(OWNER_USER_ID);
  layouts.restoreSnapshot(OWNER_USER_ID, good?.id ?? "");
  expect(layouts.get(OWNER_USER_ID)).toEqual(layoutOf("good", 3));
  // The broken layout comes first, so the restore can be undone; the restored one stays kept, so a change
  // within the snapshot interval cannot lose it.
  expect(layouts.snapshots(OWNER_USER_ID).map((s) => s.tabs)).toEqual([1, 3]);
  layouts.set(OWNER_USER_ID, layoutOf("oops"));
  layouts.restoreSnapshot(OWNER_USER_ID, good?.id ?? "");
  expect(layouts.get(OWNER_USER_ID)).toEqual(layoutOf("good", 3));

  const templateId = layouts.saveTemplate("ana", "Review", layoutOf("review", 2));
  layouts.set("ana", layoutOf("mine"));
  layouts.applyTemplate("ana", templateId);
  expect(layouts.get("ana")).toEqual(layoutOf("review", 2));
  expect(layouts.snapshots("ana").map((s) => s.tabs)).toEqual([1]);
  // Templates and snapshots are each user's own.
  expect(layouts.templates(OWNER_USER_ID)).toEqual([]);
  expect(() => layouts.applyTemplate(OWNER_USER_ID, templateId)).toThrow("no longer exists");
});
