import { afterEach, expect, test } from "bun:test";
import type { BotView, DeviceSummary, MemoryRecall } from "@vidar/protocol";
import { botHue, deviceHue } from "./Face.tsx";
import { setLanguage } from "./i18n.tsx";
import { recallersByCard, recallTip } from "./memoryRecalls.ts";

afterEach(() => setLanguage("en"));

const bot = (fields: Partial<BotView>): BotView =>
  ({ id: "b1", name: "fan", handle: "fan", state: "listening", ...fields }) as BotView;

const device = { id: "d1", createdAt: "2026-12-01T00:00:00.000Z" } as DeviceSummary;

const recall = (memoryId: string, by: string, count: number, lastAt: string): MemoryRecall => ({
  memoryId,
  by,
  count,
  lastAt,
});

test("each card gets its recallers in the service's order, in each bot's colour; removed bots are left out", () => {
  const fan = bot({});
  const box = bot({ id: "b2", name: "klima", handle: "klima", deviceId: "d1" });
  const byCard = recallersByCard(
    [
      recall("m1", "b2", 5, "2026-12-16T10:00:00.000Z"),
      recall("m1", "direct", 2, "2026-12-15T10:00:00.000Z"),
      recall("m1", "b-gone", 9, "2026-12-14T10:00:00.000Z"),
      recall("m2", "b1", 1, "2026-12-13T10:00:00.000Z"),
    ],
    [fan, box],
    [device],
  );
  expect(byCard.get("m1")).toEqual([
    { by: "b2", name: "klima", hue: deviceHue([device], "d1"), count: 5, lastAt: "2026-12-16T10:00:00.000Z" },
    { by: "direct", name: "Vidar chat", count: 2, lastAt: "2026-12-15T10:00:00.000Z" },
  ]);
  expect(byCard.get("m2")).toEqual([
    { by: "b1", name: "fan", hue: botHue(fan, [device]), count: 1, lastAt: "2026-12-13T10:00:00.000Z" },
  ]);
  expect(byCard.get("m3")).toBeUndefined();
});

test("a face's tooltip names the recaller, how often and when last, in the app's language", () => {
  const [fan] =
    recallersByCard([recall("m1", "b1", 3, "2026-12-16T10:00:00.000Z")], [bot({})], []).get("m1") ?? [];
  if (!fan) throw new Error("no recaller");
  expect(recallTip(fan, "12:30")).toBe("fan · 3 times · last 12:30");
  expect(recallTip({ ...fan, count: 1 }, "Mon")).toBe("fan · 1 time · last Mon");
  setLanguage("tr");
  expect(recallTip(fan, "12:30")).toBe("fan · 3 kez · son 12:30");
});
