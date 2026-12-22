import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AccountView, OWNER_USER_ID, type RunEvent, type RunStatus } from "@vidar/protocol";
import { BotManager } from "./bots.ts";
import { type ChatMessageRow, openDatabase, type ServiceDatabase } from "./db.ts";
import { DeviceAgents, OWNER_TALK_MS } from "./device-agents.ts";
import { DeviceHomes } from "./device-homes.ts";

type Quota = NonNullable<AccountView["quota"]>;
const tick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A device agent over fakes: one device with a chat, a chat whose status the test drives. The agent is the
 * device's bot (ADR 0032), so this is a `BotManager` behind `DeviceAgents`, as in the service.
 */
async function setup(
  options: {
    quota?: Quota;
    before?: (db: ServiceDatabase) => void;
    homes?: DeviceHomes;
    clearChat?: (chatId: string) => void;
    eventGatherMs?: number;
    now?: () => number;
    /** The bots' clock (the device agents keep their own `now`). */
    botNow?: () => number;
    /** Collects what reaches the owner's inbox. */
    inbox?: unknown[];
  } = {},
) {
  const db = openDatabase(":memory:");
  options.before?.(db);
  const device = {
    id: "fa-1",
    label: "Lab",
    aliases: [],
    createdAt: "2026-11-27T00:00:00.000Z",
    online: true,
    topics: {},
    chatId: "c1",
  };
  const sent: { text: string; approvals?: string }[] = [];
  const recorded: RunEvent[] = [];
  let status: RunStatus = "idle";
  let quota = options.quota;
  const bots = new BotManager({
    db,
    dataDir: mkdtempSync(join(tmpdir(), "vidar-device-agents-")),
    chats: {
      create: () => "c-new",
      send: async ({ text, controls }) => {
        sent.push({ text, ...(controls ? { approvals: controls.approvals } : {}) });
      },
      record: (_chatId, event) => recorded.push(event),
      statusOf: () => status,
      exists: (chatId) => chatId === "c1",
    },
    tasks: { views: () => [], set: () => {}, move: () => {}, isJira: () => false },
    inbox: { add: (item) => options.inbox?.push(item) },
    devices: {
      get: (id) => (id === device.id ? device : undefined),
      setChat: () => {},
    },
    quotaOf: () => quota,
    changed: () => {},
    goalStepMs: 5,
    eventGatherMs: options.eventGatherMs ?? 0,
    ...(options.botNow ? { now: options.botNow } : {}),
  });
  bots.start();
  const agents = new DeviceAgents({
    db,
    devices: {
      get: (id) => (id === device.id ? device : undefined),
      list: () => [device],
    },
    bots,
    ...(options.homes ? { homes: options.homes } : {}),
    ...(options.clearChat ? { clearChat: options.clearChat } : {}),
    ...(options.now ? { now: options.now } : {}),
    modelFor: async () => ({ model: "fake/one" }),
    changed: () => {},
  });
  await agents.start();
  const turn = async (next: RunStatus) => {
    status = next;
    bots.chatStatus("c1", next);
    await tick();
  };
  return {
    device,
    db,
    bots,
    agents,
    sent,
    recorded,
    turn,
    setQuota: (next: Quota | undefined) => {
      quota = next;
    },
  };
}

const event = (name: string, data: Record<string, unknown> = {}) => ({
  name,
  at: new Date().toISOString(),
  data,
});

test("a board event wakes an agent that is on, in YOLO, and says why; heartbeats and an agent that is off wake nobody", async () => {
  const { agents, sent, recorded } = await setup();
  agents.event("fa-1", event("usb_host", { connected: true }));
  await tick();
  expect(sent).toEqual([]);

  await agents.set({ deviceId: "fa-1", enabled: true });
  agents.event("fa-1", event("heartbeat"));
  agents.event("fa-1", event("usb_host", { connected: true }));
  await tick();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ approvals: "yolo" });
  expect(sent[0]?.text).toContain('[Board event] usb_host: {"connected":true}');
  expect(recorded).toEqual([{ kind: "wake", trigger: "event", text: expect.stringContaining("usb_host") }]);
  expect(agents.view("fa-1")).toMatchObject({ enabled: true, state: "listening", lastTrigger: "event" });
});

test("triggers that arrive while the agent works reach it together once its turn ends", async () => {
  const { agents, sent, turn } = await setup();
  await agents.set({ deviceId: "fa-1", enabled: true });
  await turn("working");
  agents.event("fa-1", event("offline"));
  await agents.message("fa-1", "[Message from chat] What is the RSSI?");
  await tick();
  expect(sent).toEqual([]);
  expect(agents.view("fa-1")).toMatchObject({ state: "thinking", pending: 2 });

  await turn("idle");
  expect(sent).toHaveLength(1);
  expect(sent[0]?.text).toContain("[Board event] offline");
  expect(sent[0]?.text).toContain("[Message] [Message from chat] What is the RSSI?");
  expect(agents.view("fa-1").pending).toBe(0);
});

test("a goal goes on turn after turn until the agent says it is done", async () => {
  const { agents, sent, turn } = await setup();
  await agents.set({ deviceId: "fa-1", goal: "Decode the air conditioner's RF frames" });
  await tick();
  // A goal turns the agent on and starts at once.
  expect(agents.view("fa-1")).toMatchObject({ enabled: true, goalState: "active" });
  expect(sent[0]?.text).toContain("[Goal] New goal: Decode the air conditioner's RF frames");
  expect(sent[0]?.text).toContain("call bot_goal");

  await turn("working");
  await turn("idle");
  expect(sent).toHaveLength(2);
  expect(sent[1]?.text).toContain("Go on with your goal");

  await turn("working");
  expect(() => agents.finishGoal("fa-1", "Frames decoded: 38 bits.", [])).toThrow(
    "Not done: no proof for 1. Decode the air conditioner's RF frames",
  );
  expect(
    agents.finishGoal("fa-1", "Frames decoded: 38 bits.", [
      { criterion: 1, evidence: "protocols/rf-remote.xlsx, 12 commands verified on the bus" },
    ]),
  ).toContain("went to the owner");
  await turn("idle");
  // In review the goal sends no steps: the owner decides.
  expect(sent).toHaveLength(2);
  expect(agents.view("fa-1")).toMatchObject({
    goalState: "review",
    goalSummary: "Frames decoded: 38 bits.",
    goalProof: [
      { criterion: "Decode the air conditioner's RF frames", evidence: expect.stringContaining("xlsx") },
    ],
  });
  expect(() => agents.finishGoal("fa-1", "again", [])).toThrow("no goal in progress");
});

test("a goal with criteria needs proof of each, goes to the owner with a report, and comes back with their note", async () => {
  const inbox: { kind: string; tone: string; title: string; botId?: string }[] = [];
  const { agents, bots, sent, turn } = await setup({ inbox });
  await agents.set({
    deviceId: "fa-1",
    goal: "Decode the VRF bus",
    criteria: ["Power on and off work from the board", "Set temperature works from the board"],
  });
  await tick();
  expect(sent[0]?.text).toContain("1. Power on and off work from the board");
  expect(sent[0]?.text).toContain("2. Set temperature works from the board");
  await turn("working");
  expect(() =>
    agents.finishGoal("fa-1", "Half of it", [{ criterion: 1, evidence: "unit answered A5 81" }]),
  ).toThrow("no proof for 2. Set temperature works from the board");
  agents.finishGoal("fa-1", "Both work", [
    { criterion: 1, evidence: "unit answered A5 81" },
    { criterion: 2, evidence: "camera/0901.jpg shows 24" },
  ]);
  await turn("idle");
  const view = agents.view("fa-1");
  expect(view.goalState).toBe("review");
  const report = readFileSync(view.goalReport as string, "utf8");
  expect(report).toContain("2. Set temperature works from the board\n   Proof: camera/0901.jpg shows 24");
  expect(inbox).toMatchObject([{ kind: "goal", tone: "waiting", botId: view.botId }]);

  // Sent back: the goal is active again and the bot hears why.
  bots.reviewGoal(view.botId as string, "back", "Fan speed is missing");
  await tick();
  expect(agents.view("fa-1")).toMatchObject({ goalState: "active", goalNote: "Fan speed is missing" });
  expect(agents.view("fa-1").goalProof).toBeUndefined();
  expect(sent.at(-1)?.text).toContain(
    "The owner sent your goal back: it is not done yet. They wrote: Fan speed is missing",
  );
  expect(() => bots.reviewGoal(view.botId as string, "approve")).toThrow("no goal waiting for your review");

  await turn("working");
  agents.finishGoal("fa-1", "Fan speed too", [
    { criterion: 1, evidence: "A5 81" },
    { criterion: 2, evidence: "photo" },
  ]);
  await turn("idle");
  bots.reviewGoal(view.botId as string, "approve");
  expect(agents.view("fa-1").goalState).toBe("done");
});

test("a test run closes itself once every criterion is proven, and the same goal can run again", async () => {
  const inbox: { kind: string; tone: string }[] = [];
  const { agents, sent, turn } = await setup({ inbox });
  const acceptance = { deviceId: "fa-1", goal: "Box acceptance test", criteria: ["STM answers"], test: true };
  await agents.set(acceptance);
  await tick();
  await turn("working");
  expect(agents.finishGoal("fa-1", "All good", [{ criterion: 1, evidence: "STM PING ok" }])).toContain(
    "the test passed",
  );
  await turn("idle");
  expect(agents.view("fa-1")).toMatchObject({ goalState: "done", goalTest: true });
  expect(inbox).toMatchObject([{ kind: "goal", tone: "ok" }]);

  const before = sent.length;
  await agents.set(acceptance);
  await tick();
  expect(agents.view("fa-1")).toMatchObject({ goalState: "active" });
  expect(agents.view("fa-1").goalProof).toBeUndefined();
  expect(sent).toHaveLength(before + 1);
});

test("ten goal steps with no progress make the goal stuck", async () => {
  const inbox: { kind: string; tone: string }[] = [];
  const { agents, bots, sent, turn } = await setup({ inbox });
  await agents.set({ deviceId: "fa-1", goal: "Find the checksum" });
  await tick();
  // Each step runs a tool (so it is not slowed as idle) but changes nothing the bot keeps.
  for (let i = 0; i < 12 && agents.view("fa-1").goalState === "active"; i++) {
    await turn("working");
    bots.chatMessage("c1", {
      seq: i,
      at: new Date().toISOString(),
      role: "event",
      text: "",
      event: { kind: "tool_call", callId: `t${i}`, name: "device_command", input: { cmd: "STM BUS STATS" } },
    });
    await turn("idle");
    await tick(20);
  }
  expect(agents.view("fa-1")).toMatchObject({
    goalState: "stuck",
    goalNote: expect.stringContaining("No progress in 10"),
  });
  // The first wake and ten steps; the eleventh step found nothing new and stopped.
  expect(sent).toHaveLength(11);
  expect(inbox).toMatchObject([{ kind: "goal", tone: "warning" }]);

  // Go on, with what to try: active again with a fresh count.
  bots.reviewGoal(agents.view("fa-1").botId as string, "back", "Try the XOR of bytes 1 to 4");
  await tick();
  expect(agents.view("fa-1").goalState).toBe("active");
  expect(sent.at(-1)?.text).toContain(
    "The owner says go on with your goal. They wrote: Try the XOR of bytes 1 to 4",
  );
});

test("past 80 % of the 5-hour window goal steps wait for the reset, while board events still wake it", async () => {
  const resetAt = new Date(Date.now() + 60 * 60_000).toISOString();
  const { agents, sent } = await setup({
    quota: {
      observedAt: new Date().toISOString(),
      windows: [
        { minutes: 300, usedPercent: 85, resetAt },
        { minutes: 10_080, usedPercent: 40 },
      ],
    },
  });
  await agents.set({ deviceId: "fa-1", goal: "Watch the bus" });
  await tick();
  expect(sent).toEqual([]);
  expect(agents.view("fa-1")).toMatchObject({ state: "slowed", slowedUntil: resetAt });

  agents.event("fa-1", event("usb_host", { connected: false }));
  await tick();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.text).toContain("[Board event] usb_host");
});

test("a paused agent keeps what arrives and gets it once it is unpaused", async () => {
  const { agents, sent } = await setup();
  await agents.set({ deviceId: "fa-1", enabled: true, paused: true });
  await agents.message("fa-1", "Read the OLED");
  await tick();
  expect(sent).toEqual([]);
  expect(agents.view("fa-1")).toMatchObject({ state: "paused", pending: 1 });
  await agents.set({ deviceId: "fa-1", paused: false });
  await tick();
  expect(sent).toHaveLength(1);
});

test("the notebook keeps revisions and cards are added and updated; removing the device forgets them", async () => {
  const { agents, db } = await setup();
  expect(agents.notes("fa-1")).toEqual({ text: "", revision: 0 });
  expect(agents.writeNotes("fa-1", "# Lab\nFrames are 38 bits.")).toBe(1);
  expect(agents.writeNotes("fa-1", "# Lab\nFrames are 38 bits.")).toBe(1);
  expect(agents.writeNotes("fa-1", "# Lab\nFrames are 38 bits. Checksum: sum of bytes.")).toBe(2);
  expect(agents.readNotes("fa-1", 1).text).toBe("# Lab\nFrames are 38 bits.");
  expect(agents.readNotes("fa-1").versions.map((v) => v.revision)).toEqual([2, 1]);

  const card = agents.saveCard("fa-1", { title: "RF remote", confidence: "guess", examples: ["52 AE C3"] });
  agents.saveCard("fa-1", {
    id: card.id,
    title: "RF remote",
    confidence: "partial",
    examples: ["52 AE C3", "52 AE C4"],
  });
  expect(agents.cards("fa-1")).toMatchObject([
    { id: card.id, confidence: "partial", examples: ["52 AE C3", "52 AE C4"] },
  ]);
  expect(agents.summary("fa-1")).toMatchObject({ notesRevision: 2, protocolCards: 1 });
  expect(() =>
    agents.saveCard("fa-1", { id: "nope", title: "x", confidence: "guess", examples: [] }),
  ).toThrow("No protocol card");
  // A card or a finding past the protocol's limits is refused, and the cards already there stay listed.
  expect(() =>
    agents.saveCard("fa-1", { title: "Bus", model: "x".repeat(81), confidence: "guess", examples: [] }),
  ).toThrow("model: ");
  expect(() =>
    agents.saveFinding("fa-1", card.id, {
      command: { name: "Power on", meaning: "Turns the unit on", frame: "A".repeat(1001), status: "guess" },
    }),
  ).toThrow("commands.0.frame: ");
  expect(agents.cards("fa-1")).toMatchObject([{ id: card.id, examples: ["52 AE C3", "52 AE C4"] }]);

  // A finding goes in at once as a guess; verified needs evidence; confirmed needs every command verified.
  agents.saveFinding("fa-1", card.id, {
    command: { name: "Power on", meaning: "Turns the unit on", frame: "52 AE C3", status: "guess" },
  });
  agents.saveFinding("fa-1", card.id, {
    field: { byte: "2", name: "Temperature", values: "0xC3=24", unit: "°C", status: "guess" },
  });
  expect(agents.cards("fa-1")[0]).toMatchObject({
    examples: ["52 AE C3", "52 AE C4"],
    commands: [{ name: "Power on", status: "guess" }],
    fields: [{ name: "Temperature" }],
  });
  expect(() =>
    agents.saveFinding("fa-1", card.id, {
      command: { name: "Power on", meaning: "Turns the unit on", status: "verified" },
    }),
  ).toThrow("Verified needs evidence");
  expect(() =>
    agents.saveCard("fa-1", { id: card.id, title: "RF remote", confidence: "confirmed", examples: [] }),
  ).toThrow("still guesses: Power on");
  agents.saveFinding("fa-1", card.id, {
    command: {
      name: "power on",
      meaning: "Turns the unit on",
      status: "verified",
      evidence: [{ kind: "camera", detail: "camera/2026-12-03-1402.jpg shows it on" }],
    },
  });
  // The same name replaces it, and the save that leaves the tables out keeps them.
  const confirmed = agents.saveCard("fa-1", {
    id: card.id,
    title: "RF remote",
    confidence: "confirmed",
    examples: ["52 AE C3"],
  });
  expect(confirmed.commands).toHaveLength(1);
  expect(confirmed.fields).toHaveLength(1);
  expect(confirmed.confidence).toBe("confirmed");
  // A new guess makes a confirmed card partial again.
  const partial = agents.saveFinding("fa-1", card.id, {
    command: { name: "Power off", meaning: "Turns the unit off", status: "guess" },
  });
  expect(partial.confidence).toBe("partial");
  expect(() => agents.saveCard("fa-1", { title: "Bus", confidence: "confirmed", examples: [] })).toThrow(
    "confirmed only with its commands",
  );

  agents.forget("fa-1");
  expect(db.listProtocolCards("fa-1")).toEqual([]);
  expect(db.getDeviceNotes("fa-1")).toBeUndefined();
});

test("while the board is offline goal steps wait, and its online event brings the goal back", async () => {
  const { agents, sent, turn, device } = await setup();
  device.online = false;
  await agents.set({ deviceId: "fa-1", goal: "Decode the frames" });
  await tick();
  // A new goal waits too: the board cannot answer.
  expect(sent).toEqual([]);
  expect(agents.view("fa-1").state).toBe("offline");

  device.online = true;
  agents.event("fa-1", event("online", { returned: true }));
  await tick();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.text).toContain("[Board event] online");
  expect(sent[0]?.text).toContain("Your goal, until it is done: Decode the frames");
  await turn("working");
  await turn("idle");
  expect(sent).toHaveLength(2);
  expect(sent[1]?.text).toContain("Go on with your goal");
});

test("an agent that waits gets its next goal step only after the wait", async () => {
  const { agents, sent, turn } = await setup();
  await agents.set({ deviceId: "fa-1", goal: "Watch the bus" });
  await tick();
  await turn("working");
  expect(agents.waitGoal("fa-1", 5, "a full cycle of the unit")).toBe(true);
  await turn("idle");
  expect(sent).toHaveLength(1);
  expect(agents.view("fa-1").waitUntil).toBeDefined();
  // A board event still wakes it at once.
  agents.event("fa-1", event("usb_host", { connected: true }));
  await tick();
  expect(sent).toHaveLength(2);
});

test("the device's agent is a bot: listed with the bots, under the technician, gone only with its device", async () => {
  const { agents, bots } = await setup();
  const bot = bots.botOfDevice("fa-1");
  expect(bot).toMatchObject({
    role: "device",
    handle: "lab",
    name: "Lab",
    deviceId: "fa-1",
    enabled: false,
  });
  expect(agents.view("fa-1").botId).toBe(bot?.id);
  expect(bots.chatOf(bot?.id ?? "")).toBe("c1");
  expect(() => bots.remove(bot?.id ?? "")).toThrow("goes with its device");
  expect(() =>
    bots.create({ name: "X", handle: "x", role: "device", job: "x", instructions: "", model: "fake/one" }),
  ).toThrow("made with its device");

  // A team set up afterwards takes the device bot under its technician.
  bots.createTeam("fake/one");
  const technician = bots.list().find((b) => b.role === "technician");
  expect(bots.botOfDevice("fa-1")?.leadId).toBe(technician?.id);

  bots.deviceRenamed("fa-1", "Lab North");
  expect(bots.botOfDevice("fa-1")).toMatchObject({ name: "Lab North", handle: "lab" });
  agents.forget("fa-1");
  expect(bots.botOfDevice("fa-1")).toBeUndefined();
});

test("a device agent from before device bots carries its settings over once", async () => {
  const { agents, bots } = await setup({
    before: (db) =>
      db.saveDeviceAgent({
        deviceId: "fa-1",
        enabled: true,
        paused: true,
        goal: "Decode the frames",
        goalState: "active",
        intervalMinutes: 30,
        updatedAt: "2026-11-27T00:00:00.000Z",
      }),
  });
  expect(bots.botOfDevice("fa-1")).toMatchObject({
    enabled: true,
    paused: true,
    goal: "Decode the frames",
    goalState: "active",
    intervalMinutes: 30,
  });
  expect(agents.view("fa-1")).toMatchObject({ enabled: true, state: "paused", intervalMinutes: 30 });
});

test("a device's notebook, cards, memory and bot live in its home folder (ADR 0035)", async () => {
  const root = mkdtempSync(join(tmpdir(), "vidar-agent-homes-"));
  const homes = new DeviceHomes({ root });
  // Written before homes: carried into the folder once at start.
  const { agents, bots, db } = await setup({
    homes,
    before: (db) => db.addDeviceNotes("fa-1", "# Old notes", "2026-11-27T00:00:00.000Z"),
  });
  const home = join(root, "lab");
  expect(readFileSync(join(home, "NOTES.md"), "utf8")).toBe("# Old notes");
  expect(bots.botOfDevice("fa-1")?.workspace).toBe(home);
  expect(agents.summary("fa-1").home).toBe(home);

  agents.writeNotes("fa-1", "# New notes");
  expect(readFileSync(join(home, "NOTES.md"), "utf8")).toBe("# New notes");
  expect(db.getDeviceNotes("fa-1")?.text).toBe("# New notes");
  // The bot may edit the file itself: what it wrote is the notebook.
  homes.writeNotes("fa-1", "# Edited as a file");
  expect(agents.notes("fa-1").text).toBe("# Edited as a file");
  expect(agents.readNotes("fa-1").text).toBe("# Edited as a file");

  agents.saveCard("fa-1", { title: "RF remote", examples: ["AA55"], confidence: "guess" });
  expect(existsSync(join(home, "protocols", "protocols.xlsx"))).toBe(true);

  const context = agents.context("fa-1");
  expect(context).toContain(`Your home folder is ${home}.`);
  expect(context).toContain("Rewrite MEMORY.md before your turn ends");
});

/** Stores a chat message in `c1` as the chat manager would. */
function store(db: ServiceDatabase, seq: number, at: string, message: Partial<ChatMessageRow>): void {
  db.appendChatMessage("c1", { seq, at, role: "user", text: "", ...message } as ChatMessageRow);
}

async function homeSetup(now: number) {
  const root = mkdtempSync(join(tmpdir(), "vidar-wake-homes-"));
  const cleared: string[] = [];
  const t = await setup({
    homes: new DeviceHomes({ root }),
    clearChat: (chatId) => cleared.push(chatId),
    now: () => now,
    before: (db) =>
      db.insertChat({
        id: "c1",
        title: "📟 Lab",
        ownerUserId: OWNER_USER_ID,
        model: "fake/one",
        createdAt: "2026-12-02T08:00:00.000Z",
        updatedAt: "2026-12-02T08:00:00.000Z",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        costIsEstimate: false,
        forward: false,
      }),
  });
  const botId = t.bots.botOfDevice("fa-1")?.id as string;
  return { ...t, cleared, botId };
}

const wakeEvent = (text: string) => ({
  role: "event" as const,
  event: { kind: "wake" as const, trigger: "event" as const, text },
});

test("a device bot's wake clears its conversation and brings its home's memory (ADR 0035)", async () => {
  const now = Date.parse("2026-12-02T12:00:00.000Z");
  const { agents, db, cleared, botId } = await homeSetup(now);
  store(db, 1, "2026-12-02T09:00:00.000Z", wakeEvent("online"));
  store(db, 2, "2026-12-02T09:00:00.000Z", { text: "online" });
  store(db, 3, "2026-12-02T09:00:05.000Z", { role: "assistant", text: "Board is fine." });
  const briefing = agents.prepareWake(botId, "c1");
  expect(cleared).toEqual(["c1"]);
  expect(briefing).toContain("MEMORY.md:");
  expect(briefing).toContain("your conversation was cleared");
  // Nothing said since the last clear: nothing to clear, the briefing still comes.
  store(db, 4, "2026-12-02T10:00:00.000Z", { role: "context", payload: { kind: "compacted", messages: [] } });
  store(db, 5, "2026-12-02T11:00:00.000Z", wakeEvent("usb_host"));
  expect(agents.prepareWake(botId, "c1")).toContain("MEMORY.md:");
  expect(cleared).toEqual(["c1"]);
  // Another bot's id, or a chat that is no device bot's, is left alone.
  expect(agents.prepareWake("someone-else", "c1")).toBeUndefined();
});

test("a wake from the home starts with who the device is: its board, site, what it drives, the owner's notes", async () => {
  const now = Date.parse("2026-12-02T12:00:00.000Z");
  const { agents, db, botId } = await homeSetup(now);
  db.saveSite({
    id: "s1",
    name: "North plant",
    customer: "Acme",
    address: "",
    contact: "",
    notes: "",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  db.saveBoxProfile({
    deviceId: "fa-1",
    siteId: "s1",
    system: "rooftop unit 2",
    notes: "Powered from the\nindoor unit.",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  const briefing = agents.prepareWake(botId, "c1") ?? "";
  expect(briefing.startsWith("--- Who you are ---")).toBe(true);
  expect(briefing).toContain("device:fa-1");
  expect(briefing).toContain("Site: North plant, Acme.");
  expect(briefing).toContain("It drives: rooftop unit 2.");
  expect(briefing).toContain("The owner's notes about it: Powered from the indoor unit.");
  // Its home's memory still follows.
  expect(briefing).toContain("MEMORY.md:");
});

test("while the owner talks with a device bot its wakes keep the conversation", async () => {
  const now = Date.parse("2026-12-02T12:00:00.000Z");
  const { agents, db, cleared, botId } = await homeSetup(now);
  store(db, 1, "2026-12-02T11:50:00.000Z", { text: "Why did it reboot?" });
  store(db, 2, "2026-12-02T11:50:10.000Z", { role: "assistant", text: "Brownout." });
  store(db, 3, "2026-12-02T11:59:00.000Z", wakeEvent("online"));
  store(db, 4, "2026-12-02T11:59:00.000Z", { text: "online" });
  expect(agents.prepareWake(botId, "c1")).toBeUndefined();
  expect(cleared).toEqual([]);
  // Once the owner has been quiet long enough, the next wake starts fresh.
  const later = await homeSetup(Date.parse("2026-12-02T11:50:00.000Z") + OWNER_TALK_MS + 1);
  store(later.db, 1, "2026-12-02T11:50:00.000Z", { text: "Why did it reboot?" });
  expect(later.agents.prepareWake(later.botId, "c1")).toContain("MEMORY.md:");
  expect(later.cleared).toEqual(["c1"]);
});

test("a board that keeps dropping off wakes its agent once, then after an hour with the count; other events still wake it", async () => {
  let now = Date.parse("2026-12-22T08:00:00.000Z");
  const { agents, sent, turn } = await setup({ botNow: () => now });
  await agents.set({ deviceId: "fa-1", enabled: true });
  const turnEnds = async () => {
    await turn("working");
    await turn("idle");
  };

  agents.event("fa-1", event("offline", { silentMs: 150_000 }));
  await tick();
  expect(sent).toHaveLength(1);
  await turnEnds();

  for (let i = 0; i < 2; i++) {
    now += 10 * 60_000;
    agents.event("fa-1", event("offline", { silentMs: 150_000 }));
  }
  await tick();
  expect(sent).toHaveLength(1);

  // A fault is told apart by its code: a new one wakes, the same one again does not.
  agents.event("fa-1", event("fault", { fault: { code: "F10", name: "esp_crash" } }));
  await tick();
  expect(sent).toHaveLength(2);
  await turnEnds();
  agents.event("fa-1", event("fault", { fault: { code: "F10", name: "esp_crash" } }));
  agents.event("fa-1", event("fault", { fault: { code: "F01", name: "stm_silent" } }));
  await tick();
  expect(sent).toHaveLength(3);
  expect(sent[2]?.text).toContain("F01");
  expect(sent[2]?.text).not.toContain("F10");
  await turnEnds();

  // An event that does not repeat by nature is never held.
  agents.event("fa-1", event("firmware", { ok: true }));
  await tick();
  agents.event("fa-1", event("firmware", { ok: true }));
  await tick();
  expect(sent).toHaveLength(4);
  await turnEnds();
  expect(sent).toHaveLength(5);
  await turnEnds();

  // Still dropping off an hour after the first wake: one more wake, with how many were held.
  now += 45 * 60_000;
  agents.event("fa-1", event("offline", { silentMs: 150_000 }));
  await tick();
  expect(sent).toHaveLength(6);
  expect(sent[5]?.text).toContain("offline:");
  expect(sent[5]?.text).toContain("(2 more of this event did not wake you since the last one");
  await turnEnds();

  // The wait doubles while it keeps coming: an hour later it is still held.
  now += 61 * 60_000;
  agents.event("fa-1", event("offline", { silentMs: 150_000 }));
  await tick();
  expect(sent).toHaveLength(6);
});

test("board events close together wake a device bot once", async () => {
  const { agents, sent } = await setup({ eventGatherMs: 30 });
  await agents.set({ deviceId: "fa-1", enabled: true });
  agents.event("fa-1", event("reset", { reason: "brownout" }));
  agents.event("fa-1", event("online", { fw: "0.6.5" }));
  agents.event("fa-1", event("heartbeat", { rssi: -60 }));
  await tick();
  expect(sent).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(sent).toHaveLength(1);
  expect(sent[0]?.text).toContain('reset: {"reason":"brownout"}\nonline: {"fw":"0.6.5"}');
  expect(sent[0]?.text).not.toContain("heartbeat");
});
