/**
 * A teammate's face (ADR 0045): a small soft dome in its own muted colour with two dark eyes, drawn in one
 * inline SVG. The eyes carry the mood (they look down at the work while it works, widen and look up while
 * it waits for you, close while it sleeps, go flat while its box is offline, turn into arcs for a few
 * seconds after it finished, become crosses when its run failed), a mouth backs them up from medium size
 * on, and a badge inside the bottom-right corner shows the state's colour (live working, amber waiting for
 * you, green just finished, red failed, a hollow ring offline). A face with a colour (a bot or a box) wears a
 * small antenna at every size, its tip (a dot, a ring or a leaf) picked by the seed; the plain grey one
 * has none. Each face blinks on its own beat. Bots, boxes and chats wear it; `chatFace` picks a chat's or a
 * run's. Styled in `styles/faces.css`.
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

export type Mood = "busy" | "waiting" | "awake" | "asleep" | "offline" | "happy" | "failed";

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
 * plain grey. The mood is the work's first (busy, waiting on a question or an approval, a run that failed);
 * at rest it is the one behind it (a sleeping bot, an offline box), else awake.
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
    case "failed":
      return "failed";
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

/** FNV-1a, then mixed, so seeds that differ in one character (React ids) still land far apart. */
function seedHash(seed: string): number {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return (hash ^ (hash >>> 16)) >>> 0;
}

/** A blink every 4.2 to 7.3 s, started at a point picked by the seed, so faces side by side never blink together. */
export function blinkBeat(seed: string): { "--bl": string; "--bd": string } {
  const hash = seedHash(seed);
  return {
    "--bl": `${(4.2 + (hash % 311) / 100).toFixed(2)}s`,
    "--bd": `${(-((hash >>> 12) % 500) / 100).toFixed(2)}s`,
  };
}

/** The dome, in a 32-unit box: a half-round top on straight sides, softly squared at the bottom. */
const DOME =
  "M16 6.5C23.7 6.5 29 11.8 29 19V24.5C29 27 27 29 24.5 29H7.5C5 29 3 27 3 24.5V19C3 11.8 8.3 6.5 16 6.5Z";

/**
 * The box each size shows: the whole 32 units from medium on; below, a box that closes in on the dome so it
 * fills the face, a teammate's a little taller to keep its antenna, so both domes come out about as wide.
 */
const FULL_BOX = "0 0 32 32";
const PLAIN_BOX: Record<FaceSize, string> = {
  xs: "2 3.75 28 28",
  small: "2 3.75 28 28",
  medium: FULL_BOX,
  large: FULL_BOX,
};
const TEAMMATE_BOX: Record<FaceSize, string> = {
  xs: "1.75 1 28.5 28.5",
  small: "1.75 1 28.5 28.5",
  medium: FULL_BOX,
  large: FULL_BOX,
};

/**
 * A teammate's antenna (a face with a colour: a bot or a box), at every size: it says "a bot" where an emoji
 * used to. Its tip, picked by the seed, tells teammates of a similar colour apart.
 */
const TIPS = [
  <circle key="dot" className="face-mark" cx="16" cy="3.4" r="1.7" />,
  <circle key="ring" className="face-mark-ring" cx="16" cy="3.2" r="1.5" />,
  <path key="leaf" className="face-mark" d="M16 4.7C15.6 2.9 16.6 1.6 18.6 1.3C18.8 3.1 17.7 4.4 16 4.7Z" />,
];

const EYE_X = [11.5, 20.5] as const;

/** Open eyes are ovals the mood moves (CSS); closed, flat, happy or failed eyes are lines. */
function Eyes({ mood }: { mood: Mood }) {
  const line = (x: number): string => {
    switch (mood) {
      case "asleep":
        return `M${x - 2.3} 18Q${x} 20.6 ${x + 2.3} 18`;
      case "offline":
        return `M${x - 2.2} 18.6H${x + 2.2}`;
      case "happy":
        return `M${x - 2.4} 19.2Q${x} 15.6 ${x + 2.4} 19.2`;
      default:
        return `M${x - 1.8} 16.6L${x + 1.8} 20.2M${x + 1.8} 16.6L${x - 1.8} 20.2`;
    }
  };
  if (mood === "busy" || mood === "waiting" || mood === "awake")
    return (
      <g className="face-look">
        <g className="face-eyes">
          {EYE_X.map((x) => (
            <g key={x}>
              <ellipse className="face-ink" cx={x} cy="18" rx="2.1" ry="2.9" />
              <circle className="face-glint" cx={x + 0.7} cy="16.7" r="0.85" />
            </g>
          ))}
        </g>
      </g>
    );
  return (
    <g>
      {EYE_X.map((x) => (
        <path key={x} className="face-line" d={line(x)} />
      ))}
    </g>
  );
}

/** A mouth only where it carries the mood, and only from medium size on (CSS). */
function Mouth({ mood }: { mood: Mood }) {
  switch (mood) {
    case "happy":
      return <path className="face-mouth face-ink" d="M13.6 23.2Q16 26.4 18.4 23.2Z" />;
    case "waiting":
      return <ellipse className="face-mouth face-ink" cx="16" cy="24" rx="0.9" ry="1.1" />;
    case "failed":
      return <path className="face-mouth face-line" d="M13.4 24.6Q14.7 23.3 16 24.6T18.6 24.6" />;
    default:
      return null;
  }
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
  /** A stable id (the bot's, the box's, the chat's) its blink and its antenna's tip are picked by; absent, the face's own. */
  seed?: string;
  size?: FaceSize;
}) {
  const own = useId();
  const key = seed ?? own;
  const { beat, tip } = useMemo(
    () => ({ beat: blinkBeat(key), tip: TIPS[(seedHash(key) >>> 5) % TIPS.length] }),
    [key],
  );
  const teammate = hue !== undefined;
  const clip = `face-clip${own.replace(/[^\w-]/g, "")}`;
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
      <svg className="face-art" viewBox={(teammate ? TEAMMATE_BOX : PLAIN_BOX)[size]} aria-hidden="true">
        <clipPath id={clip}>
          <path d={DOME} />
        </clipPath>
        <g className="face-body">
          {teammate && (
            <g className="face-antenna">
              <path className="face-mark-line" d="M16 7V4.8" />
              {tip}
            </g>
          )}
          <path className="face-dome" d={DOME} />
          {/* Twice the edge's width, clipped to the dome: a crisp 1px edge on the inside. */}
          <path className="face-rim" d={DOME} clipPath={`url(#${clip})`} />
          <Eyes mood={shown} />
          <Mouth mood={shown} />
        </g>
      </svg>
      {shown !== "awake" && shown !== "asleep" && <span className="face-badge" />}
    </span>
  );
}
