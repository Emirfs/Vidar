/**
 * The UI preview pane (ADR 0026): a web interface being worked on, shown beside a conversation through the
 * service's preview proxy, which adds a bridge script to its pages. The pane and the bridge talk with
 * `postMessage`; the messages they share are described in `apps/service/src/ui-bridge.ts`.
 *
 * Phase 2: the agent uses the page through the pane (`ui_call`, answered with `ui_result`), and UI pins are
 * kept by the service per conversation, so the agent can read and resolve them.
 */
import { z } from "zod";
import { ChatControls } from "./chats.ts";

/** The longest address a preview takes. */
export const PREVIEW_URL_CHARS = 4_000;
export const UI_PIN_NOTE_CHARS = 4_000;
/** A pin's picture (a small JPEG data URL) at most. */
export const PIN_PICTURE_CHARS = 400_000;

/** An address the preview pane may open: http or https. A bare `host:port` or path is left to the client. */
export const PreviewUrl = z
  .string()
  .trim()
  .min(1)
  .max(PREVIEW_URL_CHARS)
  // The service parses it; here only the scheme and a host are checked (no URL in this package's types).
  .regex(/^https?:\/\/[^\s/?#]+/i, "An http or https address");

/** `chat:<id>` or `run:<id>`: the conversation a preview pane and its pins belong to. */
export const PreviewConversation = z.string().regex(/^(chat|run):[^\s]+$/, "chat:<id> or run:<id>");
export type PreviewConversation = z.infer<typeof PreviewConversation>;

const short = (max: number) => z.string().max(max);
const box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });

/** An element of a page, as the bridge describes the one picked for a pin. */
export const UiElement = z.object({
  selector: short(2_000),
  tag: short(60),
  id: short(200).optional(),
  classes: z.array(short(200)).max(20),
  role: short(60).optional(),
  text: short(400),
  rect: box,
  viewport: z.object({ width: z.number(), height: z.number() }),
  style: z
    .object({
      color: short(100).optional(),
      background: short(100).optional(),
      font: short(300).optional(),
      padding: short(100).optional(),
      margin: short(100).optional(),
    })
    .optional(),
  component: z
    .object({ framework: short(40), name: short(200).optional(), file: short(1_000).optional() })
    .optional(),
  /** The element's own values of the properties Tweak offers (`font-size`: `14px`). */
  computed: z.record(z.string().max(40), z.string().max(300)).optional(),
  /** It holds text and no other elements: its text can be tweaked. */
  textOnly: z.boolean().optional(),
  /** The page's address on the proxy when it was picked. */
  url: short(PREVIEW_URL_CHARS),
});
export type UiElement = z.infer<typeof UiElement>;

/** A change the owner tried on the element in the pane (Tweak) and wants made in the code. */
export const UiTweak = z.object({
  /** A CSS property, or `text` for the element's text. */
  property: z.string().min(1).max(40),
  from: z.string().max(2_000),
  to: z.string().max(2_000),
});
export type UiTweak = z.infer<typeof UiTweak>;

/**
 * A UI pin: a note pinned to an element of a previewed page, saying what should change there. `open` until
 * sent to the conversation, `sent` until the agent resolves it (with what it did).
 */
export const UiPin = z.object({
  id: z.string(),
  conversation: PreviewConversation,
  /** Its number in the conversation, counting up; the agent resolves pins by it. */
  n: z.number().int().positive(),
  note: z.string(),
  /** The page it is on: the upstream's origin and path. */
  page: z.string(),
  element: UiElement,
  /** What the owner tried on the element in the pane: the exact values wanted. */
  tweaks: z.array(UiTweak).max(30).optional(),
  /** The element as it looked when pinned, and once the agent resolved the pin (image data URLs). */
  before: z.string().max(PIN_PICTURE_CHARS).optional(),
  after: z.string().max(PIN_PICTURE_CHARS).optional(),
  status: z.enum(["open", "sent", "resolved"]),
  resolution: z.string().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type UiPin = z.infer<typeof UiPin>;

/**
 * One call of the agent's into the preview pane that holds a conversation's preview. The pane runs `open`,
 * `navigate`, `back`, `forward` and `reload` itself and answers with where the page ended up; the others go to
 * the bridge in the page. An element is named by `ref` (from the latest snapshot), `selector`, or `text`
 * (a visible element showing it). `label` says what the step does, for the person watching.
 */
export const UiCall = z.object({
  op: z.enum([
    "open",
    "navigate",
    "back",
    "forward",
    "reload",
    "snapshot",
    "click",
    "hover",
    "type",
    "press",
    "scroll",
    "read",
    "console",
    "wait",
    "screenshot",
    "box",
    // What overflows the viewport sideways, text cut by its box, targets too small to tap.
    "layout",
    // The page's width for a while (`width`), or back to the pane's own without it.
    "viewport",
  ]),
  url: z.string().max(PREVIEW_URL_CHARS).optional(),
  ref: z.string().max(20).optional(),
  selector: z.string().max(2_000).optional(),
  text: z.string().max(20_000).optional(),
  /** For `type`: the field's label or placeholder, when there is no ref or selector. */
  field: z.string().max(500).optional(),
  key: z.string().max(40).optional(),
  clear: z.boolean().optional(),
  submit: z.boolean().optional(),
  dy: z.number().optional(),
  gone: z.boolean().optional(),
  timeoutMs: z.number().int().min(0).max(60_000).optional(),
  /** For `screenshot`: the picture's largest width in pixels. */
  maxWidth: z.number().int().min(200).max(2_000).optional(),
  /** For `viewport`: the page's width in CSS pixels. */
  width: z.number().int().min(240).max(2_560).optional(),
  label: z.string().max(300).optional(),
  /** Who takes the step, for the person watching: the agent, or a recorded flow being played. */
  actor: z.enum(["agent", "flow"]).optional(),
});
export type UiCall = z.infer<typeof UiCall>;

/** Sent only to the window whose preview pane holds `conversation`; answered with `ui_result`. */
export const UiCallMessage = z.object({
  type: z.literal("ui_call"),
  callId: z.string(),
  conversation: PreviewConversation,
  call: UiCall,
});
export type UiCallMessage = z.infer<typeof UiCallMessage>;

/** A conversation's pins changed (added, edited, sent, resolved): all of them, oldest first. */
export const UiPinsMessage = z.object({
  type: z.literal("ui_pins"),
  conversation: PreviewConversation,
  pins: z.array(UiPin),
});
export type UiPinsMessage = z.infer<typeof UiPinsMessage>;

/** The longest flow, in steps. */
export const UI_FLOW_STEPS = 100;

/**
 * One step of a recorded flow: what a person did in the page, with the element named by a selector and,
 * where it helps when the selector no longer matches, its visible text (`text`) or field label (`field`).
 * For `type`, `text` is what was typed.
 */
export const UiFlowStep = z.object({
  op: z.enum(["navigate", "click", "hover", "type", "press", "scroll", "wait"]),
  selector: z.string().max(2_000).optional(),
  text: z.string().max(20_000).optional(),
  field: z.string().max(500).optional(),
  key: z.string().max(40).optional(),
  url: z.string().max(PREVIEW_URL_CHARS).optional(),
  clear: z.boolean().optional(),
  dy: z.number().optional(),
});
export type UiFlowStep = z.infer<typeof UiFlowStep>;

/**
 * A recorded flow: the way from a page to a state of it (a dialog open, a form filled), recorded by the
 * owner in the preview pane or saved by the agent, kept per conversation and played again by either.
 */
export const UiFlow = z.object({
  id: z.string(),
  conversation: PreviewConversation,
  name: z.string(),
  /** The address it starts at (the upstream's). */
  start: z.string(),
  steps: z.array(UiFlowStep).max(UI_FLOW_STEPS),
  by: z.enum(["owner", "agent"]),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type UiFlow = z.infer<typeof UiFlow>;

/** A conversation's flows changed: all of them, by name. */
export const UiFlowsMessage = z.object({
  type: z.literal("ui_flows"),
  conversation: PreviewConversation,
  flows: z.array(UiFlow),
});
export type UiFlowsMessage = z.infer<typeof UiFlowsMessage>;

/** A dev server started from Vidar (phase 4): a `package.json` script running in a project's folder. */
export const DevServerView = z.object({
  id: z.string(),
  folder: z.string(),
  script: z.string(),
  /** What runs, e.g. `bun run dev`. */
  command: z.string(),
  /** `starting` until it prints its address; `failed` when it ended with an error it was not asked to. */
  status: z.enum(["starting", "running", "exited", "failed"]),
  url: z.string().optional(),
  lastLine: z.string().optional(),
  exitCode: z.number().int().optional(),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().optional(),
});
export type DevServerView = z.infer<typeof DevServerView>;

/** A conversation's folder and the scripts its `package.json` offers, the likely dev servers first. */
export const DevScripts = z.object({
  folder: z.string(),
  manager: z.enum(["bun", "pnpm", "yarn", "npm"]),
  scripts: z.array(z.object({ name: z.string(), command: z.string() })),
});
export type DevScripts = z.infer<typeof DevScripts>;

/** The live view's page: where it is and a picture of it (a JPEG data URL). */
export const LivePage = z.object({
  url: z.string(),
  title: z.string(),
  image: z.string(),
  width: z.number(),
  height: z.number(),
});
export type LivePage = z.infer<typeof LivePage>;

/** The fields of each preview request (the `type` and `id` are added in `index.ts`). */
export const PREVIEW_REQUESTS = {
  /**
   * Starts (or reuses) the preview proxy for the address's origin; `createdId` is the same address on the
   * proxy, to load in the pane. The computer owner's, from this computer's app only.
   */
  preview_open: { url: PreviewUrl },
  /** This window's preview pane holds the conversation's preview and takes the agent's calls for it. */
  ui_attach: { conversation: PreviewConversation },
  ui_detach: { conversation: PreviewConversation },
  /** The answer to a `ui_call`. */
  ui_result: {
    callId: z.string().min(1),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z.string().max(10_000).optional(),
  },
  /** A conversation's pins, oldest first (`uiPins` in the ack). */
  ui_pin_list: { conversation: PreviewConversation },
  /** Pins a note to an element of a page; `createdId` is its id. */
  ui_pin_add: {
    conversation: PreviewConversation,
    note: z.string().trim().min(1).max(UI_PIN_NOTE_CHARS),
    page: z.string().min(1).max(PREVIEW_URL_CHARS),
    element: UiElement,
    tweaks: z.array(UiTweak).max(30).optional(),
    before: z.string().max(PIN_PICTURE_CHARS).optional(),
  },
  ui_pin_set: { pinId: z.string().min(1), note: z.string().trim().min(1).max(UI_PIN_NOTE_CHARS) },
  ui_pin_delete: { pinId: z.string().min(1) },
  /**
   * Sends the conversation's open pins to it as one message, so its agent changes those places. A chat's turn
   * takes `controls` (the window's approval mode) as a typed message would; a run keeps its own.
   */
  ui_pin_send: { conversation: PreviewConversation, controls: ChatControls.optional() },
  /** Drops the conversation's resolved pins (and sent ones with `sent`). */
  ui_pin_clear: { conversation: PreviewConversation, sent: z.boolean().optional() },
  /**
   * The live view (phase 4), for a window that cannot frame the preview (the phone): the conversation's page
   * in the service's headless browser at `width` × `height`, opened at `url` when given; `livePage` in the
   * ack is where it is and a picture of it.
   */
  preview_live: {
    conversation: PreviewConversation,
    url: PreviewUrl.optional(),
    width: z.number().int().min(240).max(2_000),
    height: z.number().int().min(240).max(3_000),
  },
  /** A tap, text, a key, a scroll or a move in the live view; answered like `preview_live`. */
  preview_input: {
    conversation: PreviewConversation,
    action: z.enum(["tap", "type", "key", "scroll", "back", "forward", "reload", "navigate"]),
    x: z.number().optional(),
    y: z.number().optional(),
    text: z.string().max(20_000).optional(),
    key: z.string().max(40).optional(),
    dy: z.number().optional(),
    url: z.string().max(PREVIEW_URL_CHARS).optional(),
  },
  /** The element at a point of the live view, to pin a note to (`liveElement` in the ack). */
  preview_describe: { conversation: PreviewConversation, x: z.number(), y: z.number() },
  /** The conversation folder's scripts (`devScripts` in the ack). */
  dev_server_scripts: { conversation: PreviewConversation },
  /** Starts a script of the conversation's folder; `createdId` is the server's id. `state.devServers` follows it. */
  dev_server_start: { conversation: PreviewConversation, script: z.string().min(1).max(100) },
  dev_server_stop: { serverId: z.string().min(1) },
  /** The server's last output lines (`devLogs` in the ack). */
  dev_server_logs: { serverId: z.string().min(1) },
  /** A conversation's recorded flows (`uiFlows` in the ack). */
  ui_flow_list: { conversation: PreviewConversation },
  /** Saves a flow under its name (replacing one of the same name); `createdId` is its id. */
  ui_flow_save: {
    conversation: PreviewConversation,
    name: z.string().trim().min(1).max(120),
    start: PreviewUrl,
    steps: z.array(UiFlowStep).min(1).max(UI_FLOW_STEPS),
  },
  ui_flow_delete: { flowId: z.string().min(1) },
  /**
   * Plays a flow where the conversation's page is open (the pane, or the headless browser); answered once it
   * ended, with an error naming the step that failed.
   */
  ui_flow_run: { conversation: PreviewConversation, flowId: z.string().min(1) },
} as const;
