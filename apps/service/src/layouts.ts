/**
 * Each user's tab and pane layout (ADR 0007), with the layouts they saved by name (templates) and the
 * service's snapshots of their last ones, so a broken or lost layout can be put back (F9). Every state frame
 * carries the layout, so the layouts are kept in memory; all three live in `ui_state`, per user.
 *
 * A snapshot holds a layout that was replaced: one is taken when `layout_set` changes the layout and the
 * newest snapshot is older than `SNAPSHOT_EVERY_MS` (dragging a split must not flood the ring), and always
 * before a template or a snapshot replaces it.
 */
import { Layout, LayoutSnapshotView, LayoutTemplateView, OWNER_USER_ID } from "@cockpit/protocol";
import type { ServiceDatabase } from "./db.ts";
import { RequestError } from "./runs.ts";

export const MAX_SNAPSHOTS = 10;
export const SNAPSHOT_EVERY_MS = 5 * 60_000;
const MAX_TEMPLATES = 50;

type StoredTemplate = Omit<LayoutTemplateView, "tabs"> & { layout: Layout };
const StoredTemplate = LayoutTemplateView.omit({ tabs: true }).extend({ layout: Layout });
type StoredSnapshot = Omit<LayoutSnapshotView, "tabs"> & { layout: Layout };
const StoredSnapshot = LayoutSnapshotView.omit({ tabs: true }).extend({ layout: Layout });

interface UserLayouts {
  layout: Layout | undefined;
  /** Newest first. */
  templates: StoredTemplate[];
  /** Newest first, at most `MAX_SNAPSHOTS`. */
  snapshots: StoredSnapshot[];
}

/** The owner keeps the plain keys, like the owner's layout key from before team mode. */
const keyOf = (kind: "layout_templates" | "layout_snapshots", userId: string) =>
  userId === OWNER_USER_ID ? kind : `${kind}:${userId}`;

const same = (a: Layout, b: Layout) => JSON.stringify(a) === JSON.stringify(b);

export class Layouts {
  readonly #db: ServiceDatabase;
  readonly #now: () => number;
  readonly #users = new Map<string, UserLayouts>();

  constructor(db: ServiceDatabase, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  get(userId: string): Layout | undefined {
    return this.#of(userId).layout;
  }

  /** Saves the layout a window made; returns whether it changed. */
  set(userId: string, layout: Layout): boolean {
    const user = this.#of(userId);
    if (user.layout && same(user.layout, layout)) return false;
    const newest = user.snapshots[0];
    if (user.layout && (!newest || this.#now() - Date.parse(newest.at) >= SNAPSHOT_EVERY_MS))
      this.#snapshot(userId, user, user.layout);
    this.#put(userId, user, layout);
    return true;
  }

  templates(userId: string): LayoutTemplateView[] {
    return this.#of(userId).templates.map(({ layout, ...template }) => ({
      ...template,
      tabs: layout.tabs.length,
    }));
  }

  snapshots(userId: string): LayoutSnapshotView[] {
    return this.#of(userId).snapshots.map(({ layout, ...snapshot }) => ({
      ...snapshot,
      tabs: layout.tabs.length,
    }));
  }

  /** Saves `layout` (an imported file), else the current layout, under `name`; a template of that name is replaced. */
  saveTemplate(userId: string, name: string, layout?: Layout): string {
    const clean = name.trim();
    if (!clean) throw new RequestError("Give the layout a name.");
    const user = this.#of(userId);
    const saved = layout ?? user.layout;
    if (!saved) throw new RequestError("There is no layout to save yet.");
    const replaced = user.templates.find((t) => t.name.toLowerCase() === clean.toLowerCase());
    const others = user.templates.filter((t) => t !== replaced);
    if (others.length >= MAX_TEMPLATES)
      throw new RequestError(`You already have ${MAX_TEMPLATES} saved layouts; delete one first.`);
    const template: StoredTemplate = {
      id: replaced?.id ?? crypto.randomUUID(),
      name: clean,
      savedAt: new Date(this.#now()).toISOString(),
      layout: saved,
    };
    user.templates = [template, ...others];
    this.#db.setUiValue(keyOf("layout_templates", userId), user.templates);
    return template.id;
  }

  /** The template's name and layout, for exporting it as a file. */
  template(userId: string, templateId: string): { name: string; layout: Layout } {
    const { name, layout } = this.#template(userId, templateId);
    return { name, layout };
  }

  deleteTemplate(userId: string, templateId: string): void {
    const user = this.#of(userId);
    const template = this.#template(userId, templateId);
    user.templates = user.templates.filter((t) => t !== template);
    this.#db.setUiValue(keyOf("layout_templates", userId), user.templates);
  }

  applyTemplate(userId: string, templateId: string): void {
    this.#replace(userId, this.#template(userId, templateId).layout);
  }

  /**
   * Puts a snapshot back; the layout it replaces becomes the newest snapshot, so a restore can be undone.
   * The restored snapshot stays kept: the next changes may come within the snapshot interval and replace it.
   */
  restoreSnapshot(userId: string, snapshotId: string): void {
    const snapshot = this.#of(userId).snapshots.find((s) => s.id === snapshotId);
    if (!snapshot) throw new RequestError("This snapshot is no longer kept.");
    this.#replace(userId, snapshot.layout);
  }

  /** A removed person's templates and snapshots go with them (the database drops their layout). */
  forgetUser(userId: string): void {
    this.#users.delete(userId);
    this.#db.deleteUiValue(keyOf("layout_templates", userId));
    this.#db.deleteUiValue(keyOf("layout_snapshots", userId));
  }

  #replace(userId: string, layout: Layout): void {
    const user = this.#of(userId);
    if (user.layout) this.#snapshot(userId, user, user.layout);
    else this.#db.setUiValue(keyOf("layout_snapshots", userId), user.snapshots);
    this.#put(userId, user, layout);
  }

  #snapshot(userId: string, user: UserLayouts, layout: Layout): void {
    const newest = user.snapshots[0];
    if (!newest || !same(newest.layout, layout))
      user.snapshots = [
        { id: crypto.randomUUID(), at: new Date(this.#now()).toISOString(), layout },
        ...user.snapshots,
      ].slice(0, MAX_SNAPSHOTS);
    this.#db.setUiValue(keyOf("layout_snapshots", userId), user.snapshots);
  }

  #put(userId: string, user: UserLayouts, layout: Layout): void {
    user.layout = layout;
    this.#db.setLayout(userId, layout);
  }

  #template(userId: string, templateId: string): StoredTemplate {
    const template = this.#of(userId).templates.find((t) => t.id === templateId);
    if (!template) throw new RequestError("This saved layout no longer exists.");
    return template;
  }

  #of(userId: string): UserLayouts {
    let user = this.#users.get(userId);
    if (!user) {
      const templates = StoredTemplate.array().safeParse(
        this.#db.getUiValue(keyOf("layout_templates", userId)),
      );
      const snapshots = StoredSnapshot.array().safeParse(
        this.#db.getUiValue(keyOf("layout_snapshots", userId)),
      );
      user = {
        layout: this.#db.getLayout(userId),
        templates: templates.success ? templates.data : [],
        snapshots: snapshots.success ? snapshots.data : [],
      };
      this.#users.set(userId, user);
    }
    return user;
  }
}
