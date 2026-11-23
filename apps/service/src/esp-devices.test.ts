import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeBroker, FakeDevice } from "@cockpit/devices/testing";
import { FakeTelegram } from "@cockpit/gateways/testing";
import { type AssistantMessage, type CallRequest, memorySecretStore, type SecretStore } from "@cockpit/llm";
import { scriptedAnswer, toolCallBlock } from "@cockpit/llm/testing";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { keySecret } from "./esp-devices.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";

const owner = { id: 7001, first_name: "Owner" };
const DEVICE = "fa-0000beef";
const KEY_HEX = "11".repeat(32);
const KEY = Buffer.from(KEY_HEX, "hex");

let dir: string;
let db: ServiceDatabase;
let broker: FakeBroker;
let telegram: FakeTelegram;
let secrets: SecretStore;
let service: RunningService;
let boards: FakeDevice[];
const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-devices-"));
  db = openDatabase(":memory:");
  broker = await FakeBroker.start();
  telegram = new FakeTelegram();
  secrets = memorySecretStore();
  boards = [];
  model.calls = [];
  model.script = [];
  service = startTestService(db, dir, model, {
    secrets,
    telegram: { apiBase: telegram.url, pollSeconds: 1 },
    // A board is offline after 600 ms of silence here instead of 150 s.
    devices: {
      brokers: [broker.broker],
      offlineAfterMs: 600,
      watchdogMs: 50,
      retryMs: { min: 20, max: 100 },
    },
  }).service;
});

afterEach(async () => {
  for (const board of boards) board.stop();
  await service.stop();
  await telegram.stop();
  await broker.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function board(): Promise<FakeDevice> {
  const device = new FakeDevice({ id: DEVICE, key: KEY, broker: broker.broker });
  boards.push(device);
  await device.start();
  return device;
}

async function until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting.");
    await Bun.sleep(10);
  }
}

/** A client with a device added and cockpit listening for it on the broker. */
async function withDevice() {
  const client = await connect(service.port);
  client.send(hello);
  expect((await client.next("state")).state.devices).toEqual({ list: [], brokers: [] });
  expect(
    await client.request({ type: "device_add", deviceId: DEVICE, label: "Klima", keyHex: KEY_HEX }),
  ).toMatchObject({ ok: true });
  await until(() => broker.subscribers(`fieldai/${DEVICE}/up`) === 1);
  return client;
}

test("a device comes online, answers device_status, needs approval to change, and goes offline", async () => {
  const client = await withDevice();
  const added = await client.next("state", (s) => s.state.devices.list.length === 1);
  expect(added.state.devices.list[0]).toMatchObject({ id: DEVICE, label: "Klima", online: false });
  // The key is in the credential store only.
  expect(await secrets.get(keySecret(DEVICE))).toBe(KEY_HEX);
  expect(JSON.stringify(added)).not.toContain(KEY_HEX);
  expect(JSON.stringify(db.listEspDevices())).not.toContain(KEY_HEX);

  const device = await board();
  device.event("online");
  expect((await client.next("device_event")).event).toMatchObject({ name: "online", data: { fw: "0.6.5" } });
  const online = await client.next("state", (s) => s.state.devices.list[0]?.online === true);
  expect(online.state.devices.list[0]?.info).toMatchObject({
    firmware: "0.6.5",
    ssid: "test-wifi",
    rssi: -51,
  });

  // The agent reads the device without asking.
  model.script.push(
    scriptedAnswer(toolCallBlock("device_status", { device: "klima" }, { id: "s1" })),
    scriptedAnswer("It is fine."),
  );
  const chatId = (await client.request({ type: "chat_create", model: "fake/echo-1", text: "How is Klima?" }))
    .createdId as string;
  const status = await client.next(
    "chat_message",
    (m) => m.chatId === chatId && m.message.event?.kind === "tool_result",
  );
  expect(status.message.event).toMatchObject({ kind: "tool_result", ok: true });
  const output = status.message.event?.kind === "tool_result" ? status.message.event.output : "";
  expect(output).toContain("field-ai-esp");
  expect(output).toContain("field-ai-stm32");
  await client.next(
    "chat_message",
    (m) => m.message.role === "assistant" && m.message.text === "It is fine.",
  );
  expect(device.received.map((m) => m.cmd)).toEqual(["STATUS", "STM STATUS"]);

  // A read runs at once; a write waits for the user.
  model.script.push(
    scriptedAnswer([
      toolCallBlock("device_command", { cmd: "GPIO READ 5" }, { id: "c1" }),
      toolCallBlock("device_command", { cmd: "GPIO WRITE 5 1" }, { id: "c2" }),
    ]),
    scriptedAnswer("Pin 5 is high."),
  );
  await client.request({ type: "chat_send", chatId, text: "Set pin 5 high" });
  const approval = await client.next("chat_message", (m) => m.message.event?.kind === "approval");
  expect(approval.message.event).toMatchObject({
    kind: "approval",
    approvalId: "c2",
    tool: "device_command",
  });
  expect(approval.message.event?.kind === "approval" && approval.message.event.summary).toContain(
    "GPIO WRITE 5 1",
  );
  expect(device.received.map((m) => m.cmd)).toEqual(["STATUS", "STM STATUS", "GPIO READ 5"]);
  expect(await client.request({ type: "chat_answer", chatId, approvalId: "c2", allow: true })).toMatchObject({
    ok: true,
  });
  await client.next(
    "chat_message",
    (m) => m.message.role === "assistant" && m.message.text === "Pin 5 is high.",
  );
  expect(device.received.at(-1)).toMatchObject({ type: "cmd", cmd: "GPIO WRITE 5 1" });

  // The app sends commands from the firmware's list only.
  expect(await client.request({ type: "device_command", deviceId: DEVICE, cmd: "REBOOT" })).toMatchObject({
    ok: false,
    error: expect.stringContaining("does not accept"),
  });
  expect(await client.request({ type: "device_command", deviceId: DEVICE, cmd: "STATUS" })).toMatchObject({
    ok: true,
    reply: { kind: "status", device_id: DEVICE },
  });

  // Silence past the watchdog's limit makes it offline.
  device.stop();
  expect((await client.next("device_event", (e) => e.event.name === "offline")).deviceId).toBe(DEVICE);
  await client.next("state", (s) => s.state.devices.list[0]?.online === false);
  client.close();
});

/** A client with Telegram paired to `owner`. */
async function pairedClient() {
  const client = await connect(service.port);
  client.send(hello);
  await client.next("state");
  await client.request({ type: "telegram_set_token", token: telegram.token });
  await client.next("state", (s) => s.state.telegram.state === "connected");
  await client.request({ type: "gateway_pair", gateway: "telegram" });
  const code = (await client.next("state", (s) => s.state.telegram.pairingCode !== undefined)).state.telegram
    .pairingCode;
  telegram.say(owner, `/start ${code}`);
  await client.next("state", (s) => s.state.telegram.owner !== undefined);
  return client;
}

const inThread = (threadId: number | undefined, find: (text: string) => boolean) => () =>
  telegram.sentTo(owner.id).find((m) => m.threadId === threadId && find(m.text));

test("each device gets a Telegram topic whose messages go to the device's own chat", async () => {
  const client = await pairedClient();
  // A chat exists, so the device's chat has a model to use; its answer is in before the script fills.
  await client.request({ type: "chat_create", model: "fake/echo-1", text: "hi" });
  await client.next("chat_message", (m) => m.message.role === "assistant");
  await client.request({ type: "device_add", deviceId: DEVICE, label: "Klima", keyHex: KEY_HEX });

  const threadId = await telegram.waitFor(() => [...telegram.topics.keys()][0]);
  expect(telegram.topics.get(threadId)).toEqual({ chatId: owner.id, name: "📟 Klima" });
  await telegram.waitFor(inThread(threadId, (t) => t.includes("This topic is Klima's chat")));
  const on = await client.next("state", (s) => s.state.devices.list[0]?.telegramTopic === true);
  expect(on.state.telegram.deviceTopics).toEqual({ state: "on" });

  // Device news lands in the topic.
  await until(() => broker.subscribers(`fieldai/${DEVICE}/up`) === 1);
  const device = await board();
  device.event("online");
  await telegram.waitFor(inThread(threadId, (t) => t.startsWith("✅ Klima is online")));

  // What the owner writes in the topic goes to the device's chat, whose agent knows the device.
  model.script.push(
    scriptedAnswer(toolCallBlock("device_status", {}, { id: "s1" })),
    scriptedAnswer("Klima is fine."),
  );
  telegram.say(owner, "How is it?", { threadId });
  await telegram.waitFor(inThread(threadId, (t) => t.includes("Klima is fine.")));
  const linked = await client.next("state", (s) => s.state.devices.list[0]?.chatId !== undefined);
  const deviceChat = linked.state.devices.list[0]?.chatId as string;
  expect(linked.state.chats.find((c) => c.id === deviceChat)?.title).toBe("📟 Klima");
  // The Devices page's "Open device chat" opens the same chat.
  expect(await client.request({ type: "device_chat", deviceId: DEVICE })).toMatchObject({
    ok: true,
    createdId: deviceChat,
  });
  const system = model.calls.at(-1)?.context.systemPrompt ?? "";
  expect(system).toContain(`ESP device "Klima" (id ${DEVICE})`);
  expect(device.received.map((m) => m.cmd)).toEqual(["STATUS", "STM STATUS"]);

  // Its approvals come to the topic with buttons, not to the main conversation.
  model.script.push(
    scriptedAnswer(toolCallBlock("device_display", { lines: ["Merhaba ışık"] }, { id: "d1" })),
    scriptedAnswer("Shown."),
  );
  telegram.say(owner, "Show a greeting", { threadId });
  const ask = await telegram.waitFor(inThread(threadId, (t) => t.includes("needs approval")));
  expect(ask.text).toContain("Merhaba isik");
  expect(
    telegram.sentTo(owner.id).some((m) => m.threadId === undefined && m.text.includes("needs approval")),
  ).toBe(false);
  telegram.press(owner, ask.messageId, ask.keyboard[0]?.[0]?.callback_data as string);
  await telegram.waitFor(inThread(threadId, (t) => t.includes("Shown.")));
  expect(device.received.at(-1)).toMatchObject({
    type: "display",
    lines: ["Merhaba isik"],
    start: 2,
    clear: true,
  });

  // Going offline is told in the topic and noted in the device's chat.
  device.stop();
  await telegram.waitFor(inThread(threadId, (t) => t.startsWith("⚠️ Klima is offline")));
  client.send({ type: "chat_open", chatId: deviceChat, id: "h" });
  const history = await client.next("chat_history", (h) => h.chatId === deviceChat);
  expect(history.messages.some((m) => m.role === "note" && m.text.includes("offline"))).toBe(true);
  client.close();
});

test("without the bot's threaded mode, device news goes to the main chat with the device's name", async () => {
  telegram.topicsEnabled = false;
  const client = await pairedClient();
  await client.request({ type: "device_add", deviceId: DEVICE, label: "Klima", keyHex: KEY_HEX });
  const unavailable = await client.next(
    "state",
    (s) => s.state.telegram.deviceTopics?.state === "unavailable",
  );
  expect(unavailable.state.telegram.deviceTopics?.error).toContain("threaded mode");

  await until(() => broker.subscribers(`fieldai/${DEVICE}/up`) === 1);
  const device = await board();
  device.event("online");
  await telegram.waitFor(inThread(undefined, (t) => t.startsWith("[Klima] ✅ Klima is online")));
  client.close();
});

test("devices are imported from a devices.json or generated, keys never leave the credential store", async () => {
  const client = await connect(service.port);
  client.send(hello);
  await client.next("state");
  const file = join(dir, "devices.json");
  writeFileSync(
    file,
    JSON.stringify({
      [DEVICE]: { key: KEY_HEX, label: "mhi", name: "Klima (MHI)", alias: "klima" },
      "fa-0000cafe": { key: "22".repeat(32), label: "lg" },
    }),
  );
  expect(await client.request({ type: "device_import", path: file })).toMatchObject({
    ok: true,
    deviceIds: [DEVICE, "fa-0000cafe"],
  });
  const imported = await client.next("state", (s) => s.state.devices.list.length === 2);
  expect(imported.state.devices.list.map((d) => [d.label, d.aliases])).toEqual([
    ["Klima (MHI)", ["mhi", "klima"]],
    ["lg", []],
  ]);
  expect(await secrets.get(keySecret("fa-0000cafe"))).toBe("22".repeat(32));

  writeFileSync(file, JSON.stringify({ "fa-0000dead": { key: "secret-but-short", label: "x" } }));
  const refused = await client.request({ type: "device_import", path: file });
  expect(refused).toMatchObject({ ok: false, error: "The key of fa-0000dead is not 64 hex characters." });
  expect(JSON.stringify(refused)).not.toContain("secret-but-short");

  const { ok, createdId, deviceKey } = await client.request({ type: "device_generate", label: "New box" });
  expect(ok).toBe(true);
  expect(createdId).toMatch(/^fa-[0-9a-f]{8}$/);
  expect(deviceKey).toMatch(/^[0-9a-f]{64}$/);
  expect(await secrets.get(keySecret(createdId as string))).toBe(deviceKey as string);
  const listed = await client.next("state", (s) => s.state.devices.list.length === 3);
  expect(JSON.stringify(listed)).not.toContain(deviceKey as string);

  // Without any chat there is no model for a device chat yet.
  expect(await client.request({ type: "device_chat", deviceId: DEVICE })).toMatchObject({
    ok: false,
    error: expect.stringContaining("No model"),
  });
  await client.request({ type: "chat_create", model: "fake/echo-1", text: "hi" });
  await client.next("chat_message", (m) => m.message.role === "assistant");
  const opened = await client.request({ type: "device_chat", deviceId: DEVICE });
  expect(opened.ok).toBe(true);
  const empty = await client.next("state", (s) =>
    s.state.devices.list.some((d) => d.chatId === opened.createdId),
  );
  expect(empty.state.chats.find((c) => c.id === opened.createdId)).toMatchObject({ title: "📟 Klima (MHI)" });
  expect(model.calls).toHaveLength(1);

  expect(await client.request({ type: "device_remove", deviceId: DEVICE })).toMatchObject({ ok: true });
  expect(await secrets.get(keySecret(DEVICE))).toBeNull();
  expect(
    await client.request({ type: "device_add", deviceId: "fa/0", label: "Bad", keyHex: KEY_HEX }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("device id") });
  client.close();
});
