/**
 * Who a conversation is on Home's cards and in the sidebar's Home summary, and the first line of what it
 * says. Kept apart from `Home.tsx` so the summary's list (`sideNotices.ts`) can be tested without the app.
 */
import type { ChatSummary, RunSummary, WorkspaceState } from "@vidar/protocol";
import { botHue, deviceHue } from "./Face.tsx";

export type Source = { source: "run"; item: RunSummary } | { source: "chat"; item: ChatSummary };

/** Who a conversation is on its card: its bot or box by name and colour, else the conversation itself. */
export interface Who {
  name: string;
  /** What the conversation is about, under the name. */
  about: string;
  hue?: number;
}

export function whoOf({ source, item }: Source, workspace: WorkspaceState): Who {
  const devices = workspace.devices.list;
  if (source === "chat") {
    const bot = workspace.bots.find((b) => b.chatId === item.id);
    if (bot) return { name: bot.name, about: item.title, hue: botHue(bot, devices) };
    const device = devices.find((d) => d.chatId === item.id);
    if (device) return { name: device.label, about: item.title, hue: deviceHue(devices, device.id) };
    return { name: item.title, about: item.model.split("/").slice(1).join("/") || item.model };
  }
  return { name: item.title, about: item.model ?? item.engine };
}

export const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean) ?? "";
