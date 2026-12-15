/**
 * A teammate's face (ADR 0045): a soft tile in its own colour with two eyes; the eyes carry the mood (they
 * glance aside while it works, look up at the question while it waits for you, close while it sleeps, turn
 * into arcs for a few seconds after it finished) and a dot in the corner the state's colour (live blue
 * working, amber waiting for you, grey asleep or offline). Each face blinks on its own beat. Bots, boxes and
 * chats wear it; `chatFace` picks a chat's or a run's. Styled in `styles/faces.css`.
 */
import type {
  BotState,
  BotView,
  ChatSummary,
  DeviceSummary,
  RunSummary,
  WorkspaceState,
} from "@vidar/protocol";
import { type CSSProperties, useEffect, useId, useMemo, useRef, useState } from "react";
import { msg } from "./i18n.tsx";

export type Mood = "busy" | "waiting" | "awake" | "asleep" | "offline" | "happy";

export type FaceSize = "xs" | "small" | "medium" | "large";

const MOOD: Record<BotState, Mood> = {
  thinking: "busy",
  acting: "busy",
  waiting: "waiting",
  stuck: "waiting",
  listening: "awake",
  slowed: "awake",
  queued: "awake",
  retrying: "awake",
  off: "asleep",
  paused: "asleep",
  offline: "offline",
};

/** A state in one or two plain words, under a face. */
export const STATE_WORD: Record<BotState, string> = {
  thinking: msg("Working"),
  acting: msg("Working"),
  waiting: msg("Waiting for you"),
  stuck: msg("Stuck"),
  listening: msg("Listening"),
  slowed: msg("Slowed down"),
  queued: msg("Waiting its turn"),
  retrying: msg("Trying again"),
  off: msg("Asleep"),
  paused: msg("Paused"),
  offline: msg("Offline"),
};

export const moodOf = (state: BotState): Mood => MOOD[state];

/** A box's state: offline while the board is silent, else its bot's (a box without a bot is just online). */
export function boxState(device: DeviceSummary): { mood: Mood; word: string } {
  if (!device.online) return { mood: "offline", word: msg("Offline") };
  if (!device.agent.enabled) return { mood: "awake", word: msg("Online") };
  return { mood: MOOD[device.agent.state], word: STATE_WORD[device.agent.state] };
}

/**
 * Hues far apart on the colour wheel, in the order devices get them: the first ten devices never share one.
 * Past ten, the golden angle keeps each new hue away from its neighbours.
 */
const HUES = [24, 212, 140, 300, 62, 178, 340, 252, 100, 4];

/**
 * A device's colour: its place among the devices by when they were added, so it stays the same on every
 * screen and never changes while the device lives. The wall, its pane, its tab and its wire all wear it.
 */
export function deviceHue(devices: readonly DeviceSummary[], deviceId: string): number {
  const order = [...devices].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  const at = Math.max(
    0,
    order.findIndex((d) => d.id === deviceId),
  );
  return HUES[at] ?? Math.round((at * 137.508) % 360);
}

/** A bot's colour: its box's for a device bot, else one picked by its handle, the same on every screen. */
export function botHue(bot: Pick<BotView, "handle" | "deviceId">, devices: readonly DeviceSummary[]): number {
  if (bot.deviceId) return deviceHue(devices, bot.deviceId);
  let sum = 0;
  for (const char of bot.handle) sum = (sum * 31 + char.charCodeAt(0)) % 360;
  return Math.round(sum / 30) * 30;
}

/** What a face needs: its colour (absent: Vidar's own grey), its mood and the id its blink is seeded by. */
export interface FaceLook {
  hue?: number;
  mood: Mood;
  seed: string;
}

/**
 * The face of a chat or a run: a bot's chat wears the bot's colour, a box's chat the box's, any other the
 * plain grey. The mood is the work's first (busy, waiting on a question or an approval); at rest it is the
 * one behind it (a sleeping bot, an offline box), else awake.
 */
export function chatFace(
  item: ChatSummary | RunSummary,
  workspace: Pick<WorkspaceState, "bots" | "devices">,
): FaceLook {
  const devices = workspace.devices.list;
  const isChat = !("engine" in item);
  const bot = isChat ? workspace.bots.find((b) => b.chatId === item.id) : undefined;
  const device = isChat && !bot ? devices.find((d) => d.chatId === item.id) : undefined;
  const rest = bot ? moodOf(bot.state) : device ? boxState(device).mood : "awake";
  return {
    hue: bot ? botHue(bot, devices) : device ? deviceHue(devices, device.id) : undefined,
    mood: workMood(item, rest === "asleep" || rest === "offline" ? rest : "awake"),
    seed: bot?.id ?? device?.id ?? item.id,
  };
}

function workMood(item: ChatSummary | RunSummary, rest: Mood): Mood {
  if (item.pendingQuestions.length > 0 || item.pendingApprovals.length > 0) return "waiting";
  switch (item.status) {
    case "waiting":
      return "waiting";
    case "starting":
    case "working":
      return "busy";
    default:
      return rest;
  }
}

/** How long a face smiles after its work finished. */
export const HAPPY_MS = 4000;

/** Work just finished: busy before, now at rest (not waiting for you, not gone offline). */
export const finishedWork = (before: Mood, now: Mood): boolean =>
  before === "busy" && (now === "awake" || now === "asleep");

/** True for `HAPPY_MS` after `mood` went from busy to rest; any other change ends it at once. */
export function useJustFinished(mood: Mood): boolean {
  const before = useRef(mood);
  const [happy, setHappy] = useState(false);
  useEffect(() => {
    const finished = finishedWork(before.current, mood);
    before.current = mood;
    setHappy(finished);
    if (!finished) return;
    const timer = setTimeout(() => setHappy(false), HAPPY_MS);
    return () => clearTimeout(timer);
  }, [mood]);
  // The render that brings a new mood comes before the effect: a smile never outlives its rest.
  return happy && (mood === "awake" || mood === "asleep");
}

/** A blink every 4.2 to 7.3 s, started at a point picked by the seed, so faces side by side never blink together. */
export function blinkBeat(seed: string): { "--bl": string; "--bd": string } {
  // FNV-1a, then mixed, so seeds that differ in one character (React ids) still land far apart.
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  hash = (hash ^ (hash >>> 16)) >>> 0;
  return {
    "--bl": `${(4.2 + (hash % 311) / 100).toFixed(2)}s`,
    "--bd": `${(-((hash >>> 12) % 500) / 100).toFixed(2)}s`,
  };
}

export function Face({
  hue,
  mood,
  seed,
  size = "medium",
}: {
  /** Absent: Vidar's own grey (a run or a chat with no bot behind it). */
  hue?: number;
  mood: Mood;
  /** A stable id (the bot's, the box's, the chat's) its blink is timed by; absent, the face's own. */
  seed?: string;
  size?: FaceSize;
}) {
  const own = useId();
  const key = seed ?? own;
  const beat = useMemo(() => blinkBeat(key), [key]);
  const shown = useJustFinished(mood) ? "happy" : mood;
  return (
    <span
      className="face"
      data-size={size}
      data-mood={shown}
      data-plain={hue === undefined || undefined}
      style={{ ...beat, ...(hue === undefined ? {} : { "--face-hue": hue }) } as CSSProperties}
      aria-hidden="true"
    >
      <span className="face-eyes">
        <i />
        <i />
      </span>
      {shown !== "awake" && shown !== "happy" && <span className="face-dot" />}
    </span>
  );
}
