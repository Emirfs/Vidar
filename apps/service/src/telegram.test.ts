import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeTelegram } from "@cockpit/gateways/testing";
import { type AssistantMessage, type CallRequest, memorySecretStore, type SecretStore } from "@cockpit/llm";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { TOKEN_SECRET } from "./telegram.ts";
import { connect, hello, startTestService } from "./testing.ts";

const owner = { id: 7001, first_name: "Owner" };
const stranger = { id: 7002, first_name: "Stranger" };

let dir: string;
let db: ServiceDatabase;
let telegram: FakeTelegram;
let service: RunningService;
let secrets: SecretStore;
const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-telegram-"));
  db = openDatabase(":memory:");
  telegram = new FakeTelegram();
  secrets = memorySecretStore();
  model.calls = [];
  model.script = [];
  service = startTestService(db, dir, model, {
    secrets,
    telegram: { apiBase: telegram.url, pollSeconds: 1 },
  }).service;
});

afterEach(async () => {
  await service.stop();
  await telegram.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A client with the gateway configured and paired to `owner`. */
async function paired() {
  const client = await connect(service.port);
  client.send(hello);
  expect((await client.next("state")).state.telegram).toMatchObject({ state: "not_configured" });
  expect(await client.request({ type: "telegram_set_token", token: telegram.token })).toMatchObject({
    ok: true,
  });
  await client.next("state", (s) => s.state.telegram.state === "connected");
  await client.request({ type: "gateway_pair", gateway: "telegram" });
  const code = (await client.next("state", (s) => s.state.telegram.pairingCode !== undefined)).state.telegram
    .pairingCode;
  telegram.say(owner, `/start ${code}`);
  await client.next("state", (s) => s.state.telegram.owner !== undefined);
  return client;
}

const sentTo = (chatId: number, find: (text: string) => boolean) => () =>
  telegram.sentTo(chatId).find((m) => find(m.text));

test("the token is checked with Telegram, kept in the credential store, never in the state", async () => {
  const client = await connect(service.port);
  client.send(hello);
  expect(await client.request({ type: "telegram_set_token", token: "999:wrong" })).toMatchObject({
    ok: false,
    error: expect.stringContaining("did not accept"),
  });
  expect(await client.request({ type: "gateway_pair", gateway: "telegram" })).toMatchObject({ ok: false });
  expect(await client.request({ type: "telegram_set_token", token: telegram.token })).toMatchObject({
    ok: true,
  });
  const connected = await client.next("state", (s) => s.state.telegram.state === "connected");
  expect(connected.state.telegram).toMatchObject({ botUsername: "cockpit_test_bot" });
  expect(JSON.stringify(connected)).not.toContain(telegram.token);
  expect(await secrets.get(TOKEN_SECRET)).toBe(telegram.token);
  expect((await client.next("status", (s) => s.status.gateways.length > 0)).status.gateways).toEqual([
    "telegram",
  ]);

  expect(await client.request({ type: "telegram_remove" })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.telegram.state === "not_configured");
  expect(await secrets.get(TOKEN_SECRET)).toBeNull();
  client.close();
});

test("only the chat that sends the pairing code is paired, and other chats are ignored", async () => {
  const client = await connect(service.port);
  client.send(hello);
  await client.request({ type: "telegram_set_token", token: telegram.token });
  await client.request({ type: "gateway_pair", gateway: "telegram" });
  const code = (await client.next("state", (s) => s.state.telegram.pairingCode !== undefined)).state.telegram
    .pairingCode as string;

  telegram.say(stranger, "/start not-the-code");
  telegram.say(stranger, "/status");
  telegram.say(owner, `/start ${code}`);
  const state = (await client.next("state", (s) => s.state.telegram.owner !== undefined)).state.telegram;
  expect(state.owner).toBe("Owner");
  expect(state.pairingCode).toBeUndefined();
  await telegram.waitFor(sentTo(owner.id, (t) => t.startsWith("Paired with cockpit")));

  // The spent code pairs nobody else, and the stranger is never answered.
  telegram.say(stranger, `/start ${code}`);
  telegram.say(stranger, "/status");
  telegram.say(owner, "/status");
  await telegram.waitFor(sentTo(owner.id, (t) => t.startsWith("cockpit service")));
  expect(telegram.sentTo(stranger.id)).toEqual([]);

  expect(await client.request({ type: "gateway_test", gateway: "telegram" })).toMatchObject({ ok: true });
  await telegram.waitFor(sentTo(owner.id, (t) => t.startsWith("Test message")));
  client.close();
});

test("an approval reaches Telegram with buttons, and Allow there resolves it like the app would", async () => {
  const client = await paired();
  const runId = (await client.request({ type: "run_start", engine: "claude", prompt: "Deploy it" }))
    .createdId;
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");

  const card = await telegram.waitFor(() => telegram.sentTo(owner.id).find((m) => m.keyboard.length > 0));
  expect(card.text).toBe('Run "Deploy it" needs approval:\nBash: echo hi');
  expect(card.keyboard[0]?.map((b) => b.text)).toEqual(["Allow", "Deny"]);

  // A stranger pressing it changes nothing.
  telegram.press(stranger, card.messageId, card.keyboard[0]?.[0]?.callback_data ?? "");
  telegram.press(owner, card.messageId, card.keyboard[0]?.[0]?.callback_data ?? "");
  const idle = await client.next("state", (s) => s.state.runs[0]?.status === "idle");
  expect(idle.state.runs[0]).toMatchObject({ id: runId, pendingApprovals: [] });
  expect((await telegram.waitFor(() => telegram.answered[0])).text).toBe("Allowed");
  expect(telegram.answered).toHaveLength(1);

  // The card loses its buttons and says how it was answered; the finished turn follows.
  await telegram.waitFor(() => (card.text.endsWith("Allowed.") ? true : undefined));
  expect(card.keyboard).toEqual([]);
  const home = realpathSync.native(dir);
  await telegram.waitFor(
    sentTo(owner.id, (t) => t === `Run "Deploy it" finished its turn:\n\nok in ${home}`),
  );
  client.close();
});

test("plain text goes to a chat with the full agent, and the answer comes back to Telegram", async () => {
  const client = await paired();
  // Without any chat there is no model to use yet.
  telegram.say(owner, "hello?");
  await telegram.waitFor(sentTo(owner.id, (t) => t.startsWith("No model to use yet")));

  await client.request({ type: "chat_create", model: "fake/echo-1", text: "first" });
  await telegram.waitFor(sentTo(owner.id, (t) => t.startsWith('Chat "first" answered')));

  telegram.say(owner, "What is new?");
  const answer = await telegram.waitFor(sentTo(owner.id, (t) => t.startsWith("echo: What is new?")));
  expect(answer.text).toBe("echo: What is new? (1)");
  const chat = (await client.next("state", (s) => s.state.chats.length === 2)).state.chats.find(
    (c) => c.title === "What is new?",
  );
  expect(chat).toMatchObject({ model: "fake/echo-1" });

  // The next message continues the same chat, with its history.
  telegram.say(owner, "/ask And then?");
  await telegram.waitFor(sentTo(owner.id, (t) => t === "echo: And then? (3)"));
  expect(model.calls.at(-1)?.sessionId).toBe(chat?.id as string);
  // Telegram's own chat is streamed, not announced again.
  expect(telegram.sentTo(owner.id).filter((m) => m.text.startsWith('Chat "What is new?"'))).toEqual([]);
  client.close();
});

test("a question's options are buttons, and pressing one answers it", async () => {
  const client = await paired();
  await client.request({ type: "run_start", engine: "cockpit", prompt: "Pick one" });
  const card = await telegram.waitFor(() => telegram.sentTo(owner.id).find((m) => m.keyboard.length > 0));
  expect(card.text).toBe('Run "Pick one" asks:\nWhich one?');
  expect(card.keyboard.map((row) => row[0]?.text)).toEqual(["A", "B"]);
  telegram.press(owner, card.messageId, card.keyboard[1]?.[0]?.callback_data ?? "");
  await client.next("state", (s) => s.state.runs[0]?.status === "idle");
  await telegram.waitFor(() => (card.text.endsWith("Answered: B") ? true : undefined));
  expect((await telegram.waitFor(() => telegram.answered[0])).text).toBe("Answered: B");
  client.close();
});

test("a schedule's result is sent to the paired chat", async () => {
  const client = await paired();
  const chatId = (await client.request({ type: "chat_create", model: "fake/echo-1", text: "hi" })).createdId;
  await client.next("state", (s) => s.state.chats[0]?.status === "idle");
  await client.request({
    type: "schedule_set",
    schedule: {
      id: "s1",
      name: "Morning",
      spec: "weekdays 08:00",
      target: { kind: "chat", chatId, prompt: "Summary" },
      enabled: true,
    },
  });
  await client.request({ type: "schedule_run_now", scheduleId: "s1" });
  await telegram.waitFor(sentTo(owner.id, (t) => t === 'Schedule "Morning":\n\necho: Summary (3)'));
  // The chat's own "answered" message is left out: the schedule's result says it.
  expect(telegram.sentTo(owner.id).filter((m) => m.text.includes("echo: Summary"))).toHaveLength(1);
  client.close();
});

test("a task's result reaches the paired chat instead of the run's own message, unless tasks are switched off", async () => {
  const client = await paired();
  const task = {
    id: "t1",
    title: "Fix it",
    description: "",
    engine: "claude",
    status: "todo",
    priority: "normal",
    labels: [],
  };
  await client.request({ type: "task_set", task });
  const runId = (await client.request({ type: "task_start", taskId: "t1" })).createdId;
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true });
  const home = realpathSync.native(dir);
  await telegram.waitFor(
    sentTo(owner.id, (t) => t === `Task "Fix it" is ready for review:\n\nok in ${home}\n\nCost: ≈$0.01`),
  );
  expect(telegram.sentTo(owner.id).filter((m) => m.text.includes("finished its turn"))).toHaveLength(0);

  const notify = { approvals: false, finished: true, budgets: true, schedules: true, tasks: false };
  await client.request({ type: "gateway_notify", gateway: "telegram", notify });
  await client.request({ type: "task_set", task: { ...task, id: "t2", title: "Quiet one" } });
  const quiet = (await client.request({ type: "task_start", taskId: "t2" })).createdId;
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  await client.request({ type: "run_answer", runId: quiet, approvalId: "a1", allow: true });
  await client.next("state", (s) => s.state.tasks.find((t) => t.task.id === "t2")?.task.status === "review");
  // A message sent after the task's result would have been: once it arrived, the result would have too.
  await client.request({ type: "gateway_test", gateway: "telegram" });
  await telegram.waitFor(sentTo(owner.id, (t) => t.startsWith("Test message from cockpit")));
  expect(telegram.sentTo(owner.id).filter((m) => m.text.includes("Quiet one"))).toHaveLength(0);
  client.close();
});
