/**
 * Quick actions (F9): saved prompts the composer and the palette insert. A shared one is offered to
 * everyone on the team, the others only to the person who saved them, and only that person may change or
 * remove one, whatever their role. All of them are one list in `ui_state`.
 */
import { OWNER_USER_ID, QuickAction } from "@cockpit/protocol";
import type { ServiceDatabase } from "./db.ts";
import { RequestError } from "./runs.ts";

const KEY = "quick_actions";
/** Keeps one person from filling every window's composer menu. */
const MAX_PER_USER = 100;

export class QuickActions {
  readonly #db: ServiceDatabase;
  readonly #changed: () => void;
  #list: QuickAction[];

  constructor(db: ServiceDatabase, changed: () => void) {
    this.#db = db;
    this.#changed = changed;
    const stored = QuickAction.array().safeParse(db.getUiValue(KEY));
    this.#list = stored.success ? stored.data : [];
  }

  /** The user's own quick actions and those others shared, in the order they were saved. */
  visibleTo(userId: string): QuickAction[] {
    return this.#list.filter((action) => action.shared || action.ownerUserId === userId);
  }

  /** Adds a quick action, or replaces the user's own `quickActionId`; returns its id. */
  save(
    userId: string,
    request: { quickActionId?: string; title: string; text: string; shared: boolean },
  ): string {
    const title = request.title.trim();
    if (!title) throw new RequestError("Give the quick action a title.");
    if (!request.text.trim()) throw new RequestError("A quick action needs some text.");
    const fields = { title, text: request.text, shared: request.shared };
    if (request.quickActionId !== undefined) {
      const existing = this.#own(userId, request.quickActionId);
      this.#list = this.#list.map((action) => (action === existing ? { ...existing, ...fields } : action));
      this.#store();
      return existing.id;
    }
    if (this.#list.filter((action) => action.ownerUserId === userId).length >= MAX_PER_USER)
      throw new RequestError(`You already have ${MAX_PER_USER} quick actions; remove one first.`);
    const id = crypto.randomUUID();
    this.#list = [...this.#list, { id, ...fields, ownerUserId: userId }];
    this.#store();
    return id;
  }

  delete(userId: string, quickActionId: string): void {
    const existing = this.#own(userId, quickActionId);
    this.#list = this.#list.filter((action) => action !== existing);
    this.#store();
  }

  /** A removed person's private quick actions go with them; their shared ones pass to the owner. */
  forgetUser(userId: string): void {
    if (!this.#list.some((action) => action.ownerUserId === userId)) return;
    this.#list = this.#list.flatMap((action) =>
      action.ownerUserId !== userId
        ? [action]
        : action.shared
          ? [{ ...action, ownerUserId: OWNER_USER_ID }]
          : [],
    );
    this.#store();
  }

  #own(userId: string, quickActionId: string): QuickAction {
    const existing = this.#list.find((action) => action.id === quickActionId);
    if (!existing) throw new RequestError("This quick action no longer exists.");
    if (existing.ownerUserId !== userId)
      throw new RequestError("Only the person who saved this quick action can change or remove it.");
    return existing;
  }

  #store(): void {
    this.#db.setUiValue(KEY, this.#list);
    this.#changed();
  }
}
