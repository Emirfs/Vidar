import { expect, test } from "bun:test";
import type { AccountView, RunEvent, RunStatus } from "@cockpit/protocol";
import { openDatabase } from "./db.ts";
import { DeviceAgents } from "./device-agents.ts";

type Quota = NonNullable<AccountView["quota"]>;
const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

/** A device agent over fakes: one device with a chat, a chat whose status the test drives. */
function setup(options: { quota?: Quota } = {}) {
  const db = openDatabase(":memory:");
  const device = {
    id: "fa-1",
    label: "Klima",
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
  const agents = new DeviceAgents({
    db,
    devices: {
      get: (id) => (id === device.id ? device : undefined),
      list: () => [device],
      deviceOfChat: (chatId) => (chatId === "c1" ? device : undefined),
    },
    chats: {
      send: async ({ text, controls }) => {
        sent.push({ text, ...(controls ? { approvals: controls.approvals } : {}) });
      },
      record: (_chatId, event) => recorded.push(event),
      statusOf: () => status,
    },
    chatOf: async () => "c1",
    quotaOf: () => quota,
    changed: () => {},
    goalStepMs: 5,
  });
  agents.start();
  const turn = async (next: RunStatus) => {
    status = next;
    agents.chatStatus("c1", next);
    await tick();
  };
  return {
    device,
    db,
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
  const { agents, sent, recorded } = setup();
  agents.event("fa-1", event("usb_host", { connected: true }));
  await tick();
  expect(sent).toEqual([]);

  agents.set({ deviceId: "fa-1", enabled: true });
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
  const { agents, sent, turn } = setup();
  agents.set({ deviceId: "fa-1", enabled: true });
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
  const { agents, sent, turn } = setup();
  agents.set({ deviceId: "fa-1", goal: "Decode the air conditioner's RF frames" });
  await tick();
  // A goal turns the agent on and starts at once.
  expect(agents.view("fa-1")).toMatchObject({ enabled: true, goalState: "active" });
  expect(sent[0]?.text).toContain("[Goal] New goal: Decode the air conditioner's RF frames");
  expect(sent[0]?.text).toContain("call device_goal");

  await turn("working");
  await turn("idle");
  expect(sent).toHaveLength(2);
  expect(sent[1]?.text).toContain("Go on with your goal");

  await turn("working");
  expect(agents.finishGoal("fa-1", "Frames decoded: MHI, 38 bits.")).toBe(true);
  await turn("idle");
  expect(sent).toHaveLength(2);
  expect(agents.view("fa-1")).toMatchObject({
    goalState: "done",
    goalSummary: "Frames decoded: MHI, 38 bits.",
  });
  expect(agents.finishGoal("fa-1", "again")).toBe(false);
});

test("past 80 % of the 5-hour window goal steps wait for the reset, while board events still wake it", async () => {
  const resetAt = new Date(Date.now() + 60 * 60_000).toISOString();
  const { agents, sent } = setup({
    quota: {
      observedAt: new Date().toISOString(),
      windows: [
        { minutes: 300, usedPercent: 85, resetAt },
        { minutes: 10_080, usedPercent: 40 },
      ],
    },
  });
  agents.set({ deviceId: "fa-1", goal: "Watch the bus" });
  await tick();
  expect(sent).toEqual([]);
  expect(agents.view("fa-1")).toMatchObject({ state: "slowed", slowedUntil: resetAt });

  agents.event("fa-1", event("usb_host", { connected: false }));
  await tick();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.text).toContain("[Board event] usb_host");
});

test("a paused agent keeps what arrives and gets it once it is unpaused", async () => {
  const { agents, sent } = setup();
  agents.set({ deviceId: "fa-1", enabled: true, paused: true });
  await agents.message("fa-1", "Read the OLED");
  await tick();
  expect(sent).toEqual([]);
  expect(agents.view("fa-1")).toMatchObject({ state: "paused", pending: 1 });
  agents.set({ deviceId: "fa-1", paused: false });
  await tick();
  expect(sent).toHaveLength(1);
});

test("the notebook keeps revisions and cards are added and updated; removing the device forgets them", () => {
  const { agents, db } = setup();
  expect(agents.notes("fa-1")).toEqual({ text: "", revision: 0 });
  expect(agents.writeNotes("fa-1", "# Klima\nMHI frames are 38 bits.")).toBe(1);
  expect(agents.writeNotes("fa-1", "# Klima\nMHI frames are 38 bits.")).toBe(1);
  expect(agents.writeNotes("fa-1", "# Klima\nMHI frames are 38 bits. Checksum: sum of bytes.")).toBe(2);
  expect(agents.readNotes("fa-1", 1).text).toBe("# Klima\nMHI frames are 38 bits.");
  expect(agents.readNotes("fa-1").versions.map((v) => v.revision)).toEqual([2, 1]);

  const card = agents.saveCard("fa-1", { title: "MHI RF", confidence: "guess", examples: ["52 AE C3"] });
  agents.saveCard("fa-1", {
    id: card.id,
    title: "MHI RF",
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

  agents.forget("fa-1");
  expect(db.listProtocolCards("fa-1")).toEqual([]);
  expect(db.getDeviceNotes("fa-1")).toBeUndefined();
});

test("while the board is offline goal steps wait, and its online event brings the goal back", async () => {
  const { agents, sent, turn, device } = setup();
  device.online = false;
  agents.set({ deviceId: "fa-1", goal: "Decode the frames" });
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
  const { agents, sent, turn } = setup();
  agents.set({ deviceId: "fa-1", goal: "Watch the bus" });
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
