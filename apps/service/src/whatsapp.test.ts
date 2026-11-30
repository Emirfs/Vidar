import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webhookSignature } from "@cockpit/gateways";
import {
  FakeGraphApi,
  FakeTelegram,
  FakeWhatsAppLink,
  waitFor,
  webhookPayload,
} from "@cockpit/gateways/testing";
import { type AssistantMessage, type CallRequest, memorySecretStore, type SecretStore } from "@cockpit/llm";
import type { WhatsAppView } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService, voiceStubs } from "./testing.ts";
import { CLOUD_SECRET } from "./whatsapp.ts";

// Made-up numbers in the format Meta uses (country code, no plus).
const OWNER = "15550001111";
const STRANGER = "15550002222";
const SELF = "15550003333@s.whatsapp.net";
const APP_SECRET = "app-secret-for-tests";
const VERIFY_TOKEN = "verify-token-for-tests";
const WEBHOOK_PATH = "/webhooks/whatsapp";

let dir: string;
let db: ServiceDatabase;
let graph: FakeGraphApi;
let telegram: FakeTelegram;
let service: RunningService;
let secrets: SecretStore;
let links: FakeWhatsAppLink[];
let nextIncoming = 1;
const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-whatsapp-"));
  db = openDatabase(":memory:");
  graph = new FakeGraphApi();
  telegram = new FakeTelegram();
  secrets = memorySecretStore();
  links = [];
  model.calls = [];
  model.script = [];
  service = startTestService(db, dir, model, {
    secrets,
    telegram: { apiBase: telegram.url, pollSeconds: 1 },
    whatsapp: {
      cloudApiBase: graph.url,
      baileys: (events) => {
        const link = new FakeWhatsAppLink(events);
        links.push(link);
        return link;
      },
    },
    voice: voiceStubs(dir),
  }).service;
});

afterEach(async () => {
  await service.stop();
  await graph.stop();
  await telegram.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const webhook = () => `http://127.0.0.1:${service.port}${WEBHOOK_PATH}`;

/** Meta delivering a webhook call, signed with `secret`. */
function deliver(payload: string, secret = APP_SECRET): Promise<Response> {
  return fetch(webhook(), {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": webhookSignature(secret, payload) },
    body: payload,
  });
}

const say = (from: string, text: string, replyTo?: string) =>
  deliver(
    webhookPayload(graph.phoneNumberId, {
      from,
      id: `wamid.in${nextIncoming++}`,
      text,
      ...(replyTo ? { replyTo } : {}),
    }),
  );

const cloud = {
  adapter: "cloud",
  phoneNumberId: "1100220033",
  appSecret: APP_SECRET,
  verifyToken: VERIFY_TOKEN,
  webhookPath: WEBHOOK_PATH,
};

/** The WhatsApp view right after `cloudPaired` paired OWNER. */
let pairedView: WhatsAppView | undefined;

/** A client with the Cloud API connected and paired to OWNER. */
async function cloudPaired() {
  const client = await connect(service.port);
  client.send(hello);
  await client.next("state");
  const ack = await client.request({ type: "whatsapp_connect", connect: { ...cloud, token: graph.token } });
  expect(ack).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.whatsapp.state === "connected");
  await client.request({ type: "gateway_pair", gateway: "whatsapp" });
  const code = (await client.next("state", (s) => s.state.whatsapp.pairingCode !== undefined)).state.whatsapp
    .pairingCode;
  expect((await say(OWNER, `/start ${code}`)).status).toBe(200);
  pairedView = (await client.next("state", (s) => s.state.whatsapp.owner !== undefined)).state.whatsapp;
  return client;
}

/** A client with the fake Baileys link connected to the account SELF, owner unpaired (its own chat). */
async function baileysLinked() {
  const client = await connect(service.port);
  client.send(hello);
  await client.next("state");
  expect(await client.request({ type: "whatsapp_connect", connect: { adapter: "baileys" } })).toMatchObject({
    ok: true,
  });
  const link = await waitFor(() => links[0]);
  link.status({ state: "qr", qr: "2@fake-qr-payload" });
  link.status({ state: "connected", account: { chat: SELF, name: "Me" } });
  await client.next("state", (s) => s.state.whatsapp.state === "connected");
  return { client, link };
}

const textTo = (to: string, find: (text: string) => boolean) => () => graph.textsTo(to).find(find);

test("the Cloud API is checked with Meta, keeps its secrets in the credential store and answers Meta's webhook handshake", async () => {
  const client = await connect(service.port);
  client.send(hello);
  expect((await client.next("state")).state.whatsapp).toMatchObject({
    state: "not_configured",
    selfChat: false,
  });

  expect(
    await client.request({ type: "whatsapp_connect", connect: { ...cloud, token: "wrong" } }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("Meta did not accept") });
  expect(
    await client.request({ type: "whatsapp_connect", connect: { ...cloud, token: graph.token } }),
  ).toMatchObject({ ok: true });
  const connected = await client.next("state", (s) => s.state.whatsapp.state === "connected");
  expect(connected.state.whatsapp).toMatchObject({
    adapter: "cloud",
    account: "cockpit test · +1 555-0100",
    phoneNumberId: "1100220033",
    webhookPath: WEBHOOK_PATH,
  });
  for (const secret of [graph.token, APP_SECRET, VERIFY_TOKEN])
    expect(JSON.stringify(connected)).not.toContain(secret);
  expect(JSON.parse((await secrets.get(CLOUD_SECRET)) ?? "{}")).toMatchObject({
    token: graph.token,
    appSecret: APP_SECRET,
    verifyToken: VERIFY_TOKEN,
  });
  expect(
    (await client.next("status", (s) => s.status.gateways.includes("whatsapp"))).status.gateways,
  ).toEqual(["whatsapp"]);

  // Meta's subscription handshake: the challenge comes back only for the right verify token.
  const verify = (token: string) =>
    fetch(`${webhook()}?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=4242`);
  const good = await verify(VERIFY_TOKEN);
  expect([good.status, await good.text()]).toEqual([200, "4242"]);
  expect((await verify("guess")).status).toBe(403);

  // A delivery not signed with the app secret changes nothing.
  const forged = webhookPayload(graph.phoneNumberId, { from: STRANGER, id: "wamid.x", text: "/status" });
  expect((await deliver(forged, "not-the-secret")).status).toBe(401);
  const unsigned = await fetch(webhook(), { method: "POST", body: forged });
  expect(unsigned.status).toBe(401);

  expect(await client.request({ type: "whatsapp_remove" })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.whatsapp.state === "not_configured");
  expect(await secrets.get(CLOUD_SECRET)).toBeNull();
  expect((await deliver(forged)).status).toBe(404);
  client.close();
});

test("only the number that sent the pairing code is heard, and its text reaches a chat whose answer comes back", async () => {
  const client = await cloudPaired();
  expect(pairedView).toMatchObject({ owner: "Owner", selfChat: false });
  await waitFor(textTo(OWNER, (t) => t.startsWith("Paired with cockpit")));

  expect((await say(STRANGER, "/status")).status).toBe(200);
  await say(OWNER, "/status");
  await waitFor(textTo(OWNER, (t) => t.startsWith("cockpit service")));
  expect(graph.textsTo(STRANGER)).toEqual([]);

  await client.request({ type: "chat_create", model: "fake/echo-1", text: "first" });
  await waitFor(textTo(OWNER, (t) => t.startsWith('Chat "first" answered')));
  await say(OWNER, "What is new?");
  // WhatsApp cannot edit messages: the answer arrives once, whole, with no "Thinking…" before it.
  expect(await waitFor(textTo(OWNER, (t) => t.startsWith("echo: What is new?")))).toBe(
    "echo: What is new? (1)",
  );
  expect(graph.textsTo(OWNER).filter((t) => t === "Thinking…")).toEqual([]);

  expect(await client.request({ type: "gateway_test", gateway: "whatsapp" })).toMatchObject({ ok: true });
  await waitFor(textTo(OWNER, (t) => t.startsWith("Test message from cockpit")));
  client.close();
});

test("an approval comes with numbered choices, and replying with a number answers it", async () => {
  const client = await cloudPaired();
  await client.request({ type: "run_start", engine: "claude", prompt: "Deploy it" });
  await waitFor(
    textTo(
      OWNER,
      (t) => t === 'Run "Deploy it" needs approval:\nBash: echo hi\n\nReply 1 = Allow, 2 = Deny.',
    ),
  );
  await say(OWNER, "3");
  await waitFor(textTo(OWNER, (t) => t === "Reply with a number from 1 to 2."));
  await say(OWNER, "1");
  await client.next("state", (s) => s.state.runs[0]?.status === "idle");
  await waitFor(textTo(OWNER, (t) => t === "Allowed"));
  await waitFor(textTo(OWNER, (t) => t.startsWith('Run "Deploy it" finished its turn')));

  // A question lists its options; the number picks one.
  await client.request({ type: "run_start", engine: "cockpit", prompt: "Pick one" });
  await waitFor(
    textTo(OWNER, (t) => t === 'Run "Pick one" asks:\nWhich one?\n\n1 = A\n2 = B\n\nReply with the number.'),
  );
  await say(OWNER, "2");
  await waitFor(textTo(OWNER, (t) => t === "Answered: B"));
  client.close();
});

test("Baileys shows a QR code, then the linked account's own chat is the owner and other chats are ignored", async () => {
  const client = await connect(service.port);
  client.send(hello);
  await client.next("state");
  await client.request({ type: "whatsapp_connect", connect: { adapter: "baileys" } });
  const link = await waitFor(() => links[0]);
  expect(link.started).toBe(true);
  link.status({ state: "qr", qr: "2@fake-qr-payload" });
  const qr = await client.next("state", (s) => s.state.whatsapp.qrSvg !== undefined);
  expect(qr.state.whatsapp).toMatchObject({ state: "scan_qr", adapter: "baileys", selfChat: true });
  expect(qr.state.whatsapp.qrSvg).toStartWith("<svg");

  link.status({ state: "connected", account: { chat: SELF, name: "Me" } });
  const connected = await client.next("state", (s) => s.state.whatsapp.state === "connected");
  expect(connected.state.whatsapp).toMatchObject({ account: "Me", selfChat: true });
  expect(connected.state.whatsapp.qrSvg).toBeUndefined();
  await waitFor(() => link.textsTo(SELF).find((t) => t.startsWith("cockpit is linked to this WhatsApp")));

  link.receive({ chat: "15550009999@s.whatsapp.net", text: "/status" });
  link.receive({ chat: SELF, text: "/status", self: true });
  await waitFor(() => link.textsTo(SELF).find((t) => t.startsWith("cockpit service")));
  expect(link.sent.filter((m) => m.chat !== SELF)).toEqual([]);

  expect(await client.request({ type: "whatsapp_remove" })).toMatchObject({ ok: true });
  expect(link.loggedOut).toBe(true);
  await client.next("state", (s) => s.state.whatsapp.state === "not_configured");
  client.close();
});

test("notifications are channel-agnostic: one approval reaches Telegram with buttons and WhatsApp with numbers", async () => {
  const { client, link } = await baileysLinked();
  // Telegram, paired too.
  await client.request({ type: "telegram_set_token", token: telegram.token });
  await client.next("state", (s) => s.state.telegram.state === "connected");
  await client.request({ type: "gateway_pair", gateway: "telegram" });
  const code = (await client.next("state", (s) => s.state.telegram.pairingCode !== undefined)).state.telegram
    .pairingCode;
  const owner = { id: 7001, first_name: "Owner" };
  telegram.say(owner, `/start ${code}`);
  await client.next("state", (s) => s.state.telegram.owner !== undefined);

  await client.request({ type: "run_start", engine: "claude", prompt: "Deploy it" });
  const card = await telegram.waitFor(() => telegram.sentTo(owner.id).find((m) => m.keyboard.length > 0));
  expect(card.text).toBe('Run "Deploy it" needs approval:\nBash: echo hi');
  await waitFor(() => link.textsTo(SELF).find((t) => t.endsWith("Reply 1 = Allow, 2 = Deny.")));

  // Denied from WhatsApp: the Telegram card loses its buttons and says so.
  link.receive({ chat: SELF, text: "2", self: true });
  await client.next("state", (s) => s.state.runs[0]?.status === "idle");
  await waitFor(() => link.textsTo(SELF).find((t) => t === "Denied"));
  await telegram.waitFor(() => (card.text.endsWith("Denied.") ? true : undefined));
  expect(card.keyboard).toEqual([]);

  // A switched-off kind stays quiet on one gateway and not on the other.
  const notify = {
    approvals: true,
    finished: false,
    budgets: true,
    schedules: true,
    tasks: true,
    incidents: true,
    reports: true,
  };
  await client.request({ type: "gateway_notify", gateway: "whatsapp", notify });
  await client.request({ type: "chat_create", model: "fake/echo-1", text: "hello" });
  await telegram.waitFor(() =>
    telegram.sentTo(owner.id).find((m) => m.text.startsWith('Chat "hello" answered')),
  );
  await client.request({ type: "gateway_test", gateway: "whatsapp" });
  await waitFor(() => link.textsTo(SELF).find((t) => t.startsWith("Test message")));
  expect(link.textsTo(SELF).filter((t) => t.startsWith('Chat "hello"'))).toEqual([]);
  client.close();
});

test("a WhatsApp voice note is transcribed on this machine, echoed, answered, and spoken back when asked", async () => {
  const client = await cloudPaired();
  await client.request({ type: "chat_create", model: "fake/echo-1", text: "first" });
  await waitFor(textTo(OWNER, (t) => t.startsWith('Chat "first" answered')));
  await client.request({ type: "gateway_voice_replies", gateway: "whatsapp", on: true });
  expect((await client.next("state", (s) => s.state.whatsapp.voiceReplies)).state.voice).toMatchObject({
    model: "base",
    speechToText: { state: "ready" },
  });

  graph.media.set("media-in-1", {
    bytes: new TextEncoder().encode("SPOKEN:What is new?"),
    mime: "audio/ogg",
  });
  await deliver(
    webhookPayload(graph.phoneNumberId, { from: OWNER, id: "wamid.voice1", audioId: "media-in-1" }),
  );
  await waitFor(textTo(OWNER, (t) => t === "Heard: What is new?"));
  await waitFor(textTo(OWNER, (t) => t === "echo: What is new? (1)"));

  // The answer also comes as a voice note: Windows' voice through ffmpeg (stubs here), uploaded, then sent.
  const [voice] = await waitFor(() => (graph.audioTo(OWNER).length > 0 ? graph.audioTo(OWNER) : undefined));
  expect(new TextDecoder().decode(voice)).toBe("converted:SPOKEN:echo: What is new? (1)");
  client.close();
});
