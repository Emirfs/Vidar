import { afterEach, beforeEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { publicPem, signManifest } from "@vidar/devices";
import { FakeBroker, FakeDevice, FakeFieldBox } from "@vidar/devices/testing";
import { FakeTelegram } from "@vidar/gateways/testing";
import { memorySecretStore, type SecretStore } from "@vidar/llm";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { deviceEventText, keySecret, SIGNING_SECRET } from "./esp-devices.ts";
import type { RunningService } from "./server.ts";
import { connect, type FakeModel, hello, startTestService } from "./testing.ts";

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
const model: FakeModel = { calls: [], script: [] };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "vidar-devices-"));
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
      updateTiming: { pollMs: 10, rebootTimeoutMs: 3_000, confirmTimeoutMs: 3_000, healthTimeoutMs: 1_000 },
      cameraQuietMs: 100,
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

/** A client with a device added and Vidar listening for it on the broker. */
async function withDevice() {
  const client = await connect(service.port);
  client.send(hello);
  expect((await client.next("state")).state.devices).toEqual({ list: [], brokers: [], signingKey: false });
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

  // With no chat and no account there is no model for a device chat yet.
  expect(await client.request({ type: "device_chat", deviceId: DEVICE })).toMatchObject({
    ok: false,
    error: expect.stringContaining("add an account"),
  });
  // Without any chat, a device chat takes the first model the accounts offer, as a new chat in the app does.
  model.offered = [{ ref: "fake/echo-1", provider: "fake", id: "echo-1", name: "Echo" }];
  const opened = await client.request({ type: "device_chat", deviceId: DEVICE });
  delete model.offered;
  expect(opened.ok).toBe(true);
  const empty = await client.next("state", (s) =>
    s.state.devices.list.some((d) => d.chatId === opened.createdId),
  );
  expect(empty.state.chats.find((c) => c.id === opened.createdId)).toMatchObject({
    title: "📟 Klima (MHI)",
    model: "fake/echo-1",
  });
  // Opening it empty calls no model.
  expect(model.calls).toHaveLength(0);

  expect(await client.request({ type: "device_remove", deviceId: DEVICE })).toMatchObject({ ok: true });
  expect(await secrets.get(keySecret(DEVICE))).toBeNull();
  expect(
    await client.request({ type: "device_add", deviceId: "fa/0", label: "Bad", keyHex: KEY_HEX }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("device id") });
  client.close();
});

/** A board behind the MQTT fake that behaves like field-device's firmware. */
async function fieldBox(id: string, key: Buffer, box: FakeFieldBox): Promise<FakeDevice> {
  const device = new FakeDevice({ id, key, broker: broker.broker, handle: (m, emit) => box.handle(m, emit) });
  boards.push(device);
  await device.start();
  return device;
}

test("a field box shows its board and status, answers requests and takes a photo", async () => {
  const ARM = "fa-0000a11e";
  const ARM_HEX = "33".repeat(32);
  const client = await connect(service.port);
  client.send(hello);
  await client.next("state");
  const file = join(dir, "devices.json");
  mkdirSync(join(dir, "fw_releases"));
  writeFileSync(
    file,
    JSON.stringify({
      [DEVICE]: { key: KEY_HEX, label: "mhi-vrf-gateway", name: "Klima (MHI)", board: "mhi" },
      [ARM]: { key: ARM_HEX, label: "field-arm", name: "Arm" },
    }),
  );
  await client.request({ type: "device_import", path: file });
  const imported = await client.next(
    "state",
    (s) => s.state.devices.list.length === 2 && s.state.devices.list.every((d) => d.info?.board),
  );
  expect(imported.state.devices.list.map((d) => [d.label, d.info?.board])).toEqual([
    ["Arm", "arm"],
    ["Klima (MHI)", "mhi"],
  ]);
  expect(imported.state.devices.releasesDir).toBe(join(dir, "fw_releases"));
  await until(() => broker.subscribers(`fieldai/${DEVICE}/up`) === 1);

  const mhi = new FakeFieldBox({ board: "mhi", id: DEVICE });
  await fieldBox(DEVICE, KEY, mhi);
  const refreshed = await client.request({ type: "device_refresh", deviceId: DEVICE });
  expect(refreshed.reply).toMatchObject({ esp: { version: "0.6.5" }, stm: { device: "mhi-vrf-stm32" } });
  const stored = await client.next("state", (s) =>
    s.state.devices.list.some((d) => d.info?.status !== undefined),
  );
  const row = stored.state.devices.list.find((d) => d.id === DEVICE);
  expect(row?.info).toMatchObject({ board: "mhi", firmware: "0.6.5", ssid: "site-wifi" });
  expect(row?.info?.status?.stm).toMatchObject({ version: "0.2.9", din_idle_high: true });

  const shown = await client.request({
    type: "device_request",
    deviceId: DEVICE,
    message: { type: "display", lines: ["Şantiye açık"], start: 3 },
  });
  expect(shown).toMatchObject({ ok: true, reply: { ok: true } });
  expect(mhi.oled[3]).toBe("Santiye acik");
  const scan = await client.request({
    type: "device_request",
    deviceId: DEVICE,
    message: { type: "wifi", op: "scan" },
  });
  expect(scan.reply?.visible).toHaveLength(2);
  // A raw firmware message is not one of the requests: the frame is refused before it reaches the board.
  client.send({ type: "device_request", id: "raw", deviceId: DEVICE, message: { type: "ota_begin" } });
  expect(await client.next("error")).toMatchObject({ code: "bad_frame" });
  expect(mhi.received.some((m) => m.type === "ota_begin")).toBe(false);

  const arm = new FakeFieldBox({ board: "arm", id: ARM, dropChunks: [0] });
  await fieldBox(ARM, Buffer.from(ARM_HEX, "hex"), arm);
  const moved = await client.request({
    type: "device_request",
    deviceId: ARM,
    message: { type: "arm", op: "move", deg: [5, null, null, 40] },
  });
  expect(moved.reply).toMatchObject({ ok: true, started: true });
  expect(arm.arm.deg).toEqual([5, 10, 20, 40]);
  const photo = await client.request({ type: "device_camera", deviceId: ARM, resolution: "SVGA" });
  expect(photo.ok).toBe(true);
  expect(photo.photo).toMatchObject({ width: 640, height: 480, size: arm.frame.length });
  expect(photo.photo?.dataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
  expect(readFileSync(photo.photo?.path as string).equals(arm.frame)).toBe(true);
  // Photos go to the device's home folder (ADR 0035).
  const photoPath = photo.photo?.path as string;
  expect(photoPath.startsWith(join(dir, "data", "device-homes"))).toBe(true);
  expect(basename(dirname(photoPath))).toBe("camera");
  client.close();
});

test("firmware goes up as a job with progress; the signing key is stored and never shown", async () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const client = await connect(service.port);
  client.send(hello);
  await client.next("state");
  const releases = join(dir, "fw_releases");
  mkdirSync(releases);
  const image = new Uint8Array(9_000).map((_, i) => (i * 3) & 0xff);
  writeFileSync(join(releases, "esp-0.7.0.bin"), image);
  writeFileSync(
    join(releases, "esp-0.7.0.manifest.json"),
    JSON.stringify(signManifest(pem, "esp", "0.7.0", image)),
  );
  writeFileSync(
    join(releases, "esp-arm-0.1.0.manifest.json"),
    JSON.stringify({ target: "esp-arm", version: "0.1.0" }),
  );
  const file = join(dir, "devices.json");
  writeFileSync(
    file,
    JSON.stringify({ [DEVICE]: { key: KEY_HEX, label: "x", name: "Klima", board: "mhi" } }),
  );
  await client.request({ type: "device_import", path: file });
  await until(() => broker.subscribers(`fieldai/${DEVICE}/up`) === 1);
  const box = new FakeFieldBox({ board: "mhi", id: DEVICE, publicKeyPem: publicPem(pem) });
  await fieldBox(DEVICE, KEY, box);

  const listed = await client.request({ type: "device_releases", deviceId: DEVICE });
  expect(listed.releases).toEqual([
    { kind: "esp", target: "esp", version: "0.7.0", size: 9_000, path: join(releases, "esp-0.7.0.bin") },
  ]);
  // Without a manifest an image needs the signing key.
  writeFileSync(join(dir, "loose.bin"), image);
  const unsigned = await client.request({
    type: "device_firmware",
    deviceId: DEVICE,
    kind: "esp",
    path: join(dir, "loose.bin"),
  });
  expect(unsigned).toMatchObject({ ok: false, error: expect.stringContaining("no signing key") });
  const boot = await client.request({
    type: "device_firmware",
    deviceId: DEVICE,
    kind: "stm-boot",
    path: join(dir, "loose.bin"),
  });
  expect(boot).toMatchObject({ ok: false, error: expect.stringContaining("signing key") });

  expect(
    await client.request({
      type: "device_firmware",
      deviceId: DEVICE,
      kind: "esp",
      path: join(releases, "esp-0.7.0.bin"),
    }),
  ).toMatchObject({ ok: true });
  const running = await client.next("state", (s) => s.state.devices.list[0]?.job?.state === "running");
  expect(running.state.devices.list[0]?.job).toMatchObject({ kind: "esp", target: "esp", version: "0.7.0" });
  const done = await client.next("state", (s) => s.state.devices.list[0]?.job?.state !== "running");
  expect(done.state.devices.list[0]?.job).toMatchObject({ state: "done", stage: "done" });
  expect(box.espVersion).toBe("0.7.0");
  const news = await client.next("device_event", (m) => m.event.name === "firmware");
  expect(news.event.data).toMatchObject({ kind: "esp", version: "0.7.0", ok: true });

  // The key file is read once into the credential store; the view only says there is one.
  const keyFile = join(dir, "signing.pem");
  writeFileSync(keyFile, pem);
  expect(await client.request({ type: "device_firmware_settings", signingKeyPath: keyFile })).toMatchObject({
    ok: true,
  });
  const keyed = await client.next("state", (s) => s.state.devices.signingKey);
  expect(JSON.stringify(keyed)).not.toContain("PRIVATE KEY");
  expect(await secrets.get(SIGNING_SECRET)).toBe(pem);
  writeFileSync(join(dir, "not-a-key.pem"), "hello");
  expect(
    await client.request({ type: "device_firmware_settings", signingKeyPath: join(dir, "not-a-key.pem") }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("PEM") });
  // With the key, a loose image is signed by Vidar for the board's target.
  expect(
    await client.request({
      type: "device_firmware",
      deviceId: DEVICE,
      kind: "esp",
      path: join(dir, "loose.bin"),
    }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("version") });
  expect(existsSync(join(dir, "data", "devices", DEVICE))).toBe(false);
  client.close();
});

test("a box's faults and STM watch facts are kept, explained, and Vidar tells it its board", async () => {
  const client = await connect(service.port);
  client.send(hello);
  await client.next("state");
  const file = join(dir, "devices.json");
  writeFileSync(file, JSON.stringify({ [DEVICE]: { key: KEY_HEX, name: "Klima (MHI)", board: "mhi" } }));
  await client.request({ type: "device_import", path: file });
  await until(() => broker.subscribers(`fieldai/${DEVICE}/up`) === 1);
  const mhi = new FakeFieldBox({ board: "mhi", id: DEVICE, espVersion: "0.7.0" });
  const device = await fieldBox(DEVICE, KEY, mhi);

  // Its STM is unpowered: it does not know its board yet and says so.
  device.event("online", {
    fw: "0.7.0",
    stm: { board: null, alive: false, frame: -1 },
    faults: ["F01", "F07"],
  });
  await until(() => mhi.stmBoard === "mhi");
  device.event("fault", {
    fault: {
      code: "F01",
      name: "stm_silent",
      active: true,
      since_s: 30,
      count: 3,
      detail: "no answer for 90 s",
    },
  });
  device.event("fault", { fault: { code: "F07", name: "board_unknown", active: false } });
  const state = await client.next("state", (s) =>
    s.state.devices.list.some(
      (d) => d.info?.faults?.length === 1 && d.info.faults[0]?.detail === "no answer for 90 s",
    ),
  );
  const info = state.state.devices.list.find((d) => d.id === DEVICE)?.info;
  expect(info?.faults?.[0]).toMatchObject({ code: "F01", name: "stm_silent", count: 3 });
  expect(info?.stm).toMatchObject({ board: "mhi" });
  // A heartbeat carries the codes only; the detail stays.
  device.event("heartbeat", { fw: "0.7.0", stm: { board: "mhi", alive: false }, faults: ["F01"] });
  device.event("heartbeat", { fw: "0.7.0", stm: { board: "mhi", alive: true }, faults: [] });
  await client.next("state", (s) => s.state.devices.list.some((d) => d.info?.faults?.length === 0));
  expect(mhi.received.filter((m) => m.type === "stm_watch")).toHaveLength(1);

  const status = await client.request({
    type: "device_request",
    deviceId: DEVICE,
    message: { type: "stm_watch", op: "status" },
  });
  expect(status.reply).toMatchObject({ ok: true, stm: { board: "mhi", device: "mhi-vrf-stm32" } });
  client.close();
});

test("fault, STM restore and STM restart events read as plain lines", () => {
  const at = new Date().toISOString();
  expect(
    deviceEventText("Klima", {
      name: "fault",
      at,
      data: { fault: { code: "F01", name: "stm_silent", active: true, detail: "no answer for 90 s" } },
    }),
  ).toStartWith("⚠️ Klima: F01 The STM32 does not answer (no answer for 90 s). Its supply");
  expect(
    deviceEventText("Klima", { name: "fault", at, data: { fault: { code: "F01", active: false } } }),
  ).toBe("✅ Klima: F01 cleared (The STM32 does not answer).");
  expect(
    deviceEventText("Klima", {
      name: "stm_recovery",
      at,
      data: { result: { ok: true, version: "0.3.0", ms: 41_200 } },
    }),
  ).toBe("🔧 Klima: the ESP put the last good STM app 0.3.0 back by itself (41 s).");
  expect(
    deviceEventText("Klima", {
      name: "stm_restarted",
      at,
      data: { cause: "watchdog", version: "0.3.0", by: "esp_nrst" },
    }),
  ).toBe("↻ Klima: the STM app 0.3.0 restarted (watchdog, the ESP reset it).");
});
