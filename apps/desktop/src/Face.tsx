/**
 * A teammate's face (ADR 0045): a soft tile in its own colour with two eyes; the eyes carry the mood (they
 * look aside while it works, close while it sleeps) and a dot in the corner the state's colour (live blue
 * working, amber waiting for you, grey asleep or offline). Bots and boxes wear it in the sidebar, on Home
 * and in the team strip. Styled under `.face` in `styles.css`.
 */
import type { BotState, BotView, DeviceSummary } from "@vidar/protocol";
import type { CSSProperties } from "react";
import { deviceHue } from "./DeviceIdentity.tsx";
import { msg } from "./i18n.tsx";

export type Mood = "busy" | "waiting" | "awake" | "asleep" | "offline";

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

/** A bot's colour: its box's for a device bot, else one picked by its handle, the same on every screen. */
export function botHue(bot: Pick<BotView, "handle" | "deviceId">, devices: readonly DeviceSummary[]): number {
  if (bot.deviceId) return deviceHue(devices, bot.deviceId);
  let sum = 0;
  for (const char of bot.handle) sum = (sum * 31 + char.charCodeAt(0)) % 360;
  return Math.round(sum / 30) * 30;
}

export function Face({
  hue,
  mood,
  size = "medium",
}: {
  /** Absent: Vidar's own grey (a run or a chat with no bot behind it). */
  hue?: number;
  mood: Mood;
  size?: "small" | "medium" | "large";
}) {
  return (
    <span
      className="face"
      data-size={size}
      data-mood={mood}
      data-plain={hue === undefined || undefined}
      style={hue === undefined ? undefined : ({ "--face-hue": hue } as CSSProperties)}
      aria-hidden="true"
    >
      {mood !== "awake" && <span className="face-dot" />}
    </span>
  );
}
