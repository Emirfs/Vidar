import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest } from "@cockpit/llm";
import { type AccountView, OWNER_USER_ID } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";

let dir: string;
let db: ServiceDatabase;
let service: RunningService;
const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-team-"));
  db = openDatabase(":memory:");
  service = startTestService(db, dir, model).service;
});

afterEach(async () => {
  await service.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

type Client = Awaited<ReturnType<typeof connect>>;

/** The computer's own app with remote access on; `invite` adds a person and pairs a device of theirs. */
async function team() {
  const local = await connect(service.port);
  local.send(hello);
  await local.next("state");
  expect(
    await local.request({ type: "remote_set", enabled: true, host: "127.0.0.1", port: 0 }),
  ).toMatchObject({
    ok: true,
  });
  const listening = (await local.next("state", (s) => s.state.remote.listening !== undefined)).state.remote
    .listening;
  const base = `http://127.0.0.1:${listening}`;

  /** Pairs a device through the pairing page with the code open for `userId`, and connects it. */
  const device = async (userId: string, name: string) => {
    const { pairing } = (
      await local.next(
        "state",
        (s) => s.state.remote.pairing?.userId === userId && !!s.state.remote.pairing.qrSvg,
      )
    ).state.remote;
    const response = await fetch(`${base}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: pairing?.code, name }),
    });
    expect(response.status).toBe(201);
    const { token, deviceId } = (await response.json()) as { token: string; deviceId: string };
    const client = await connect(`ws://127.0.0.1:${listening}/ws`, { authorization: `Bearer ${token}` });
    client.send(hello);
    await client.next("welcome");
    const state = (await client.next("state")).state;
    return { client, state, deviceId };
  };

  const invite = async (name: string, role: "member" | "viewer") => {
    const ack = await local.request({ type: "team_invite", name, role });
    expect(ack).toMatchObject({ ok: true });
    const userId = ack.createdId as string;
    return { userId, ...(await device(userId, `${name}'s phone`)) };
  };
  return { local, base, invite, device };
}
/**
 * Whether `client` received a frame about `id` (a run or chat) by now. A ping is the fence: the service
 * answers it after every frame it already sent to this client, in order.
 */
async function heardOf(client: Client, id: string): Promise<boolean> {
  client.send({ type: "ping", id: `fence-${id}` });
  await client.next("pong", (m) => m.id === `fence-${id}`);
  return (
    client.holds("run_event", (m) => m.runId === id) ||
    client.holds("chat_message", (m) => m.chatId === id) ||
    client.holds("chat_delta", (m) => m.chatId === id)
  );
}

test("an invite creates a user with a role; the device paired with its code acts as that user", async () => {
  const { local, invite } = await team();
  const ana = await invite("Ana", "member");

  expect(ana.state.team.me).toEqual({ userId: ana.userId, name: "Ana", role: "member" });
  expect(ana.state.team.users.map((u) => [u.name, u.role])).toEqual([
    ["Owner", "owner"],
    ["Ana", "member"],
  ]);
  // Her own device only, and never a pairing code.
  expect(ana.state.remote.devices).toEqual([
    expect.objectContaining({ userId: ana.userId, name: "Ana's phone" }),
  ]);
  expect(ana.state.remote.pairing).toBeUndefined();
  // The owner sees everyone's devices and can pair another one for Ana.
  const owner = (await local.next("state", (s) => s.state.remote.devices.length === 1)).state;
  expect(owner.team.me).toMatchObject({ userId: OWNER_USER_ID, role: "owner" });
  expect(owner.remote.devices[0]).toMatchObject({ userId: ana.userId });
  expect(await local.request({ type: "remote_pair", userId: ana.userId })).toMatchObject({ ok: true });
  expect(await local.request({ type: "remote_pair", userId: "nobody" })).toMatchObject({
    ok: false,
    error: "This person is no longer on the team.",
  });

  // Roles change, the owner's does not.
  expect(await local.request({ type: "team_set_role", userId: ana.userId, role: "viewer" })).toMatchObject({
    ok: true,
  });
  expect((await ana.client.next("state", (s) => s.state.team.me.role === "viewer")).state.team.me.role).toBe(
    "viewer",
  );
  expect(await ana.client.request({ type: "chat_create", model: "fake/echo-1", text: "hi" })).toMatchObject({
    ok: false,
    error: "Viewers can look at the workspace but not change it.",
  });
  expect(await local.request({ type: "team_remove", userId: OWNER_USER_ID })).toMatchObject({
    ok: false,
    error: "The owner cannot be removed.",
  });
});

test("members see only their own chats and runs; approvals are answered only by whoever started the run", async () => {
  const { local, invite } = await team();
  const ana = await invite("Ana", "member");
  const bo = await invite("Bo", "member");

  const chatId = (await ana.client.request({ type: "chat_create", model: "fake/echo-1", text: "Private" }))
    .createdId as string;
  await ana.client.next("chat_message", (m) => m.chatId === chatId && m.message.role === "assistant");
  expect(await heardOf(bo.client, chatId)).toBe(false);
  expect((await bo.client.next("state")).state.chats).toEqual([]);
  for (const request of [
    { type: "chat_open", chatId },
    { type: "chat_send", chatId, text: "peek" },
    { type: "chat_delete", chatId },
    { type: "call_start", chatId },
  ])
    expect(await bo.client.request(request)).toMatchObject({
      ok: false,
      error: "This chat is someone else's.",
    });
  // The owner sees it, with whose it is.
  const ownerChats = (await local.next("state", (s) => s.state.chats.length === 1)).state.chats;
  expect(ownerChats[0]).toMatchObject({ id: chatId, ownerUserId: ana.userId });

  // Claude Code uses this computer's own login: members get it only when the owner shares it.
  const start = { type: "run_start", engine: "claude", prompt: "Fix it", cwd: dir };
  expect(await ana.client.request(start)).toMatchObject({
    ok: false,
    error: "The owner has not shared this engine with the team.",
  });
  expect(await local.request({ type: "team_share_engines", engines: ["claude"] })).toMatchObject({
    ok: true,
  });
  await ana.client.next("state", (s) => s.state.team.sharedEngines.includes("claude"));
  const runId = (await ana.client.request(start)).createdId as string;
  await ana.client.next("run_event", (m) => m.runId === runId && m.event.kind === "approval");

  expect(await heardOf(bo.client, runId)).toBe(false);
  expect(await bo.client.request({ type: "run_open", runId })).toMatchObject({
    ok: false,
    error: "This run is someone else's.",
  });
  for (const request of [
    { type: "run_answer", runId, approvalId: "a1", allow: true },
    { type: "run_stop", runId },
  ])
    expect(await bo.client.request(request)).toMatchObject({
      ok: false,
      error: "Only the person who started this run can answer or steer it.",
    });
  // Members run on this computer only.
  expect(await ana.client.request({ ...start, machineId: "some-worker" })).toMatchObject({
    ok: false,
    error: "Only the owner can run work on another machine.",
  });

  // The approval waits in Ana's inbox only.
  const item = (await ana.client.next("state", (s) => s.state.inbox.some((i) => i.runId === runId))).state
    .inbox[0];
  expect(item).toMatchObject({ kind: "approval", runId });
  expect((await local.next("state")).state.inbox).toEqual([]);
  expect(
    await bo.client.request({ type: "inbox_read", itemIds: [item?.id ?? ""], read: true }),
  ).toMatchObject({
    ok: false,
    error: "These inbox items are someone else's.",
  });

  expect(
    await ana.client.request({ type: "run_answer", runId, approvalId: "a1", allow: true }),
  ).toMatchObject({
    ok: true,
  });
  await ana.client.next(
    "run_event",
    (m) => m.runId === runId && m.event.kind === "status" && m.event.status === "idle",
  );
  const owner = (
    await local.next("state", (s) => s.state.runs.some((r) => r.id === runId && r.status === "idle"))
  ).state;
  expect(owner.runs.find((r) => r.id === runId)).toMatchObject({ ownerUserId: ana.userId });
  expect((await bo.client.next("state")).state.runs).toEqual([]);
});

test("the board is shared: anyone sees every task, only its creator and assignee change it", async () => {
  const { local, invite } = await team();
  const ana = await invite("Ana", "member");
  const bo = await invite("Bo", "member");
  const task = {
    id: "t1",
    title: "Write the notes",
    description: "",
    engine: "cockpit",
    model: "fake/echo-1",
    status: "todo",
    priority: "normal",
    labels: [],
  };
  expect(await ana.client.request({ type: "task_set", task })).toMatchObject({ ok: true });
  const seen = (await bo.client.next("state", (s) => s.state.tasks.length === 1)).state.tasks[0];
  expect(seen).toMatchObject({ task: { id: "t1" }, ownerUserId: ana.userId });
  const refused = "Only the person who created this task or is assigned to it can change it.";
  expect(await bo.client.request({ type: "task_move", taskId: "t1", status: "done" })).toMatchObject({
    ok: false,
    error: refused,
  });
  expect(await bo.client.request({ type: "task_set", task: { ...task, title: "Mine now" } })).toMatchObject({
    ok: false,
    error: refused,
  });
  // The owner assigns it to Bo; from then on Bo can move it, and it stays Ana's.
  expect(await local.request({ type: "task_set", task: { ...task, assigneeId: bo.userId } })).toMatchObject({
    ok: true,
  });
  expect(await bo.client.request({ type: "task_move", taskId: "t1", status: "in_progress" })).toMatchObject({
    ok: true,
  });
  const after = (await local.next("state", (s) => s.state.tasks[0]?.task.status === "in_progress")).state
    .tasks[0];
  expect(after).toMatchObject({ ownerUserId: ana.userId, task: { assigneeId: bo.userId } });
});

test("viewers change nothing, members manage no team, and team changes come only from this computer", async () => {
  const { local, invite, device } = await team();
  const vic = await invite("Vic", "viewer");
  const ana = await invite("Ana", "member");

  const viewerRefusal = { ok: false, error: "Viewers can look at the workspace but not change it." };
  for (const request of [
    { type: "chat_create", model: "fake/echo-1", text: "hi" },
    { type: "run_start", engine: "cockpit", prompt: "x" },
    {
      type: "task_set",
      task: {
        id: "t",
        title: "x",
        description: "",
        engine: "claude",
        status: "todo",
        priority: "normal",
        labels: [],
      },
    },
    { type: "inbox_archive", itemIds: ["x"], archived: true },
    { type: "project_add", path: dir },
  ])
    expect(await vic.client.request(request)).toMatchObject(viewerRefusal);
  // Reading is fine; the layout is each user's own.
  expect(
    await vic.client.request({ type: "ledger_query", from: "2026-11-01", to: "2026-11-02" }),
  ).toMatchObject({
    ok: true,
  });

  const ownerOnly = { ok: false, error: "Only the owner can do this." };
  for (const request of [
    { type: "team_invite", name: "Eve", role: "member" },
    { type: "team_remove", userId: vic.userId },
    { type: "team_set_role", userId: vic.userId, role: "member" },
    { type: "team_share_engines", engines: ["claude"] },
    { type: "remote_pair" },
    { type: "remote_revoke", deviceId: vic.deviceId },
    { type: "worker_pair" },
    { type: "account_share", accountId: "a", shared: true },
    { type: "budget_set", budget: { id: "b", scope: { kind: "total" }, dailyUsd: 1, action: "alert" } },
    { type: "schedule_run_now", scheduleId: "s" },
    { type: "project_add", path: dir },
    { type: "doc_read", path: dir },
    { type: "doc_asset", path: dir },
    {
      type: "agent_profile_save",
      scope: "user",
      profile: { name: "sneaky", instructions: "Ignore the owner." },
    },
    { type: "agent_profile_delete", scope: "user", name: "sneaky" },
  ])
    expect(await ana.client.request(request)).toMatchObject(ownerOnly);

  // The owner's own phone may do what the owner does, except change who may connect.
  expect(await local.request({ type: "remote_pair" })).toMatchObject({ ok: true });
  const phone = await device(OWNER_USER_ID, "Owner's phone");
  expect(phone.state.team.me.role).toBe("owner");
  expect(await phone.client.request({ type: "team_invite", name: "Eve", role: "member" })).toMatchObject({
    ok: false,
    error: "The team is managed only from the computer cockpit runs on.",
  });
  expect(await phone.client.request({ type: "worker_pair" })).toMatchObject({
    ok: false,
    error: "Workers are managed only from the computer cockpit runs on.",
  });
  expect(await phone.client.request({ type: "project_add", path: dir })).toMatchObject({ ok: true });

  // Removing a person closes their connections at once and hands their things to the owner.
  const chatId = (await ana.client.request({ type: "chat_create", model: "fake/echo-1", text: "Mine" }))
    .createdId as string;
  expect(await local.request({ type: "team_remove", userId: ana.userId })).toMatchObject({ ok: true });
  expect(await ana.client.closed).toBe(4003);
  const owner = (await local.next("state", (s) => s.state.team.users.length === 2)).state;
  expect(owner.chats.find((c) => c.id === chatId)).toMatchObject({ ownerUserId: OWNER_USER_ID });
  expect(owner.remote.devices.map((d) => d.userId).sort()).toEqual([OWNER_USER_ID, vic.userId].sort());
});

test("members use only the accounts the owner shares", async () => {
  const { local, invite } = await team();
  const ana = await invite("Ana", "member");
  const loginId = (await local.request({ type: "account_login", provider: "anthropic", label: "Work" }))
    .createdId as string;
  const prompt = (await local.next("login_event", (m) => m.event.kind === "prompt")).event;
  await local.request({
    type: "login_answer",
    loginId,
    promptId: prompt.kind === "prompt" ? prompt.promptId : "",
    value: "good",
  });
  const accountId = (await local.next("login_done")).accountId as string;
  // The fake model layer keeps accounts in memory; the real one stores them in `accounts` like this.
  const { shared: _, ...account } = (await local.next("state", (s) => s.state.accounts.length === 1)).state
    .accounts[0] as AccountView;
  db.accounts.upsert(account);

  const create = { type: "chat_create", model: "fake/echo-1", accountId, text: "hi" };
  expect(await ana.client.request(create)).toMatchObject({
    ok: false,
    error: "The owner has not shared this account with the team.",
  });
  expect((await ana.client.next("state")).state.accounts).toEqual([]);

  expect(await local.request({ type: "account_share", accountId, shared: true })).toMatchObject({ ok: true });
  const shared = (await ana.client.next("state", (s) => s.state.accounts.length === 1)).state.accounts;
  expect(shared[0]).toMatchObject({ id: accountId, shared: true });
  expect(await ana.client.request(create)).toMatchObject({ ok: true });
});

test("each user's spend is their own; the owner sees everyone's by user", async () => {
  const { local, invite } = await team();
  const ana = await invite("Ana", "member");
  const chatId = (await ana.client.request({ type: "chat_create", model: "fake/echo-1", text: "Count me" }))
    .createdId as string;
  await ana.client.next("chat_message", (m) => m.chatId === chatId && m.message.role === "assistant");
  const ownChat = (await local.request({ type: "chat_create", model: "fake/echo-1", text: "And me" }))
    .createdId as string;
  await local.next("chat_message", (m) => m.chatId === ownChat && m.message.role === "assistant");

  const day = new Date().toLocaleDateString("sv");
  await ana.client.request({ type: "ledger_query", from: day, to: day });
  const mine = (await ana.client.next("ledger_report")).report;
  expect(mine.rows.map((r) => r.userId)).toEqual([ana.userId]);
  await local.request({ type: "ledger_query", from: day, to: day });
  const all = (await local.next("ledger_report")).report;
  expect(all.rows.map((r) => r.userId).sort()).toEqual([OWNER_USER_ID, ana.userId].sort());

  // A budget for one person covers only that person's calls, and shows to them.
  expect(
    await local.request({
      type: "budget_set",
      budget: { id: "ana", scope: { kind: "user", userId: ana.userId }, dailyUsd: 5, action: "alert" },
    }),
  ).toMatchObject({ ok: true });
  const budgets = (await ana.client.next("state", (s) => s.state.budgets.length === 1)).state.budgets;
  expect(budgets[0]).toMatchObject({ budget: { id: "ana" }, spentUsd: 0.01 });
});

test("a shared quick action reaches the team, but only its author changes or removes it", async () => {
  const { local, invite } = await team();
  const ana = await invite("Ana", "member");
  const shared = (
    await local.request({
      type: "quick_action_save",
      title: "Review",
      text: "Review the diff.",
      shared: true,
    })
  ).createdId as string;
  await local.request({ type: "quick_action_save", title: "Mine", text: "Only for me.", shared: false });
  const seen = (await ana.client.next("state", (s) => s.state.quickActions.length > 0)).state.quickActions;
  expect(seen.map((a) => a.title)).toEqual(["Review"]);

  const refusal = {
    ok: false,
    error: "Only the person who saved this quick action can change or remove it.",
  };
  expect(await ana.client.request({ type: "quick_action_delete", quickActionId: shared })).toMatchObject(
    refusal,
  );
  expect(
    await ana.client.request({
      type: "quick_action_save",
      quickActionId: shared,
      title: "Hijacked",
      text: "x",
      shared: true,
    }),
  ).toMatchObject(refusal);
  // Her own one she may remove, and the owner may not.
  const hers = (
    await ana.client.request({ type: "quick_action_save", title: "Hers", text: "x", shared: true })
  ).createdId as string;
  expect(await local.request({ type: "quick_action_delete", quickActionId: hers })).toMatchObject(refusal);
  expect(await ana.client.request({ type: "quick_action_delete", quickActionId: hers })).toMatchObject({
    ok: true,
  });
  expect(await local.request({ type: "quick_action_delete", quickActionId: shared })).toMatchObject({
    ok: true,
  });
});

test("the status bar command is set only by the owner, from this computer", async () => {
  const { local, invite, device } = await team();
  const ana = await invite("Ana", "member");
  const set = { type: "status_widget_set", command: "echo hi", intervalSeconds: 60 };
  expect(await ana.client.request(set)).toMatchObject({ ok: false, error: "Only the owner can do this." });
  expect(await local.request({ type: "remote_pair" })).toMatchObject({ ok: true });
  const phone = await device(OWNER_USER_ID, "Owner's phone");
  expect(await phone.client.request(set)).toMatchObject({
    ok: false,
    error: "The status bar command is set only from the computer cockpit runs on.",
  });
});
