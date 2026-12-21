import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest, ToolResultMessage } from "@vidar/llm";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import { type AccountView, DEFAULT_PREFERENCES, OWNER_USER_ID } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";

let dir: string;
let db: ServiceDatabase;
let service: RunningService;
const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vidar-team-"));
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

  // Removing a run deletes its history: the owner's alone, even for the member who started it.
  expect(await ana.client.request({ type: "run_remove", runIds: [runId] })).toMatchObject({
    ok: false,
    error: "Only the owner can do this.",
  });
  expect(await local.request({ type: "run_remove", runIds: [runId] })).toMatchObject({ ok: true });
  await local.next("state", (s) => !s.state.runs.some((r) => r.id === runId));
});

test("one running tool call is stopped by whoever may stop the turn, and the turn goes on", async () => {
  const { invite } = await team();
  const ana = await invite("Ana", "member");
  const bo = await invite("Bo", "member");
  const cy = await invite("Cy", "viewer");
  const wait = process.platform === "win32" ? "Start-Sleep -Seconds 60" : "sleep 60";
  model.script.push(
    scriptedAnswer(toolCallBlock("shell", { command: wait }, { id: "slow" })),
    scriptedAnswer("Carried on."),
  );
  const chatId = (
    await ana.client.request({
      type: "chat_create",
      model: "fake/echo-1",
      text: "Wait a minute",
      controls: { approvals: "yolo" },
    })
  ).createdId as string;
  await ana.client.next(
    "chat_message",
    (m) => m.chatId === chatId && m.message.event?.kind === "tool_call" && m.message.event.callId === "slow",
  );
  const cancel = { type: "chat_tool_cancel", chatId, callId: "slow" };
  expect(await bo.client.request(cancel)).toMatchObject({ ok: false, error: "This chat is someone else's." });
  expect(await cy.client.request(cancel)).toMatchObject({
    ok: false,
    error: "Viewers can look at the workspace but not change it.",
  });
  // The command starts once the call is prepared; until then there is nothing running to cancel. Each
  // round trip lets the service go on, so asking again is the wait.
  let ack = await ana.client.request(cancel);
  for (let tries = 0; !ack.ok && tries < 1000; tries++) ack = await ana.client.request(cancel);
  expect(ack).toMatchObject({ ok: true });
  const result = await ana.client.next(
    "chat_message",
    (m) => m.chatId === chatId && m.message.event?.kind === "tool_result",
  );
  expect(result.message.event).toMatchObject({ callId: "slow", ok: false, cancelled: true });
  await ana.client.next("chat_message", (m) => m.chatId === chatId && m.message.text === "Carried on.");
  const sent = model.calls
    .at(-1)
    ?.context.messages.find(
      (message): message is ToolResultMessage =>
        message.role === "toolResult" && message.toolCallId === "slow",
    );
  expect(sent?.isError).toBe(true);
  expect(sent?.content).toEqual([
    expect.objectContaining({ text: expect.stringContaining("Cancelled by the user") }),
  ]);
  expect(await ana.client.request(cancel)).toMatchObject({
    ok: false,
    error: "This tool call is no longer running.",
  });
}, 30_000);

test("the board is shared: anyone sees every task, only its creator and assignee change it", async () => {
  const { local, invite } = await team();
  const ana = await invite("Ana", "member");
  const bo = await invite("Bo", "member");
  const task = {
    id: "t1",
    title: "Write the notes",
    description: "",
    engine: "vidar",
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
    { type: "run_start", engine: "vidar", prompt: "x" },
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
  expect(await vic.client.request({ type: "ledger_query", from: "2026-11-01T00:00:00.000Z" })).toMatchObject({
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
    error: "The team is managed only from the computer Vidar runs on.",
  });
  expect(await phone.client.request({ type: "worker_pair" })).toMatchObject({
    ok: false,
    error: "Workers are managed only from the computer Vidar runs on.",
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

test("members cannot charge subscription logins, but may use and lose access to shared local capacity", async () => {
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

  expect(await local.request({ type: "account_share", accountId, shared: true })).toMatchObject({
    ok: false,
  });
  expect(await ana.client.request(create)).toMatchObject({ ok: false });

  const added = await local.request({
    type: "account_add_local",
    label: "Team inference",
    baseUrl: "http://localhost:11434/v1",
  });
  expect(added.ok).toBe(true);
  const localAccount = (
    await local.next("state", (s) => s.state.accounts.some((a) => a.kind === "local"))
  ).state.accounts.find((a) => a.kind === "local");
  if (!localAccount) throw new Error("No local account");
  db.accounts.upsert(localAccount);
  const setShared = (shared: boolean) =>
    local.request({ type: "account_share", accountId: localAccount.id, shared });
  expect(await setShared(true)).toMatchObject({ ok: true });
  const shared = (await ana.client.next("state", (s) => s.state.accounts.length === 1)).state.accounts;
  expect(shared[0]).toMatchObject({ id: localAccount.id, shared: true });
  expect(await ana.client.request({ ...create, accountId: localAccount.id })).toMatchObject({ ok: true });
  expect(await setShared(false)).toMatchObject({ ok: true });
  expect(await ana.client.request({ ...create, accountId: localAccount.id })).toMatchObject({ ok: false });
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

  const from = new Date(Date.now() - 3_600_000).toISOString();
  await ana.client.request({ type: "ledger_query", from });
  const mine = (await ana.client.next("ledger_report")).report;
  expect(mine.rows.map((r) => r.userId)).toEqual([ana.userId]);
  expect(mine.sessions.map((s) => s.id)).toEqual([chatId]);
  await local.request({ type: "ledger_query", from });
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

test("project rooms deliver only to chosen members, and removal revokes access and authored messages", async () => {
  const { local, invite } = await team();
  const ana = await invite("Ana", "member");
  const bo = await invite("Bo", "member");
  const cy = await invite("Cy", "member");
  const projectId = (await local.request({ type: "project_add", path: dir })).createdId as string;
  const read = async (client: Client) => (await client.request({ type: "room_read", projectId })).room;
  const notMember = { ok: false, error: "You are not a member of this project room." };

  expect(await ana.client.request({ type: "room_read", projectId })).toMatchObject(notMember);
  expect(
    await ana.client.request({ type: "room_membership", projectId, userId: ana.userId, join: true }),
  ).toMatchObject({ ok: false });
  for (const userId of [ana.userId, bo.userId])
    expect(await local.request({ type: "room_membership", projectId, userId, join: true })).toMatchObject({
      ok: true,
    });
  expect(
    await local.request({ type: "room_membership", projectId, userId: OWNER_USER_ID, join: false }),
  ).toMatchObject({ ok: false, error: "The room owner cannot be removed." });

  const post = {
    projectId,
    kind: "message",
    text: "Bo, the review is ready.",
    recipients: [bo.userId],
  } as const;
  expect(
    await ana.client.request({ type: "room_send", post: { ...post, recipients: [cy.userId] } }),
  ).toMatchObject({
    ok: false,
    error: "Every recipient must be a member of this project room.",
  });
  expect(await cy.client.request({ type: "room_send", post })).toMatchObject(notMember);
  const bumped = bo.client.next("state", (s) => (s.state.team.roomRevision ?? 0) > 0);
  expect(await ana.client.request({ type: "room_send", post })).toMatchObject({ ok: true });
  await bumped;
  expect((await read(bo.client))?.posts).toEqual([
    expect.objectContaining({ sender: ana.userId, recipients: [bo.userId], text: post.text }),
  ]);
  // The owner is a member but not a recipient; the third person is not a member.
  expect((await read(local))?.posts).toEqual([]);
  expect(await cy.client.request({ type: "room_read", projectId })).toMatchObject(notMember);

  // A shared task must be a board task of this project.
  const task = {
    id: "room-task",
    title: "Ship it",
    description: "",
    engine: "vidar",
    model: "fake/echo-1",
    status: "todo",
    priority: "normal",
    labels: [],
    cwd: dir,
  };
  expect(await ana.client.request({ type: "task_set", task })).toMatchObject({ ok: true });
  const share = {
    ...post,
    kind: "task",
    recipients: [OWNER_USER_ID, bo.userId],
    text: "Take this one",
  } as const;
  expect(
    await ana.client.request({ type: "room_send", post: { ...share, taskId: "missing" } }),
  ).toMatchObject({
    ok: false,
    error: "Select a board task from this project.",
  });
  expect(await ana.client.request({ type: "room_send", post: { ...share, taskId: task.id } })).toMatchObject({
    ok: true,
  });
  const shared = (await read(local))?.posts[0];
  expect(shared).toMatchObject({
    kind: "task",
    taskId: task.id,
    recipients: [OWNER_USER_ID, bo.userId].sort(),
  });
  expect(
    await bo.client.request({ type: "room_retract", projectId, seq: shared?.seq as number }),
  ).toMatchObject({ ok: false, error: "Only the sender can withdraw an available message." });

  // Removing Bo drops his deliveries; rejoining does not bring them back.
  expect(
    await local.request({ type: "room_membership", projectId, userId: bo.userId, join: false }),
  ).toMatchObject({
    ok: true,
  });
  expect(await bo.client.request({ type: "room_read", projectId })).toMatchObject(notMember);
  expect((await read(ana.client))?.posts.map((p) => p.recipients)).toEqual([[OWNER_USER_ID], []]);
  await local.request({ type: "room_membership", projectId, userId: bo.userId, join: true });
  expect((await read(bo.client))?.posts).toEqual([]);

  // Removing the sender withdraws everything she wrote from every recipient.
  await local.request({ type: "room_membership", projectId, userId: ana.userId, join: false });
  expect((await read(local))?.posts).toEqual([]);
  expect(await read(local)).toMatchObject({ members: [OWNER_USER_ID, bo.userId].sort() });
});

test("the team pool shows a memory to others only after the owner approves its exact revision", async () => {
  const { local, invite } = await team();
  const ana = await invite("Ana", "member");
  const bo = await invite("Bo", "member");
  const cy = await invite("Cy", "viewer");
  const projectId = (await local.request({ type: "project_add", path: dir })).createdId as string;
  await local.request({ type: "room_membership", projectId, userId: ana.userId, join: true });
  const pool = async (client: Client) => (await client.request({ type: "pool_list", query: "" })).pool;

  const memoryId = crypto.randomUUID();
  const draft = {
    id: memoryId,
    revision: 0,
    title: "Release window",
    text: "Releases ship on Tuesdays.",
    source: "standup",
  };
  expect(await ana.client.request({ type: "memory_save", draft })).toMatchObject({ ok: true });
  expect(await ana.client.request({ type: "pool_propose", memoryId, revision: 2 })).toMatchObject({
    ok: false,
    error: "That memory changed, expired or is not yours; reload and try again.",
  });
  expect(await bo.client.request({ type: "pool_propose", memoryId, revision: 1 })).toMatchObject({
    ok: false,
  });
  expect(await ana.client.request({ type: "pool_propose", memoryId, revision: 1 })).toMatchObject({
    ok: true,
  });
  expect(await ana.client.request({ type: "pool_propose", memoryId, revision: 1 })).toMatchObject({
    ok: false,
    error: "This revision of the memory is already in the pool.",
  });

  // Pending: its author and the owner see it, nobody else; only the owner reviews.
  expect((await pool(bo.client))?.items).toEqual([]);
  expect((await pool(ana.client))?.items).toEqual([expect.objectContaining({ status: "pending" })]);
  const pending = (await pool(local))?.items[0];
  expect(pending).toMatchObject({ author: ana.userId, authorName: "Ana", origin: { memoryId, revision: 1 } });
  const itemId = pending?.id as string;
  expect(await bo.client.request({ type: "pool_review", itemId, approve: true })).toMatchObject({
    ok: false,
  });
  expect(
    await local.request({ type: "pool_review", itemId, approve: true, note: "Confirmed" }),
  ).toMatchObject({
    ok: true,
  });
  expect(await local.request({ type: "pool_review", itemId, approve: false })).toMatchObject({
    ok: false,
    error: "Only a pending proposal can be reviewed.",
  });
  expect((await pool(cy.client))?.items).toEqual([
    expect.objectContaining({ status: "approved", reviewer: OWNER_USER_ID, reviewNote: "Confirmed" }),
  ]);

  // Editing the personal memory later changes nothing in the pool.
  await ana.client.request({
    type: "memory_save",
    draft: { ...draft, revision: 1, text: "Private: maybe Fridays." },
  });
  expect((await pool(bo.client))?.items[0]?.text).toBe("Releases ship on Tuesdays.");

  // A project item reaches only that project room's members.
  expect(await bo.client.request({ type: "pool_propose", memoryId, revision: 2, projectId })).toMatchObject({
    ok: false,
  });
  expect(await ana.client.request({ type: "pool_propose", memoryId, revision: 2, projectId })).toMatchObject({
    ok: true,
  });
  const projectItem = (await pool(local))?.items.find((item) => item.projectId === projectId)?.id as string;
  await local.request({ type: "pool_review", itemId: projectItem, approve: true });
  expect((await pool(ana.client))?.items.map((item) => item.projectId ?? "team").sort()).toEqual(
    [projectId, "team"].sort(),
  );
  expect((await pool(bo.client))?.items.map((item) => item.projectId ?? "team")).toEqual(["team"]);

  // /recall brings approved team items into the asker's own chat, labelled as such (recall needs forwarding off).
  await local.request({ type: "gateway_forward_default", forward: false });
  expect(
    await bo.client.request({ type: "chat_create", model: "fake/echo-1", text: "/recall Tuesdays" }),
  ).toMatchObject({ ok: true });
  const recalled = await bo.client.next("chat_message", (m) => m.message.role === "user");
  expect(recalled.message.text).toContain("Team pool, by Ana, approved: standup");
  expect(recalled.message.text).not.toContain("Fridays");

  // Viewers read but do not propose; deleting is for the author or the owner, and is audited.
  expect(await cy.client.request({ type: "pool_propose", memoryId, revision: 2 })).toMatchObject({
    ok: false,
  });
  expect(await bo.client.request({ type: "pool_delete", itemId })).toMatchObject({ ok: false });
  expect(await ana.client.request({ type: "pool_delete", itemId })).toMatchObject({ ok: true });
  expect((await pool(bo.client))?.items).toEqual([]);
  await local.request({ type: "project_remove", projectId });
  const audit = (await pool(local))?.audit ?? [];
  expect(audit.map((entry) => [entry.action, entry.note ?? null]).reverse()).toEqual([
    ["proposed", "team"],
    ["approved", "Confirmed"],
    ["proposed", `project ${projectId}`],
    ["approved", null],
    ["deleted", null],
    ["deleted", "project removed"],
  ]);
  expect((await pool(local))?.items).toEqual([]);
  // A burst's last state frame may still be on its way (`STATE_EVERY_MS`).
  expect(
    (await bo.client.next("state", (s) => (s.state.team.poolRevision ?? 0) > 0)).state.team.poolRevision,
  ).toBeGreaterThan(0);
});

test("preferences are each person's own, are stored and refuse keys that would hijack typing", async () => {
  const { local, invite } = await team();
  const cy = await invite("Cy", "viewer");
  expect(cy.state.preferences).toEqual(DEFAULT_PREFERENCES);
  const mine = {
    ...DEFAULT_PREFERENCES,
    theme: "dark",
    textScale: 1.25,
    lineLength: "wide",
    accent: "green",
    shortcuts: { "split-right": "alt+shift+r" },
  } as const;
  // A viewer may change their own look; it changes nobody else's.
  expect(await cy.client.request({ type: "preferences_set", preferences: mine })).toMatchObject({ ok: true });
  expect(
    (await cy.client.next("state", (s) => s.state.preferences.theme === "dark")).state.preferences,
  ).toEqual(mine);
  expect((await local.next("state")).state.preferences).toEqual(DEFAULT_PREFERENCES);
  // The protocol schema refuses the frame outright: a bare key, Shift alone, an unknown key, an out-of-range size.
  for (const bad of [
    { ...mine, shortcuts: { palette: "k" } },
    { ...mine, shortcuts: { palette: "shift+k" } },
    { ...mine, shortcuts: { palette: "mod+f13" } },
    { ...mine, textScale: 3 },
  ]) {
    cy.client.send({ type: "preferences_set", id: "bad", preferences: bad });
    expect(await cy.client.next("ack", (a) => a.id === "bad")).toMatchObject({ ok: false });
  }

  // Stored in the database, not just cached; the owner never saved any, so they get the defaults.
  expect(db.getPreferences(cy.userId)).toEqual(mine);
  expect(db.getPreferences(OWNER_USER_ID)).toBeUndefined();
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
    error: "The status bar command is set only from the computer Vidar runs on.",
  });
});
