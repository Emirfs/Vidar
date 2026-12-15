import { afterEach, beforeEach, expect, test } from "bun:test";
import type { DayItem, TodayView } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { NewInboxItem } from "./inbox.ts";
import { LEAD_WAIT_MS } from "./reach.ts";
import { type Commit, dayRange, plainSummary, shiftDay, TodayManager } from "./today.ts";

const DAY = "2026-12-14";
/** A local time on the test day. */
const at = (h: number, m = 0) => new Date(2026, 11, 14, h, m);
const iso = (h: number, m = 0) => at(h, m).toISOString();
const REPO = "C:\\GitHub\\vidar";
const FOLDER = `${REPO}\\apps`;

let db: ServiceDatabase;
let now: number;
let lead: { id: string; handle: string } | undefined;
let woken: { botId: string; text: string }[];
let inbox: NewInboxItem[];
let views: TodayView[];
let asked: string[];
let today: TodayManager;

beforeEach(() => {
  db = openDatabase(":memory:");
  now = at(10).getTime();
  lead = undefined;
  woken = [];
  inbox = [];
  views = [];
  asked = [];
  today = new TodayManager({
    db,
    boxes: () => [{ id: "box-1", label: "Klima" }],
    journal: (deviceId, day) =>
      deviceId === "box-1" && day === DAY
        ? { text: "# Journal, 14 Dec\n- 08:20 restarted the fan", at: at(8, 20) }
        : undefined,
    lead: () => lead,
    wake: (botId, text) => woken.push({ botId, text }),
    inbox: { add: (item: NewInboxItem) => inbox.push(item) },
    changed: (view) => views.push(view),
    repoOf: async (folder) => (folder.startsWith(REPO) ? REPO : undefined),
    commits: async (repo, from, to): Promise<Commit[]> => {
      asked.push(`${repo} ${from.toISOString()} ${to.toISOString()}`);
      return [{ at: iso(12), hash: "abc123", author: "Emir", subject: "feat: the Today page" }];
    },
    pulls: async (): Promise<DayItem[]> => [
      {
        at: iso(13),
        kind: "github",
        action: "opened",
        title: "owner/vidar#7 Today",
        url: "https://example.test/7",
      },
    ],
    now: () => now,
  });
});

afterEach(() => {
  today.stop();
  db.close();
});

/** A chat in `cwd` with the owner's prompt at `h` and the answer a minute later. */
function seedChat(id: string, h: number, prompt: string, cwd = FOLDER) {
  db.insertChat({
    id,
    title: `Chat ${id}`,
    ownerUserId: "owner",
    model: "fake/model",
    cwd,
    createdAt: iso(h),
    updatedAt: iso(h, 1),
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costIsEstimate: false,
    forward: false,
  });
  db.appendChatMessage(id, { seq: 1, at: iso(h), role: "user", text: prompt });
  db.appendChatMessage(id, { seq: 2, at: iso(h, 1), role: "assistant", text: `Done: ${prompt}` });
}

function seedDay() {
  seedChat("c1", 9, "add the Today page");
  // Yesterday's words are not today's.
  db.insertChat({
    id: "old",
    title: "Old",
    ownerUserId: "owner",
    model: "fake/model",
    createdAt: new Date(2026, 11, 13, 22).toISOString(),
    updatedAt: iso(9),
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costIsEstimate: false,
    forward: false,
  });
  db.appendChatMessage("old", {
    seq: 1,
    at: new Date(2026, 11, 13, 23).toISOString(),
    role: "user",
    text: "old work",
  });
  db.insertRun({
    id: "r1",
    cwd: FOLDER,
    engine: "vidar",
    ownerUserId: "owner",
    title: "Run r1",
    status: "idle",
    createdAt: iso(11),
    updatedAt: iso(11, 5),
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costIsEstimate: false,
    forward: false,
  });
  db.appendEvent("r1", {
    seq: 1,
    at: iso(11),
    event: { kind: "message", role: "user", text: "run the tests" },
  });
  db.appendEvent("r1", { seq: 2, at: iso(11, 1), event: { kind: "status", status: "working" } });
  db.appendEvent("r1", {
    seq: 3,
    at: iso(11, 2),
    event: {
      kind: "agent_message",
      messageId: "m1",
      direction: "out",
      peer: { kind: "bot", id: "b1", title: "@tester" },
      text: "please check the page",
    },
  });
  db.addDeviceEvent({
    deviceId: "box-1",
    at: iso(8),
    name: "offline",
    kind: "event",
    data: { silentMs: 1000 },
  });
  db.addDeviceEvent({
    deviceId: "box-1",
    at: iso(8, 5),
    name: "heartbeat",
    kind: "sample",
    data: { rssi: -60 },
  });
  db.saveIncident({
    id: "i1",
    title: "Klima offline",
    rule: "offline",
    severity: "warning",
    status: "resolved",
    deviceId: "box-1",
    evidence: "no heartbeat",
    steps: [{ at: iso(8, 30), by: "@tech", text: "power came back" }],
    count: 1,
    openedAt: iso(8, 1),
    updatedAt: iso(8, 30),
    resolvedAt: iso(8, 30),
  });
  db.day.addJiraActivity({ at: iso(15), key: "ABC-1", kind: "comment", text: "Done today", by: "you" });
  db.day.addJiraActivity({ at: iso(15, 5), key: "ABC-1", kind: "move", text: "Done", by: "you" });
}

test("a day runs from local midnight to the next, and only real days are days", () => {
  const { from, to } = dayRange(DAY);
  expect([from.getDate(), from.getHours()]).toEqual([14, 0]);
  expect([to.getDate(), to.getHours()]).toEqual([15, 0]);
  expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
  expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
  expect(() => dayRange("yesterday")).toThrow();
  expect(() => dayRange("2026-02-30")).toThrow();
});

test("the collector gathers the day's conversations, commits, boxes, Jira, GitHub and messages, oldest first", async () => {
  seedDay();
  const items = await today.collect(DAY);
  const kinds = new Set(items.map((i) => i.kind));
  for (const kind of [
    "prompt",
    "answer",
    "message",
    "commit",
    "box",
    "incident",
    "journal",
    "jira",
    "github",
  ] as const)
    expect(kinds.has(kind)).toBe(true);
  expect(items.some((i) => i.title === "old work")).toBe(false);
  expect(items.some((i) => i.title === "heartbeat")).toBe(false);
  expect(items.find((i) => i.kind === "prompt" && i.runId === "r1")).toMatchObject({
    title: "run the tests",
  });
  // Prompts in a repository's folder are put under its root, with the repository's commits.
  expect(items.find((i) => i.kind === "prompt" && i.chatId === "c1")).toMatchObject({
    folder: REPO,
    who: "Chat c1",
  });
  expect(items.find((i) => i.kind === "commit")).toMatchObject({
    title: "feat: the Today page",
    folder: REPO,
  });
  expect(items.find((i) => i.kind === "message")).toMatchObject({ title: "Run r1 → @tester" });
  expect(items.find((i) => i.kind === "box")).toMatchObject({ title: "offline", box: "Klima" });
  expect(items.filter((i) => i.kind === "incident").map((i) => i.action)).toEqual(["opened", "resolved"]);
  expect(items.filter((i) => i.kind === "jira").map((i) => i.title)).toEqual(["ABC-1", "ABC-1 → Done"]);
  // Commits are asked once per repository, for the day's range.
  const { from, to } = dayRange(DAY);
  expect(asked).toEqual([`${REPO} ${from.toISOString()} ${to.toISOString()}`]);
  expect(items).toEqual([...items].sort((a, b) => a.at.localeCompare(b.at)));
});

test("the owner's words lose the blocks apps wrap around them, and a prompt of nothing else is left out", async () => {
  seedChat(
    "w1",
    9,
    '<artifact-view-context artifact="a1"> {"mode":"canvas"} </artifact-view-context>\nmake the logo bigger',
  );
  seedChat("w2", 10, "<system-reminder>\nToday is …\n</system-reminder>");
  seedChat("w3", 11, "use <b>bold</b> here");
  const prompts = (await today.collect(DAY)).filter((i) => i.kind === "prompt").map((i) => i.title);
  expect(prompts).toEqual(["make the logo bigger", "use <b>bold</b> here"]);
});

test("without a lead the counted summary is kept at once; an empty day writes nothing", async () => {
  await today.make("2026-12-01");
  expect(db.day.summary("2026-12-01")).toBeUndefined();
  expect((await today.view("2026-12-01")).error).toBe("Nothing was recorded on this day.");
  expect(plainSummary([])).toBe("");

  seedDay();
  now = at(19).getTime();
  await today.make(DAY);
  const summary = db.day.summary(DAY);
  expect(summary).toMatchObject({ by: "vidar" });
  expect(summary?.text).toContain("## vidar");
  expect(summary?.text).toContain("## Klima");
  expect(summary?.text).toContain("## Jira");
  expect(views[0]?.making).toBe(true);
  expect(views.at(-1)).toMatchObject({ making: false, days: [DAY] });
  // Today's summary reaches the inbox (and through it the gateways).
  expect(inbox).toEqual([
    expect.objectContaining({ kind: "day", day: DAY, title: "Today's summary is ready" }),
  ]);
});

test("the lead writes the summary; if it does not within the wait, the counted list is kept", async () => {
  seedDay();
  lead = { id: "lead", handle: "lead" };
  await today.make(DAY);
  expect(woken).toHaveLength(1);
  expect(woken[0]?.text).toContain("in Turkish");
  expect(woken[0]?.text).toContain("id day:2026-12-14");
  expect(woken[0]?.text).toContain("### Folder vidar");
  expect((await today.view(DAY)).making).toBe(true);
  // Asking again while the lead writes does not wake it twice.
  await today.make(DAY);
  expect(woken).toHaveLength(1);

  today.publish(DAY, "Bugün Today sayfası eklendi.\n\n## vidar\n- Sayfa yapıldı", "@lead");
  expect(db.day.summary(DAY)).toMatchObject({ by: "@lead", text: expect.stringContaining("Sayfa yapıldı") });
  expect((await today.view(DAY)).making).toBe(false);
  expect(inbox).toHaveLength(1);

  // The next ask goes unanswered: after the wait the service's count is kept.
  await today.make(DAY);
  expect(woken).toHaveLength(2);
  now += LEAD_WAIT_MS - 60_000;
  await today.tick();
  expect(db.day.summary(DAY)?.by).toBe("@lead");
  now += 60_000;
  await today.tick();
  expect(db.day.summary(DAY)?.by).toBe("vidar");
  expect((await today.view(DAY)).making).toBe(false);
});

test("today's summary is made by itself once a day after its time, and the switch turns it off", async () => {
  seedDay();
  today.setSettings({ autoTime: "17:30" });
  now = at(17).getTime();
  await today.tick();
  expect(db.day.summary(DAY)).toBeUndefined();
  now = at(17, 31).getTime();
  await today.tick();
  expect(db.day.summary(DAY)?.by).toBe("vidar");
  const made = db.day.summary(DAY)?.madeAt;
  now = at(20).getTime();
  await today.tick();
  expect(db.day.summary(DAY)?.madeAt).toBe(made as string);

  // The next day, with the switch off: nothing.
  today.setSettings({ autoOn: false });
  now = new Date(2026, 11, 15, 19).getTime();
  seedChat("c2", 9 + 24, "next day");
  await today.tick();
  expect(db.day.summary("2026-12-15")).toBeUndefined();
  expect(today.settings()).toEqual({ autoOn: false, autoTime: "17:30", morningInclude: false });
});

test("the morning report gets the previous day's summary only when the owner wants it", async () => {
  db.day.saveSummary({ day: DAY, text: "## vidar\n- Sayfa yapıldı", madeAt: iso(18), by: "@lead" });
  now = new Date(2026, 11, 15, 9).getTime();
  expect(today.morningPart()).toBeUndefined();
  today.setSettings({ morningInclude: true });
  expect(today.morningPart()).toContain("Sayfa yapıldı");
  expect(today.morningPart()).toContain(DAY);
  // A day without a summary adds nothing.
  now = new Date(2026, 11, 17, 9).getTime();
  expect(today.morningPart()).toBeUndefined();
});

test("a summary of an earlier day does not reach the inbox", async () => {
  seedDay();
  now = new Date(2026, 11, 16, 9).getTime();
  await today.make(DAY);
  expect(db.day.summary(DAY)?.by).toBe("vidar");
  expect(inbox).toEqual([]);
});
