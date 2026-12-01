/**
 * UI pins (ADR 0026, phase 2): notes pinned to elements of a page in the preview pane, kept per
 * conversation (`chat:<id>` or `run:<id>`) so the conversation's agent can read them and resolve them.
 * A pin is `open` until sent to the conversation, `sent` until the agent resolves it.
 */
import type { Database } from "bun:sqlite";
import type { UiElement, UiPin, UiTweak } from "@cockpit/protocol";
import { RequestError } from "./runs.ts";

export const UI_PINS_MIGRATION = `CREATE TABLE ui_pins (
     id TEXT PRIMARY KEY,
     conversation TEXT NOT NULL,
     n INTEGER NOT NULL,
     pin TEXT NOT NULL,
     created_at TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE INDEX ui_pins_by_conversation ON ui_pins (conversation, n);
   CREATE TRIGGER ui_pins_chat_gone AFTER DELETE ON chats BEGIN
     DELETE FROM ui_pins WHERE conversation = 'chat:' || old.id;
   END;
   CREATE TRIGGER ui_pins_run_gone AFTER DELETE ON runs BEGIN
     DELETE FROM ui_pins WHERE conversation = 'run:' || old.id;
   END;`;

export interface UiPinStore {
  list(conversation: string): UiPin[];
  get(pinId: string): UiPin | undefined;
  /** The next pin number of a conversation. */
  next(conversation: string): number;
  put(pin: UiPin): void;
  delete(pinId: string): boolean;
}

export function uiPinStore(db: Database): UiPinStore {
  const list = db.query<{ pin: string }, [string]>(
    "SELECT pin FROM ui_pins WHERE conversation = ? ORDER BY n",
  );
  const get = db.query<{ pin: string }, [string]>("SELECT pin FROM ui_pins WHERE id = ?");
  const max = db.query<{ n: number | null }, [string]>(
    "SELECT MAX(n) AS n FROM ui_pins WHERE conversation = ?",
  );
  const put = db.query(
    `INSERT INTO ui_pins (id, conversation, n, pin, created_at) VALUES ($id, $conversation, $n, $pin, $created)
     ON CONFLICT(id) DO UPDATE SET pin = excluded.pin`,
  );
  const remove = db.query("DELETE FROM ui_pins WHERE id = ?");
  return {
    list: (conversation) => list.all(conversation).map((row) => JSON.parse(row.pin) as UiPin),
    get(pinId) {
      const row = get.get(pinId);
      return row ? (JSON.parse(row.pin) as UiPin) : undefined;
    },
    next: (conversation) => (max.get(conversation)?.n ?? 0) + 1,
    put(pin) {
      put.run({
        $id: pin.id,
        $conversation: pin.conversation,
        $n: pin.n,
        $pin: JSON.stringify(pin),
        $created: pin.createdAt,
      });
    },
    delete: (pinId) => remove.run(pinId).changes > 0,
  };
}

const quote = (text: string) => `"${text.replaceAll('"', '\\"')}"`;

/** A short name for an element: `button#save`, `div.card.wide`, `a`. */
export function elementName(element: UiElement): string {
  if (element.id) return `${element.tag}#${element.id}`;
  return element.classes.length > 0 ? `${element.tag}.${element.classes.slice(0, 3).join(".")}` : element.tag;
}

/** What identifies a pin's element, one fact a line, indented under the pin. */
function elementLines(pin: UiPin, withPage: boolean): string[] {
  const e = pin.element;
  const lines: string[] = [];
  if (withPage) lines.push(`   - page: ${pin.page}`);
  lines.push(`   - element: ${elementName(e)}, selector \`${e.selector}\``);
  if (e.text) lines.push(`   - text: ${quote(e.text)}`);
  if (e.component?.name || e.component?.file)
    lines.push(
      `   - component (${e.component.framework}): ${[e.component.name, e.component.file && `in ${e.component.file}`].filter(Boolean).join(" ")}`,
    );
  lines.push(
    `   - box: ${e.rect.width}×${e.rect.height} at (${e.rect.x}, ${e.rect.y}) in a ${e.viewport.width}×${e.viewport.height} viewport`,
  );
  // Values the owner tried in the pane are exact: they say what to set, not only what is there.
  if (pin.tweaks && pin.tweaks.length > 0)
    lines.push(
      `   - wanted (tried in the preview): ${pin.tweaks
        .map((t) =>
          t.property === "text"
            ? `text ${quote(t.from)} → ${quote(t.to)}`
            : `${t.property} ${t.from} → ${t.to}`,
        )
        .join("; ")}`,
    );
  const style = e.style;
  if (style) {
    const parts = [
      style.color && `color ${style.color}`,
      style.background && `background ${style.background}`,
      style.font && `font ${style.font}`,
      style.padding && `padding ${style.padding}`,
      style.margin && `margin ${style.margin}`,
    ].filter(Boolean);
    if (parts.length > 0) lines.push(`   - style now: ${parts.join(", ")}`);
  }
  return lines;
}

/**
 * The message Send to the agent writes: the pins by number, each with its note and what identifies its
 * element, so the agent can find the code behind it; it resolves them with `ui_pins`. Written for the agent,
 * in English like the other prompts cockpit writes.
 */
export function fixMessage(pins: readonly UiPin[]): string {
  const pages = [...new Set(pins.map((pin) => pin.page))];
  const artifact = pages.length === 1 && pages[0]?.startsWith("artifact:") ? pages[0].slice(9) : undefined;
  const lines = [
    artifact
      ? `Change the artifact "${artifact}" as these pinned notes say (UI pins from the preview pane): make its next version with the artifact tool, same id.`
      : pages.length === 1
        ? `Change the interface at ${pages[0]} as these pinned notes say (UI pins from the preview pane).`
        : "Change the interface as these pinned notes say (UI pins from the preview pane).",
    "",
  ];
  for (const pin of pins) {
    lines.push(`Pin ${pin.n}: ${quote(pin.note.trim())}`, ...elementLines(pin, pages.length > 1));
  }
  lines.push(
    "",
    "Find the code behind each element in this conversation's folder and change it there, so the running page shows the change; look at the page in the preview (ui_open, ui_snapshot) to check it. Resolve each pin you handled with ui_pins (resolve, its number and what you did).",
  );
  return lines.join("\n");
}

/** The pins as the agent reads them with `ui_pins list`. */
export function pinsText(pins: readonly UiPin[]): string {
  if (pins.length === 0) return "No pins in this conversation.";
  return pins
    .map((pin) =>
      [
        `Pin ${pin.n} [${pin.status}]: ${quote(pin.note)}`,
        ...elementLines(pin, true),
        ...(pin.resolution ? [`   - resolved: ${pin.resolution}`] : []),
      ].join("\n"),
    )
    .join("\n");
}

/** A conversation's pins, kept by the service; `changed` tells the conversation's owner. */
export class UiPins {
  readonly #store: UiPinStore;
  readonly #changed: (conversation: string, pins: UiPin[]) => void;

  constructor(store: UiPinStore, changed: (conversation: string, pins: UiPin[]) => void) {
    this.#store = store;
    this.#changed = changed;
  }

  list(conversation: string): UiPin[] {
    return this.#store.list(conversation);
  }

  add(
    conversation: string,
    input: { note: string; page: string; element: UiElement; tweaks?: UiTweak[]; before?: string },
  ): string {
    const at = new Date().toISOString();
    const pin: UiPin = {
      id: crypto.randomUUID(),
      conversation,
      n: this.#store.next(conversation),
      note: input.note,
      page: input.page,
      element: input.element,
      ...(input.tweaks && input.tweaks.length > 0 ? { tweaks: input.tweaks } : {}),
      ...(input.before ? { before: input.before } : {}),
      status: "open",
      createdAt: at,
      updatedAt: at,
    };
    this.#store.put(pin);
    this.#tell(conversation);
    return pin.id;
  }

  /** A pin of one of `may`'s conversations; others are refused as if missing. */
  #pin(pinId: string, may: (conversation: string) => boolean): UiPin {
    const pin = this.#store.get(pinId);
    if (!pin || !may(pin.conversation)) throw new RequestError("This pin no longer exists.");
    return pin;
  }

  setNote(pinId: string, note: string, may: (conversation: string) => boolean): void {
    const pin = this.#pin(pinId, may);
    this.#store.put({ ...pin, note, updatedAt: new Date().toISOString() });
    this.#tell(pin.conversation);
  }

  delete(pinId: string, may: (conversation: string) => boolean): void {
    const pin = this.#pin(pinId, may);
    this.#store.delete(pin.id);
    this.#tell(pin.conversation);
  }

  /** The open pins, to send: marked sent by `markSent` once the message went. */
  open(conversation: string): UiPin[] {
    return this.list(conversation).filter((pin) => pin.status === "open");
  }

  markSent(pins: readonly UiPin[]): void {
    const at = new Date().toISOString();
    for (const pin of pins) this.#store.put({ ...pin, status: "sent", updatedAt: at });
    const conversations = new Set(pins.map((pin) => pin.conversation));
    for (const conversation of conversations) this.#tell(conversation);
  }

  /** The agent resolved pins by number, saying what it did; returns those it found. */
  resolve(conversation: string, numbers: readonly number[], note: string): UiPin[] {
    const at = new Date().toISOString();
    const wanted = new Set(numbers);
    const done: UiPin[] = [];
    for (const pin of this.list(conversation)) {
      if (!wanted.has(pin.n)) continue;
      const resolved: UiPin = { ...pin, status: "resolved", resolution: note, updatedAt: at };
      this.#store.put(resolved);
      done.push(resolved);
    }
    if (done.length > 0) this.#tell(conversation);
    return done;
  }

  /** The element's picture once the agent resolved the pin. */
  setAfter(pinId: string, image: string): void {
    const pin = this.#store.get(pinId);
    if (!pin) return;
    this.#store.put({ ...pin, after: image, updatedAt: new Date().toISOString() });
    this.#tell(pin.conversation);
  }

  /** Drops resolved pins, and sent ones with `sent`. */
  clear(conversation: string, sent: boolean): void {
    let dropped = false;
    for (const pin of this.list(conversation))
      if (pin.status === "resolved" || (sent && pin.status === "sent"))
        dropped = this.#store.delete(pin.id) || dropped;
    if (dropped) this.#tell(conversation);
  }

  #tell(conversation: string): void {
    this.#changed(conversation, this.list(conversation));
  }
}
