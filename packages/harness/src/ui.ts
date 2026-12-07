/**
 * UI tools (ADR 0026, phase 2): the agent uses a web page in the preview pane beside the conversation, the
 * way a person would, while the user watches. Every call goes through the service to the window whose pane
 * holds the conversation's preview; the bridge in the page runs it and moves a visible cursor to each element
 * it touches. UI pins (notes the user pinned to elements) are read and resolved with `ui_pins`.
 */
import type { JsonObject } from "@vidar/llm";
import type { RunEvent, UiCall, UiFlowStep } from "@vidar/protocol";
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalString, stringArg, type ToolOutcome, type ToolTier } from "./tools.ts";

/** What the service offers a conversation: the pane that shows its preview, and its pins. */
export interface UiAccess {
  /** Some window's preview pane holds this conversation's preview now. */
  holds(): boolean;
  /** Runs a call in that pane, waiting a moment for one to open. */
  call(call: UiCall, signal?: AbortSignal): Promise<unknown>;
  /** The conversation's pins, as text for the agent. */
  pins(): Promise<string>;
  /** Resolves pins by number with what was done; returns the numbers it found. */
  resolve(numbers: readonly number[], note: string): Promise<number[]>;
  /** The dev servers of a folder (phase 4): its scripts, and those started from Vidar. */
  devServer?: DevServerAccess;
  /** The conversation's recorded flows: the way to a state of a page, played again. */
  flows?: UiFlowAccess;
}

export interface UiFlowAccess {
  /** The flows, as text for the agent. */
  list(): Promise<string>;
  /** Plays the flow of that name where the page is open; `text` says how it went. */
  run(name: string, signal?: AbortSignal): Promise<{ ok: boolean; text: string }>;
  /** Saves steps as a flow under a name, replacing one of the same name. */
  save(name: string, start: string, steps: UiFlowStep[]): Promise<void>;
}

/** What a dev server looks like to the agent. */
export interface DevServerInfo {
  id: string;
  script: string;
  command: string;
  status: "starting" | "running" | "exited" | "failed";
  url?: string;
  lastLine?: string;
}

export interface DevServerAccess {
  scripts(folder: string): Promise<{ manager: string; scripts: { name: string; command: string }[] }>;
  list(folder: string): Promise<DevServerInfo[]>;
  /** Starts a script (or gives back the running one) and waits up to a minute for its address. */
  start(folder: string, script: string): Promise<DevServerInfo>;
  stop(id: string): Promise<void>;
  logs(id: string): Promise<string[]>;
}

export const UI_RULES = [
  "",
  "## Web pages in the preview pane",
  "You can use a web page in the preview pane beside the conversation, as a person would: the user watches every step there, with your cursor on the element you touch. Use it to look at an interface you are building (a dev server such as http://localhost:5173) and to check your changes the way the user will see them.",
  "- ui_open opens an address and returns the page's outline: headings, text and the elements you can use, each with a ref like e12. ui_snapshot reads it again after the page changed. Name an element by ref (from the latest outline), by CSS selector, or by its visible text.",
  "- ui_click, ui_type (also chooses an option of a select), ui_press (keys such as Enter, Escape, Tab) and ui_scroll act on the page; ui_navigate goes to an address, back, forward or reloads; ui_wait waits for text or an element; ui_read gives an element's (or the page's) text and ui_read console the page's console messages and errors.",
  "- ui_screenshot shows you the page as a picture: use it to judge layout, spacing, colour and alignment, which the outline does not show, and to check a visual change before you say it is done.",
  "- When no window of Vidar is open the page runs in a browser on the service instead, and the same tools work; the user sees the page when they open the conversation.",
  "- Give each step a short label in the user's language saying what it does: the user reads it beside the page.",
  "- The user pins notes to elements of the page (UI pins), numbered per conversation. ui_pins list shows them with the element's selector, text and component; when you have changed what a pin asks and checked it on the page, resolve it with its number and a line saying what you did.",
  "- ui_dev_server starts the project's dev server (a package.json script such as dev) in the conversation's folder, waits for its address and tells you; then ui_open it. It keeps running for the user; read its output with logs when the page shows an error.",
  "- The dev server reloads the page by itself when you save a file; if it does not, ui_navigate reload.",
  "- ui_responsive lays the page out at several widths (a phone's, a tablet's, a desktop's by default) and tells you, for each, what overflows sideways, which text is cut and which targets are too small to tap, with a picture: use it after a layout change.",
  "- A flow is the way to a state of a page (a dialog open, a form filled), recorded by the user or saved by you. ui_flows list shows them; ui_flows run plays one, to reach the state a pin is about before you look; after you found the way to a state yourself, ui_flows save keeps your steps since your last ui_open under a name, for the user and for later.",
];

/** With no window holding the page, the app is asked to show it again after this long. */
const ANNOUNCE_AGAIN_MS = 60_000;
/** A screenshot's width unless the model asks for another. */
const SCREENSHOT_WIDTH = 1280;

/** The widths ui_responsive tries unless the model names others: a phone's, a tablet's, a desktop's. */
const RESPONSIVE_WIDTHS = [375, 768, 1280];

/** Outlines longer than this are cut, with a note. */
const OUTLINE_CHARS = 16_000;
/** An action's answer carries a shorter outline: enough to go on, ui_snapshot for all of it. */
const AFTER_ACTION_CHARS = 6_000;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const cut = (text: string, max: number) =>
  text.length <= max
    ? text
    : `${text.slice(0, max)}\n… (cut at ${max} characters; ui_snapshot or ui_read for more)`;

/** A page's state as the bridge reports it, written for the model. */
export function pageText(result: unknown, max = OUTLINE_CHARS): string {
  const r = record(result);
  const lines: string[] = [];
  if (typeof r.url === "string")
    lines.push(`Page: ${r.url}${typeof r.title === "string" && r.title ? ` — ${r.title}` : ""}`);
  if (typeof r.note === "string" && r.note) lines.push(r.note);
  if (typeof r.outline === "string" && r.outline) lines.push("", cut(r.outline, max));
  if (typeof r.text === "string") lines.push("", cut(r.text, max));
  const errors = Array.isArray(r.errors) ? r.errors.filter((e): e is string => typeof e === "string") : [];
  if (errors.length > 0)
    lines.push("", "Console errors since the last step:", ...errors.map((e) => `- ${e}`));
  return lines.join("\n").trim() || "Done.";
}

const targetParams = {
  ref: { type: "string", description: "An element's ref from the latest outline, e.g. e12." },
  selector: { type: "string", description: "A CSS selector, when there is no ref." },
  text: { type: "string", description: "The visible text of the element, when there is no ref or selector." },
} as const;
const labelParam = {
  type: "string",
  description: "What this step does, in a few words in the user's language; shown beside the page.",
} as const;

/** The element a call names: ref, selector or visible text (`text` is `textKey` for ui_type). */
function target(args: Record<string, unknown>, textKey = "text"): Pick<UiCall, "ref" | "selector" | "text"> {
  const ref = optionalString(args, "ref")?.trim();
  const selector = optionalString(args, "selector")?.trim();
  const text = optionalString(args, textKey)?.trim();
  if (ref) return { ref };
  if (selector) return { selector };
  if (text) return { text };
  throw new ToolError("Name the element: ref (from the outline), selector or text.");
}

const describeTarget = (t: Pick<UiCall, "ref" | "selector" | "text">) =>
  t.ref ? t.ref : t.selector ? t.selector : `"${t.text}"`;

/** The ui_* tools of a conversation. `emit` opens the pane beside it (a `preview` event). */
/**
 * `pictured` hears the viewport width (CSS px) of every picture of the whole page the agent takes, so the
 * proof gate knows which widths were seen (ADR 0041 §4).
 */
export function uiTools(
  access: UiAccess,
  emit: (event: RunEvent) => void,
  pictured?: (width: number) => void,
): HarnessTool[] {
  /** The address opened last: the pane is asked to show it again when no window holds the preview. */
  let lastUrl: string | undefined;
  /** When the app was last asked to show the page: with no window, not again for every step. */
  let announced = { url: "", at: 0 };
  /** The agent's steps since its last ui_open, with the elements as stable selectors: a flow to save. */
  let trail: { start: string; steps: UiFlowStep[] } | undefined;
  const remember = (step: UiFlowStep) => {
    if (trail && trail.steps.length < 100) trail.steps.push(step);
  };
  /** A step as a flow step, its element named the way the bridge reported it. */
  const asStep = (call: UiCall, done: Record<string, unknown>): UiFlowStep | undefined => {
    const target = record(done.target);
    const selector = typeof target.selector === "string" ? target.selector : call.selector;
    const name = typeof target.name === "string" ? target.name : undefined;
    switch (call.op) {
      case "click":
      case "hover":
        return selector ? { op: call.op, selector, ...(name ? { text: name } : {}) } : undefined;
      case "type":
        return selector
          ? { op: "type", selector, text: call.text ?? "", clear: true, ...(name ? { field: name } : {}) }
          : undefined;
      case "press":
        return { op: "press", key: call.key ?? "Enter", ...(selector ? { selector } : {}) };
      case "scroll":
        return selector
          ? { op: "scroll", selector, ...(name ? { text: name } : {}) }
          : { op: "scroll", dy: call.dy ?? 600 };
      default:
        return undefined;
    }
  };

  const inPane = async (call: UiCall): Promise<unknown> => {
    if (!access.holds()) {
      if (call.op !== "open" && lastUrl === undefined)
        throw new ToolError("No page is open in the preview; open one with ui_open first.");
      const url = call.op === "open" && call.url ? call.url : (lastUrl as string);
      if (url !== announced.url || Date.now() - announced.at > ANNOUNCE_AGAIN_MS) {
        announced = { url, at: Date.now() };
        emit({ kind: "preview", url });
      }
    }
    return access.call(call);
  };

  /** An action, then where the page stands (with a short outline), so the next step needs no extra call. */
  const act = async (call: UiCall): Promise<ToolOutcome> => {
    const done = record(await inPane(call));
    const step = asStep(call, done);
    if (step) remember(step);
    const after = record(await inPane({ op: "snapshot" }));
    const errors = [
      ...(Array.isArray(done.errors) ? done.errors : []),
      ...(Array.isArray(after.errors) ? after.errors : []),
    ];
    return {
      ok: true,
      output: pageText(
        { ...after, ...(typeof done.note === "string" ? { note: done.note } : {}), errors },
        AFTER_ACTION_CHARS,
      ),
    };
  };

  const tool = (
    name: string,
    description: string,
    properties: JsonObject,
    required: string[],
    tier: ToolTier,
    prepare: HarnessTool["prepare"],
  ): HarnessTool => ({
    definition: {
      name,
      description,
      parameters: { type: "object", properties, required, additionalProperties: false },
    },
    tier,
    prepare,
  });

  const label = (args: Record<string, unknown>, fallback: string) =>
    (optionalString(args, "label")?.trim() || fallback).slice(0, 300);

  return [
    tool(
      "ui_open",
      "Opens a web page (a dev server such as http://localhost:5173, or any http(s) address) in the preview pane beside the conversation, where the user watches, and returns its outline with element refs.",
      { url: { type: "string" }, label: labelParam },
      ["url"],
      "read",
      async (args) => {
        let url = stringArg(args, "url").trim();
        if (/^:?\d{2,5}(\/|$)/.test(url)) url = `localhost${url.startsWith(":") ? "" : ":"}${url}`;
        if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
        return {
          summary: `Open ${url} in the preview`,
          async run() {
            const opened = record(await inPane({ op: "open", url, label: label(args, `Open ${url}`) }));
            lastUrl = typeof opened.url === "string" ? opened.url : url;
            trail = { start: lastUrl, steps: [] };
            return { ok: true, output: pageText(await inPane({ op: "snapshot" })) };
          },
        };
      },
    ),
    tool(
      "ui_snapshot",
      "Reads the page in the preview again: its address, headings, text and the elements you can use, each with a ref (refs from older outlines no longer work).",
      {},
      [],
      "read",
      async () => ({
        summary: "Read the page",
        async run() {
          return { ok: true, output: pageText(await inPane({ op: "snapshot" })) };
        },
      }),
    ),
    ...(access.devServer ? [devServerTool(access.devServer)] : []),
    tool(
      "ui_screenshot",
      "Takes a picture of the page in the preview as the user sees it (the pane's own view in the desktop app), so you can judge layout, spacing, colours and alignment.",
      {
        maxWidth: {
          type: "integer",
          minimum: 200,
          maximum: 2000,
          description: `The picture's largest width in pixels; ${SCREENSHOT_WIDTH} by default.`,
        },
      },
      [],
      "read",
      async (args) => {
        const maxWidth =
          typeof args.maxWidth === "number"
            ? Math.min(Math.max(Math.trunc(args.maxWidth), 200), 2000)
            : SCREENSHOT_WIDTH;
        return {
          summary: "Take a picture of the page",
          async run(): Promise<ToolOutcome> {
            const shot = record(await inPane({ op: "screenshot", maxWidth }));
            const image =
              typeof shot.image === "string" ? /^data:(image\/[a-z]+);base64,(.+)$/.exec(shot.image) : null;
            if (!image?.[1] || !image[2]) return { ok: false, output: "No picture came back." };
            if (pictured) {
              // The width the page was laid out at, for the proof gate; a page that cannot say is not counted.
              const measured = record(await inPane({ op: "layout" }).catch(() => ({})));
              if (typeof measured.width === "number") pictured(measured.width);
            }
            return {
              ok: true,
              output: pageText({ url: shot.url, title: shot.title, note: shot.note }),
              images: [{ mimeType: image[1], data: image[2] }],
            };
          },
        };
      },
    ),
    tool(
      "ui_responsive",
      "Lays the page in the preview out at several widths in turn (the user sees it change) and reports, for each, what overflows the viewport sideways, which text its box cuts and which controls are smaller than 24 px, with a picture of each; then puts the page back at its width.",
      {
        widths: {
          type: "array",
          items: { type: "integer", minimum: 240, maximum: 2560 },
          maxItems: 5,
          description: `CSS pixel widths; ${RESPONSIVE_WIDTHS.join(", ")} by default.`,
        },
        pictures: { type: "boolean", description: "Pictures of each width; true by default." },
      },
      [],
      "read",
      async (args) => {
        const asked = Array.isArray(args.widths)
          ? args.widths
              .filter((w): w is number => typeof w === "number" && Number.isFinite(w))
              .map((w) => Math.min(Math.max(Math.trunc(w), 240), 2560))
              .slice(0, 5)
          : [];
        const widths = asked.length > 0 ? asked : RESPONSIVE_WIDTHS;
        const pictures = args.pictures !== false;
        return {
          summary: `Check the page at ${widths.join(", ")} px`,
          async run(): Promise<ToolOutcome> {
            const lines: string[] = [];
            const images: { mimeType: string; data: string }[] = [];
            let page = "";
            try {
              for (const width of widths) {
                await inPane({ op: "viewport", width, label: `${width} px` });
                const measured = record(await inPane({ op: "layout" }));
                if (typeof measured.url === "string") page = measured.url;
                lines.push(layoutText(width, measured));
                if (!pictures) continue;
                const shot = record(await inPane({ op: "screenshot", maxWidth: Math.min(width, 900) }));
                const image =
                  typeof shot.image === "string"
                    ? /^data:(image\/[a-z]+);base64,(.+)$/.exec(shot.image)
                    : null;
                if (image?.[1] && image[2]) {
                  images.push({ mimeType: image[1], data: image[2] });
                  pictured?.(typeof measured.width === "number" ? measured.width : width);
                }
              }
            } finally {
              await inPane({ op: "viewport" }).catch(() => undefined);
            }
            return {
              ok: true,
              output: [
                page ? `Page: ${page}` : "",
                ...lines,
                pictures ? `Pictures, in order: ${widths.map((w) => `${w} px`).join(", ")}.` : "",
              ]
                .filter(Boolean)
                .join("\n\n"),
              ...(images.length > 0 ? { images } : {}),
            };
          },
        };
      },
    ),
    ...(access.flows ? [flowsTool(access.flows, () => trail)] : []),
    tool(
      "ui_click",
      "Clicks an element of the page in the preview (the user sees your cursor move there), then returns the page's outline.",
      { ...targetParams, label: labelParam },
      [],
      "write",
      async (args) => {
        const t = target(args);
        return {
          summary: `Click ${describeTarget(t)}`,
          async run() {
            return act({ op: "click", ...t, label: label(args, `Click ${describeTarget(t)}`) });
          },
        };
      },
    ),
    tool(
      "ui_type",
      "Types into a field of the page (input, textarea, editable text), or chooses an option of a select by its text or value. clear empties the field first; submit presses Enter after.",
      {
        ref: targetParams.ref,
        selector: targetParams.selector,
        field: {
          type: "string",
          description: "The field's label or placeholder, when there is no ref or selector.",
        },
        value: { type: "string", description: "What to type, or the option to choose." },
        clear: { type: "boolean" },
        submit: { type: "boolean" },
        label: labelParam,
      },
      ["value"],
      "write",
      async (args) => {
        const t = target(args, "field");
        const value = stringArg(args, "value");
        return {
          summary: `Type into ${describeTarget(t)}`,
          async run() {
            return act({
              op: "type",
              ...(t.ref ? { ref: t.ref } : t.selector ? { selector: t.selector } : { field: t.text }),
              text: value,
              clear: args.clear === true,
              submit: args.submit === true,
              label: label(args, `Type into ${describeTarget(t)}`),
            });
          },
        };
      },
    ),
    tool(
      "ui_press",
      "Presses a key (Enter, Escape, Tab, ArrowDown, a letter…) in the focused element, or in the element named.",
      { key: { type: "string" }, ...targetParams, label: labelParam },
      ["key"],
      "write",
      async (args) => {
        const key = stringArg(args, "key").trim();
        let t: Pick<UiCall, "ref" | "selector" | "text"> = {};
        try {
          t = target(args);
        } catch {
          // No element: the focused one.
        }
        return {
          summary: `Press ${key}`,
          async run() {
            return act({ op: "press", key, ...t, label: label(args, `Press ${key}`) });
          },
        };
      },
    ),
    tool(
      "ui_scroll",
      "Scrolls an element into view, or the page by dy pixels (negative: up).",
      { ...targetParams, dy: { type: "number" }, label: labelParam },
      [],
      "read",
      async (args) => {
        let t: Pick<UiCall, "ref" | "selector" | "text"> = {};
        try {
          t = target(args);
        } catch {
          if (typeof args.dy !== "number") throw new ToolError("Name an element, or give dy.");
        }
        const dy = typeof args.dy === "number" ? args.dy : undefined;
        return {
          summary: "Scroll the page",
          async run() {
            return act({
              op: "scroll",
              ...t,
              ...(dy === undefined ? {} : { dy }),
              label: label(args, "Scroll"),
            });
          },
        };
      },
    ),
    tool(
      "ui_navigate",
      "Goes to an address in the preview (a path such as /settings works too), or back, forward, or reloads the page.",
      {
        action: { type: "string", enum: ["go", "back", "forward", "reload"] },
        url: { type: "string", description: "For go: the address or path." },
        label: labelParam,
      },
      ["action"],
      "read",
      async (args) => {
        const action = stringArg(args, "action");
        const url = optionalString(args, "url")?.trim();
        if (action === "go" && !url) throw new ToolError("go needs url.");
        if (!["go", "back", "forward", "reload"].includes(action))
          throw new ToolError("action is go, back, forward or reload.");
        const op = (action === "go" ? "navigate" : action) as UiCall["op"];
        return {
          summary:
            action === "go" ? `Go to ${url}` : `${action[0]?.toUpperCase()}${action.slice(1)} the page`,
          async run() {
            const moved = record(
              await inPane({
                op,
                ...(url ? { url } : {}),
                label: label(args, action === "go" ? `Go to ${url}` : action),
              }),
            );
            if (typeof moved.url === "string") lastUrl = moved.url;
            if (action === "go" && url) remember({ op: "navigate", url });
            else if (action === "reload") {
              // A reload starts over from where the page is.
              if (typeof moved.url === "string") trail = { start: moved.url, steps: [] };
            } else trail = undefined;
            return { ok: true, output: pageText(await inPane({ op: "snapshot" }), AFTER_ACTION_CHARS) };
          },
        };
      },
    ),
    tool(
      "ui_read",
      "Reads the text of an element of the page (or of the whole page), or with console: true the page's console messages and errors since it loaded.",
      { ...targetParams, console: { type: "boolean" } },
      [],
      "read",
      async (args) => {
        if (args.console === true)
          return {
            summary: "Read the page's console",
            async run() {
              const result = record(await inPane({ op: "console" }));
              const lines = Array.isArray(result.messages)
                ? result.messages.filter((m) => typeof m === "string")
                : [];
              return { ok: true, output: lines.length > 0 ? lines.join("\n") : "The console is empty." };
            },
          };
        let t: Pick<UiCall, "ref" | "selector" | "text"> = {};
        try {
          t = target(args);
        } catch {
          // The whole page.
        }
        return {
          summary: Object.keys(t).length > 0 ? `Read ${describeTarget(t)}` : "Read the page's text",
          async run() {
            return { ok: true, output: pageText(await inPane({ op: "read", ...t })) };
          },
        };
      },
    ),
    tool(
      "ui_wait",
      "Waits until text or an element (selector) appears on the page, or with gone: true until it is gone; at most timeoutMs (default 10000, at most 60000).",
      {
        text: { type: "string" },
        selector: { type: "string" },
        gone: { type: "boolean" },
        timeoutMs: { type: "integer", minimum: 0, maximum: 60000 },
      },
      [],
      "read",
      async (args) => {
        const text = optionalString(args, "text");
        const selector = optionalString(args, "selector");
        if (!text && !selector) throw new ToolError("Give text or selector to wait for.");
        const timeoutMs =
          typeof args.timeoutMs === "number"
            ? Math.min(Math.max(Math.trunc(args.timeoutMs), 0), 60_000)
            : 10_000;
        return {
          summary: `Wait for ${selector ?? `"${text}"`}`,
          async run() {
            const waited = record(
              await inPane({
                op: "wait",
                ...(text ? { text } : {}),
                ...(selector ? { selector } : {}),
                gone: args.gone === true,
                timeoutMs,
              }),
            );
            return {
              ok: waited.found === true,
              output:
                waited.found === true
                  ? "There."
                  : `Not ${args.gone === true ? "gone" : "there"} after ${timeoutMs} ms.`,
            };
          },
        };
      },
    ),
    tool(
      "ui_pins",
      "The notes the user pinned to elements of pages in the preview (UI pins), by number: list them, or resolve the ones you handled, saying what you did.",
      {
        action: { type: "string", enum: ["list", "resolve"] },
        numbers: { type: "array", items: { type: "integer", minimum: 1 } },
        note: { type: "string", description: "For resolve: what you changed, in a line." },
      },
      ["action"],
      "read",
      async (args) => {
        const action = stringArg(args, "action");
        if (action === "list")
          return {
            summary: "Read the UI pins",
            async run() {
              return { ok: true, output: await access.pins() };
            },
          };
        if (action !== "resolve") throw new ToolError("action is list or resolve.");
        const numbers = Array.isArray(args.numbers)
          ? args.numbers.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n > 0)
          : [];
        const note = optionalString(args, "note")?.trim();
        if (numbers.length === 0) throw new ToolError("resolve needs numbers.");
        if (!note) throw new ToolError("resolve needs a note saying what you did.");
        return {
          summary: `Resolve pin${numbers.length === 1 ? "" : "s"} ${numbers.join(", ")}`,
          async run() {
            const found = await access.resolve(numbers, note);
            const missing = numbers.filter((n) => !found.includes(n));
            return {
              ok: found.length > 0,
              output: [
                found.length > 0 ? `Resolved ${found.join(", ")}.` : "",
                missing.length > 0 ? `No pin numbered ${missing.join(", ")} in this conversation.` : "",
              ]
                .filter(Boolean)
                .join(" "),
            };
          },
        };
      },
    ),
  ];
}

/** What `layout` found at one width, for the model. */
export function layoutText(width: number, measured: Record<string, unknown>): string {
  const list = (value: unknown) =>
    Array.isArray(value) ? value.map((item) => record(item)) : ([] as Record<string, unknown>[]);
  const name = (item: Record<string, unknown>) =>
    `\`${String(item.selector ?? "")}\`${item.text ? ` "${String(item.text)}"` : ""}`;
  const wide = list(measured.overflow);
  const cut = list(measured.cut);
  const small = list(measured.small);
  const shown = typeof measured.width === "number" ? measured.width : width;
  const scrollWidth = typeof measured.scrollWidth === "number" ? measured.scrollWidth : shown;
  const lines = [
    `At ${width} px (${shown}×${typeof measured.height === "number" ? measured.height : "?"} viewport):`,
    scrollWidth > shown + 1
      ? `- The page scrolls sideways: it is ${scrollWidth} px wide.`
      : "- Nothing overflows sideways.",
    ...wide.map(
      (item) => `  - ${name(item)} reaches ${String(item.right)} px (${String(item.width)} px wide)`,
    ),
    ...(cut.length > 0
      ? [
          "- Text cut by its box:",
          ...cut.map((item) => `  - ${name(item)}: shows ${String(item.shown)} of ${String(item.needs)} px`),
        ]
      : []),
    ...(small.length > 0
      ? ["- Controls smaller than 24 px:", ...small.map((item) => `  - ${name(item)}: ${String(item.size)}`)]
      : []),
  ];
  const errors = Array.isArray(measured.errors) ? measured.errors.filter((e) => typeof e === "string") : [];
  if (errors.length > 0) lines.push("- Console errors:", ...errors.map((e) => `  - ${e}`));
  return lines.join("\n");
}

/** The conversation's recorded flows: list, play one, save the agent's own steps. */
function flowsTool(
  flows: UiFlowAccess,
  trail: () => { start: string; steps: UiFlowStep[] } | undefined,
): HarnessTool {
  return {
    definition: {
      name: "ui_flows",
      description:
        "Recorded flows: ways to reach a state of a page (a dialog open, a form filled), recorded by the user in the preview or saved by you. list shows them with their steps; run plays one by name in the preview (the user watches) and returns where the page ended; save keeps your own steps since your last ui_open under a name.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "run", "save"] },
          name: { type: "string", description: "For run and save: the flow's name." },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args, context) {
      const action = stringArg(args, "action");
      const name = optionalString(args, "name")?.trim();
      switch (action) {
        case "list":
          return {
            summary: "List the recorded flows",
            async run() {
              return { ok: true, output: await flows.list() };
            },
          };
        case "run":
          if (!name) throw new ToolError("run needs the flow's name.");
          return {
            summary: `Play the flow "${name}"`,
            // Its steps click and type in the page, as ui_click and ui_type do.
            tier: "write",
            async run() {
              const played = await flows.run(name, context.signal);
              return { ok: played.ok, output: played.text };
            },
          };
        case "save": {
          if (!name) throw new ToolError("save needs a name for the flow.");
          const now = trail();
          if (!now || now.steps.length === 0)
            throw new ToolError(
              "No steps to save: open the page with ui_open, take the steps (ui_click, ui_type, ui_press…), then save.",
            );
          const steps = [...now.steps];
          return {
            summary: `Save ${steps.length} step${steps.length === 1 ? "" : "s"} as the flow "${name}"`,
            async run() {
              await flows.save(name, now.start, steps);
              return {
                ok: true,
                output: `Saved the flow "${name}": ${steps.length} step${steps.length === 1 ? "" : "s"} from ${now.start}.`,
              };
            },
          };
        }
        default:
          throw new ToolError("action is list, run or save.");
      }
    },
  };
}

const serverLine = (server: DevServerInfo) =>
  `${server.script} (${server.command}): ${server.status}${server.url ? ` at ${server.url}` : ""}${
    server.lastLine && server.status !== "running" ? ` — ${server.lastLine}` : ""
  } [id ${server.id}]`;

/** The project's dev servers: its scripts, starting one (and waiting for its address), its output, stopping. */
function devServerTool(dev: DevServerAccess): HarnessTool {
  return {
    definition: {
      name: "ui_dev_server",
      description:
        "The dev servers of the conversation's folder: list its package.json scripts and the servers running, start one (the likeliest dev script by default; waits for its address, up to a minute), read a server's last output lines (logs) or stop it.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "start", "logs", "stop"] },
          script: {
            type: "string",
            description: "For start: the package.json script; the likeliest dev server when left out.",
          },
          id: { type: "string", description: "For logs and stop: the server's id from list or start." },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args, context) {
      const action = stringArg(args, "action");
      const folder = context.root;
      switch (action) {
        case "list":
          return {
            summary: "List the dev servers",
            async run() {
              const [{ manager, scripts }, servers] = await Promise.all([
                dev.scripts(folder),
                dev.list(folder),
              ]);
              return {
                ok: true,
                output: [
                  scripts.length === 0
                    ? `No package.json scripts in ${folder}.`
                    : `Scripts (${manager}): ${scripts.map((s) => `${s.name} = ${s.command}`).join("; ")}`,
                  servers.length === 0 ? "No dev server started yet." : servers.map(serverLine).join("\n"),
                ].join("\n"),
              };
            },
          };
        case "start": {
          const wanted = optionalString(args, "script")?.trim();
          return {
            summary: `Start the dev server${wanted ? ` (${wanted})` : ""}`,
            // It runs the project's own code on this computer.
            tier: "exec",
            async run() {
              const { scripts } = await dev.scripts(folder);
              const script = wanted ?? scripts[0]?.name;
              if (!script) return { ok: false, output: `No package.json scripts in ${folder}.` };
              const server = await dev.start(folder, script);
              return {
                ok: server.status === "running" || server.status === "starting",
                output:
                  server.status === "running" && server.url
                    ? `${serverLine(server)}\nOpen it with ui_open ${server.url}.`
                    : server.status === "starting"
                      ? `${serverLine(server)}\nIt has not printed an address yet; read its logs, or ui_open the address you expect.`
                      : `${serverLine(server)}\nIt ended; read its logs.`,
              };
            },
          };
        }
        case "logs":
        case "stop": {
          const id = optionalString(args, "id")?.trim();
          if (!id) throw new ToolError(`${action} needs id (from list or start).`);
          return action === "logs"
            ? {
                summary: "Read the dev server's output",
                async run() {
                  const lines = await dev.logs(id);
                  return {
                    ok: true,
                    output: lines.length > 0 ? lines.slice(-200).join("\n") : "No output yet.",
                  };
                },
              }
            : {
                summary: "Stop the dev server",
                async run() {
                  await dev.stop(id);
                  return { ok: true, output: "Stopped." };
                },
              };
        }
        default:
          throw new ToolError("action is list, start, logs or stop.");
      }
    },
  };
}
