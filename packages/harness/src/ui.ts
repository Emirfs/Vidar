/**
 * UI tools (ADR 0026, phase 2): the agent uses a web page in the preview pane beside the conversation, the
 * way a person would, while the user watches. Every call goes through the service to the window whose pane
 * holds the conversation's preview; the bridge in the page runs it and moves a visible cursor to each element
 * it touches. UI pins (notes the user pinned to elements) are read and resolved with `ui_pins`.
 */
import type { JsonObject } from "@cockpit/llm";
import type { RunEvent, UiCall } from "@cockpit/protocol";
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
  /** The dev servers of a folder (phase 4): its scripts, and those started from cockpit. */
  devServer?: DevServerAccess;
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
  "- When no window of cockpit is open the page runs in a browser on the service instead, and the same tools work; the user sees the page when they open the conversation.",
  "- Give each step a short label in the user's language saying what it does: the user reads it beside the page.",
  "- The user pins notes to elements of the page (UI pins), numbered per conversation. ui_pins list shows them with the element's selector, text and component; when you have changed what a pin asks and checked it on the page, resolve it with its number and a line saying what you did.",
  "- ui_dev_server starts the project's dev server (a package.json script such as dev) in the conversation's folder, waits for its address and tells you; then ui_open it. It keeps running for the user; read its output with logs when the page shows an error.",
  "- The dev server reloads the page by itself when you save a file; if it does not, ui_navigate reload.",
];

/** With no window holding the page, the app is asked to show it again after this long. */
const ANNOUNCE_AGAIN_MS = 60_000;
/** A screenshot's width unless the model asks for another. */
const SCREENSHOT_WIDTH = 1280;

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
export function uiTools(access: UiAccess, emit: (event: RunEvent) => void): HarnessTool[] {
  /** The address opened last: the pane is asked to show it again when no window holds the preview. */
  let lastUrl: string | undefined;
  /** When the app was last asked to show the page: with no window, not again for every step. */
  let announced = { url: "", at: 0 };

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
