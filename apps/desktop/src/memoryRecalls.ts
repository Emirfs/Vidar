/**
 * Who recalled a memory card, as its list row and its page show them: one face per bot (in the bot's colour)
 * or Vidar's own grey for the user's own chats and runs, latest first, each with how often and when last.
 */
import { type BotView, type DeviceSummary, DIRECT_RECALL, type MemoryRecall } from "@vidar/protocol";
import { botHue } from "./Face.tsx";
import { plural, t } from "./i18n.tsx";

export interface Recaller {
  /** The bot's id, or `direct`. */
  by: string;
  name: string;
  /** Absent: Vidar's own grey. */
  hue?: number;
  count: number;
  lastAt: string;
}

/**
 * Each card's recallers by its id, in the order the service sent them (latest first). A bot removed since is
 * left out: the service drops its rows with it, so only a list read before that can still name it.
 */
export function recallersByCard(
  recalls: readonly MemoryRecall[],
  bots: readonly BotView[],
  devices: readonly DeviceSummary[],
): Map<string, Recaller[]> {
  const byCard = new Map<string, Recaller[]>();
  for (const recall of recalls) {
    const bot = recall.by === DIRECT_RECALL ? undefined : bots.find((b) => b.id === recall.by);
    if (recall.by !== DIRECT_RECALL && !bot) continue;
    const recaller: Recaller = {
      by: recall.by,
      name: bot ? bot.name : t("Vidar chat"),
      ...(bot ? { hue: botHue(bot, devices) } : {}),
      count: recall.count,
      lastAt: recall.lastAt,
    };
    const list = byCard.get(recall.memoryId);
    if (list) list.push(recaller);
    else byCard.set(recall.memoryId, [recaller]);
  }
  return byCard;
}

/** A face's tooltip: "fan · 3 times · last 12:30"; `time` is the last recall as the list says it. */
export const recallTip = (recaller: Recaller, time: string): string =>
  t("{name} · {times} · last {time}", {
    name: recaller.name,
    times: plural(recaller.count, "{count} time", "{count} times"),
    time,
  });
