import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest } from "@vidar/llm";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import {
  type BotView,
  type ChatSummary,
  type RunEvent,
  type RunSummary,
  TALK_PAIR_PER_MINUTE,
  TALK_WITHOUT_OWNER,
} from "@vidar/protocol";
import { formatForReceiver, freeHandle, guard, handleBase, slug } from "./agent-talk.ts";
import { AgentDirectory, type AgentRef } from "./agents.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";

const signal = new AbortController().signal;

/**
 * A directory over fake chats, runs and bots. A message reaches its receiver at once unless `hold` keeps
 * it, as a busy receiver's queue would; `release` lets the held ones reach it.
 */
function fakeDirectory() {
  const db = openDatabase(":memory:");
  let now = Date.parse("2026-12-14T10:00:00Z");
  const iso = () => new Date(now).toISOString();
  const chats = new Map<string, ChatSummary>();
  const runs = new Map<string, RunSummary>();
  const bots: BotView[] = [];
  const sent: { to: string; text: string }[] = [];
  const recorded: { conversation: string; event: RunEvent }[] = [];
  const inbox: { title: string; thread?: string; waitingOn: string }[] = [];
  const settled: string[] = [];
  const held: ((reached: boolean) => void)[] = [];
  let hold = false;
  let answers = "";
  let arrived = Promise.withResolvers<void>();
  const arrive = (to: string, text: string, reached?: (reached: boolean) => void) => {
    sent.push({ to, text });
    arrived.resolve();
    arrived = Promise.withResolvers<void>();
    if (hold && reached) held.push(reached);
    else reached?.(true);
  };
  const directory = new AgentDirectory({
    db,
    chats: {
      summaries: () => [...chats.values()],
      send: async ({ chatId, text, reached }) => arrive(`chat:${chatId}`, text, reached),
      record: (chatId, event) => recorded.push({ conversation: `chat:${chatId}`, event }),
      statusOf: (chatId) => chats.get(chatId)?.status,
      lastSeq: () => 0,
      answersAfter: () => answers,
    },
    runs: {
      summaries: () => [...runs.values()],
      send: (runId, text, _mode, reached) => arrive(`run:${runId}`, text, reached),
      record: (runId, event) => recorded.push({ conversation: `run:${runId}`, event }),
      statusOf: (runId) => runs.get(runId)?.status,
      lastSeq: () => 0,
      answersAfter: () => answers,
    },
    devices: { view: () => ({ list: [] }) },
    deviceAgents: { message: async () => "c" },
    deviceChat: async () => "c",
    bots: {
      list: () => bots,
      message: async (botId, text, reached) => {
        arrive(`bot:${botId}`, text, reached);
        return `bot-chat-${botId}`;
      },
      chatOf: async (botId) => `bot-chat-${botId}`,
    },
    inbox: {
      add: (item, waitingOn) =>
        inbox.push({ title: item.title, ...(item.thread ? { thread: item.thread } : {}), waitingOn }),
      settle: (waitingOn) => settled.push(waitingOn),
    },
    owner: "owner",
    changed: () => {},
    now: () => now,
  });
  return {
    db,
    directory,
    sent,
    recorded,
    inbox,
    settled,
    tick: (ms: number) => {
      now += ms;
    },
    hold: () => {
      hold = true;
    },
    release: () => {
      hold = false;
      for (const reached of held.splice(0)) reached(true);
    },
    answer: (text: string) => {
      answers = text;
    },
    /** Resolves when the next message reaches a receiver's queue. */
    arrival: () => arrived.promise,
    chat(id: string, title: string, minutesAgo = 0): AgentRef {
      const at = new Date(now - minutesAgo * 60_000).toISOString();
      chats.set(id, { id, title, status: "idle", createdAt: at, updatedAt: at } as ChatSummary);
      return { kind: "chat", id };
    },
    run(id: string, title: string, engine: RunSummary["engine"]): AgentRef {
      runs.set(id, { id, title, engine, status: "idle", createdAt: iso(), updatedAt: iso() } as RunSummary);
      return { kind: "run", id };
    },
    bot(id: string, handle: string): AgentRef {
      bots.push({ id, handle, name: handle, state: "listening", job: "A job" } as BotView);
      return { kind: "bot", id };
    },
  };
}

/** Alternating messages between two agents, `ms` apart, until one is held; returns its error. */
async function talkUntilHeld(
  directory: AgentDirectory,
  tick: (ms: number) => void,
  [x, xHandle]: [AgentRef, string],
  [y, yHandle]: [AgentRef, string],
  ms: number,
  most: number,
): Promise<Error | undefined> {
  for (let i = 0; i < most; i++) {
    tick(ms);
    try {
      await directory.send(i % 2 ? y : x, i % 2 ? xHandle : yHandle, `m${i}`, false, signal);
    } catch (error) {
      return error as Error;
    }
  }
  return undefined;
}

describe("handles", () => {
  test("come from a title as lowercase words, and stay free of each other and of reserved names", () => {
    expect(slug("Fix the login")).toBe("fix-the-login");
    expect(slug("Şirket kayıtları İzmir")).toBe("sirket-kayitlari-izmir");
    expect(handleBase("  ", "chat")).toBe("chat");
    expect(freeHandle("shopping", new Set(["shopping", "shopping-2"]))).toBe("shopping-3");
    expect(freeHandle("owner", new Set())).toBe("owner-agent");
    expect(freeHandle("all", new Set())).toBe("all-agent");
  });

  test("bots keep theirs; chats and runs of the week get one from their title, the older the plain one", () => {
    const t = fakeDirectory();
    t.bot("b1", "shopping");
    t.chat("old", "Shopping", 60);
    t.chat("new", "Shopping");
    t.chat("stale", "Shopping", 8 * 24 * 60);
    t.chat("me", "Owner");
    t.run("r1", "Build it", "claude");
    const listed = t.directory.list();
    expect(listed.map((a) => [a.id, a.handle, a.engine, a.sends])).toEqual([
      ["bot:b1", "shopping", "bot", true],
      ["chat:old", "shopping-2", "vidar", true],
      ["chat:me", "owner-agent", "vidar", true],
      ["chat:new", "shopping-3", "vidar", true],
      ["run:r1", "build-it", "claude", false],
    ]);
    // The same handles the next time.
    expect(t.directory.list().map((a) => a.handle)).toEqual(listed.map((a) => a.handle));
  });

  test("an agent is written to by its plain handle; a leading @ is dropped", async () => {
    const t = fakeDirectory();
    const a = t.chat("a", "Alpha");
    t.chat("b", "Beta");
    t.bot("b1", "infra");
    await t.directory.send(a, "beta", "one", false, signal);
    await t.directory.send(a, "@infra", "two", false, signal);
    expect(t.sent.map((s) => s.to)).toEqual(["chat:b", "bot:b1"]);
    await expect(t.directory.send(a, "nobody", "x", false, signal)).rejects.toThrow(
      'No agent is called "nobody"',
    );
    await expect(t.directory.send(a, "owner", "x", false, signal)).rejects.toThrow("is the user");
    await expect(t.directory.send(a, "alpha", "me", false, signal)).rejects.toThrow("cannot write to itself");
  });
});

describe("the receiver's text", () => {
  test("says who wrote, on which engine, and how to answer", () => {
    expect(formatForReceiver({ from: "alpha", fromEngine: "vidar", text: "hi" }, { answers: true })).toBe(
      '[vidar] @alpha (Vidar) says: hi (reply: agent_send to="alpha")',
    );
    expect(formatForReceiver({ from: "klima", fromEngine: "bot", text: "hi" }, { answers: false })).toBe(
      "[vidar] @klima (bot) says: hi",
    );
    expect(
      formatForReceiver({ from: "alpha", fromEngine: "vidar", text: "hi" }, { answers: true, wait: true }),
    ).toBe("[vidar] @alpha (Vidar) says: hi (it waits for your answer: give it in your reply)");
    expect(formatForReceiver({ from: "owner", text: "stop", about: "beta" }, { answers: true })).toBe(
      "[vidar] The owner says (about your conversation with @beta): stop",
    );
  });

  test("a Claude Code run gets no reply hint: it has no tool to answer with", async () => {
    const t = fakeDirectory();
    const lead = t.bot("b1", "lead");
    t.run("r1", "Build it", "claude");
    t.run("r2", "Plan it", "vidar");
    await t.directory.send(lead, "build-it", "add tests", false, signal);
    await t.directory.send(lead, "plan-it", "plan tests", false, signal);
    expect(t.sent.map((s) => s.text)).toEqual([
      "[vidar] @lead (bot) says: add tests",
      '[vidar] @lead (bot) says: plan tests (reply: agent_send to="lead")',
    ]);
  });
});

describe("the loop guard", () => {
  test("counts a pair's messages in the last minute, and those since the owner stepped in", () => {
    expect(guard([], 0, 0)).toEqual({ ok: true });
    const minute = Array(TALK_PAIR_PER_MINUTE).fill(100_000);
    expect(guard(minute, 110_000, 0)).toMatchObject({ ok: false, reason: "rate" });
    expect(guard(minute, 170_000, 0)).toEqual({ ok: true });
    const many = Array(TALK_WITHOUT_OWNER).fill(1_000);
    expect(guard(many, 10_000_000, 0)).toMatchObject({ ok: false, reason: "quiet" });
    expect(guard(many, 10_000_000, 2_000)).toEqual({ ok: true });
  });

  test("holds a thread that goes on without the owner until they let it continue", async () => {
    const t = fakeDirectory();
    const x = t.chat("x", "Alpha");
    const y = t.chat("y", "Beta");
    const held = await talkUntilHeld(
      t.directory,
      t.tick,
      [x, "alpha"],
      [y, "beta"],
      20_000,
      TALK_WITHOUT_OWNER + 2,
    );
    expect(held?.message).toMatch(/^Held: .*without the owner.* Do not retry\.$/);
    const [thread] = t.directory.talk().threads;
    expect(thread?.held).toEqual({ reason: "quiet", count: 1 });
    expect(thread?.messages.filter((m) => m.notice === "held")).toHaveLength(1);
    expect(t.inbox).toEqual([
      { title: "@alpha and @beta were held", thread: thread?.key, waitingOn: `talk:${thread?.key}` },
    ]);
    // A held thread holds every new message, with no second notice or inbox item.
    await expect(t.directory.send(x, "beta", "more", false, signal)).rejects.toThrow(/^Held:/);
    expect(t.directory.talk().threads[0]?.held?.count).toBe(2);
    expect(t.directory.talk().threads[0]?.messages.filter((m) => m.notice === "held")).toHaveLength(1);
    expect(t.inbox).toHaveLength(1);

    const before = t.sent.length;
    t.tick(60_000);
    await t.directory.resume(thread?.key as string);
    // The held messages go, in order, and the count starts over.
    expect(t.sent.slice(before).map((s) => s.text)).toEqual([
      '[vidar] @alpha (Vidar) says: m12 (reply: agent_send to="alpha")',
      '[vidar] @alpha (Vidar) says: more (reply: agent_send to="alpha")',
    ]);
    const after = t.directory.talk().threads[0];
    expect(after?.held).toBeUndefined();
    expect(after?.messages.filter((m) => m.kind === "message").every((m) => m.state === "delivered")).toBe(
      true,
    );
    expect(after?.messages.at(-1)?.notice).toBe("resumed");
    expect(t.settled).toEqual([`talk:${thread?.key}`]);
    t.tick(20_000);
    await t.directory.send(x, "beta", "after", false, signal);
    expect(t.directory.talk().threads[0]?.messages.at(-1)).toMatchObject({
      text: "after",
      state: "delivered",
    });
  });

  test("holds a pair that writes too fast; dropping keeps what it held from ever arriving", async () => {
    const t = fakeDirectory();
    const x = t.chat("x", "Alpha");
    const y = t.chat("y", "Beta");
    const held = await talkUntilHeld(
      t.directory,
      t.tick,
      [x, "alpha"],
      [y, "beta"],
      1_000,
      TALK_PAIR_PER_MINUTE + 1,
    );
    expect(held?.message).toContain("in a minute");
    const key = t.directory.talk().threads[0]?.key as string;
    expect(t.directory.talk().threads[0]?.held?.reason).toBe("rate");
    const before = t.sent.length;
    t.directory.drop(key);
    expect(t.sent).toHaveLength(before);
    const thread = t.directory.talk().threads[0];
    expect(thread?.held).toBeUndefined();
    expect(thread?.messages.find((m) => m.text === `m${TALK_PAIR_PER_MINUTE}`)).toMatchObject({
      state: "dropped",
      note: "Dropped by the owner.",
    });
    expect(thread?.messages.at(-1)?.notice).toBe("dropped");
    expect(t.settled).toEqual([`talk:${key}`]);
    expect(() => t.directory.drop(key)).toThrow("Nothing in this conversation waits");
  });

  test("the owner writing into the thread starts the count over", async () => {
    const t = fakeDirectory();
    const x = t.chat("x", "Alpha");
    const y = t.chat("y", "Beta");
    expect(
      await talkUntilHeld(t.directory, t.tick, [x, "alpha"], [y, "beta"], 20_000, TALK_WITHOUT_OWNER - 1),
    ).toBeUndefined();
    const key = t.directory.talk().threads[0]?.key as string;
    t.tick(20_000);
    await t.directory.ownerSend("alpha", "stop and summarise", key);
    expect(t.sent.at(-1)).toEqual({
      to: "chat:x",
      text: "[vidar] The owner says (about your conversation with @beta): stop and summarise",
    });
    // Without the owner the next two would make 13 in a row.
    expect(await talkUntilHeld(t.directory, t.tick, [x, "alpha"], [y, "beta"], 20_000, 2)).toBeUndefined();
    const thread = t.directory.talk().threads[0];
    expect(thread?.messages.filter((m) => m.from === "owner").map((m) => [m.to, m.state])).toEqual([
      ["alpha", "delivered"],
    ]);
    expect(thread?.held).toBeUndefined();
  });
});

describe("delivery", () => {
  test("a message stays on its way until the receiver's queue hands it over", async () => {
    const t = fakeDirectory();
    const a = t.chat("a", "Alpha");
    t.chat("b", "Beta");
    t.hold();
    await t.directory.send(a, "beta", "when you are free", false, signal);
    expect(t.directory.talk().threads[0]?.messages[0]).toMatchObject({ state: "pending" });
    expect(t.directory.talk().threads[0]?.pending).toBe(1);
    t.release();
    expect(t.directory.talk().threads[0]?.messages[0]).toMatchObject({ state: "delivered" });
    expect(t.directory.talk().threads[0]?.pending).toBe(0);
  });

  test("an answer to a sender that waits is read as its answer, not delivered again", async () => {
    const t = fakeDirectory();
    const a = t.chat("a", "Alpha");
    const b = t.chat("b", "Beta");
    const arrival = t.arrival();
    const asking = t.directory.send(a, "beta", "What is on the list?", true, signal);
    await arrival;
    expect(t.sent.map((s) => s.to)).toEqual(["chat:b"]);
    await t.directory.send(b, "alpha", "Milk and eggs.", false, signal);
    expect(await asking).toBe("Milk and eggs.");
    // Never typed into the sender, which already has it as its tool's answer.
    expect(t.sent.map((s) => s.to)).toEqual(["chat:b"]);
    const messages = t.directory.talk().threads[0]?.messages ?? [];
    expect(messages.map((m) => [m.from, m.state])).toEqual([
      ["alpha", "delivered"],
      ["beta", "read"],
    ]);
    // Both conversations keep the answer as the reply to the question.
    const replies = t.recorded.filter(
      (r) => r.event.kind === "agent_message" && r.event.messageId.endsWith(":reply"),
    );
    expect(replies.map((r) => r.conversation)).toEqual(["chat:b", "chat:a"]);
  });

  test("a waiting sender gets the receiver's answer from its turn when it writes none back", async () => {
    const t = fakeDirectory();
    const a = t.chat("a", "Alpha");
    t.chat("b", "Beta");
    const arrival = t.arrival();
    const asking = t.directory.send(a, "beta", "Status?", true, signal);
    await arrival;
    t.answer("All green.");
    t.directory.status("chat", "b", "working");
    t.directory.status("chat", "b", "idle");
    expect(await asking).toBe("All green.");
  });
});

describe("in the service", () => {
  let dir: string;
  let db: ServiceDatabase;
  let service: RunningService;
  let calls: CallRequest[];
  let script: AssistantMessage[];

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), "vidar-agents-")));
    db = openDatabase(":memory:");
    calls = [];
    script = [];
    service = startTestService(db, dir, { calls, script }).service;
  });

  afterEach(async () => {
    await service.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const messagesOf = (chatId: string) =>
    db.listChatMessages(chatId).flatMap((m) => (m.event?.kind === "agent_message" ? [m.event] : []));

  test("one chat asks another by handle and waits for its answer; both keep the messages, the thread and the canvas show them", async () => {
    const c = await connect(service.port);
    c.send(hello);
    await c.next("state");
    // The chat that answers, at rest after its first turn (the fake model echoes).
    const b = (
      await c.request({ type: "chat_create", model: "fake/echo-1", text: "You keep the shopping list." })
    ).createdId as string;
    const ready = await c.next(
      "state",
      (s) => s.state.chats.find((chat) => chat.id === b)?.status === "idle",
    );
    const handle = ready.state.talk.agents.find((agent) => agent.id === `chat:${b}`)?.handle as string;

    script.push(
      scriptedAnswer(
        toolCallBlock(
          "agent_send",
          { to: handle, message: "What is on the list?", wait: true },
          { id: "s1" },
        ),
      ),
      scriptedAnswer("Milk and eggs."),
      scriptedAnswer("B says: milk and eggs."),
    );
    const a = (await c.request({ type: "chat_create", model: "fake/echo-1", text: "Ask the other chat" }))
      .createdId as string;
    const done = await c.next(
      "state",
      (s) =>
        s.state.chats.find((chat) => chat.id === a)?.status === "idle" &&
        messagesOf(a).some((m) => m.direction === "in"),
    );

    // B got the message as a follow-up that names the sender and says it waits.
    const toB = calls.find((call) => JSON.stringify(call.context.messages).includes("What is on the list?"));
    const aHandle = done.state.talk.agents.find((agent) => agent.id === `chat:${a}`)?.handle;
    expect(JSON.stringify(toB?.context.messages)).toContain(
      `[vidar] @${aHandle} (Vidar) says: What is on the list? (it waits for your answer: give it in your reply)`,
    );
    // A's tool result is B's answer.
    const result = db
      .listChatMessages(a)
      .find((m) => m.event?.kind === "tool_result" && m.event.callId === "s1")?.event as
      | Extract<RunEvent, { kind: "tool_result" }>
      | undefined;
    expect(result?.output).toContain("Milk and eggs.");

    expect(messagesOf(a).map((m) => [m.direction, m.text])).toEqual([
      ["out", "What is on the list?"],
      ["in", "Milk and eggs."],
    ]);
    expect(messagesOf(b).map((m) => [m.direction, m.text])).toEqual([
      ["in", "What is on the list?"],
      ["out", "Milk and eggs."],
    ]);
    const thread = done.state.talk.threads.find((th) => th.key.includes(`chat:${b}`));
    expect(thread?.messages.map((m) => [m.from, m.to, m.state])).toEqual([
      [aHandle ?? "", handle, "delivered"],
    ]);
    const edges = done.state.agentGraph.edges.filter((edge) => edge.kind === "message");
    expect(edges.map((edge) => [edge.from, edge.to])).toEqual([
      [`chat:${a}`, `chat:${b}`],
      [`chat:${b}`, `chat:${a}`],
    ]);
    c.close();
  });

  test("a receiver waiting on an approval gets the message only after its turn ends", async () => {
    const c = await connect(service.port);
    c.send(hello);
    await c.next("state");
    // The fake Claude Code engine asks for an approval on every prompt and waits for it.
    const runId = (await c.request({ type: "run_start", engine: "claude", prompt: "Build it" }))
      .createdId as string;
    await c.next("state", (s) => s.state.runs.find((run) => run.id === runId)?.status === "waiting");

    script.push(
      scriptedAnswer(
        toolCallBlock("agent_send", { to: "build-it", message: "Also add tests" }, { id: "s1" }),
      ),
      scriptedAnswer("Told it."),
    );
    const chatId = (await c.request({ type: "chat_create", model: "fake/echo-1", text: "Tell the run" }))
      .createdId as string;
    const sent = await c.next(
      "state",
      (s) =>
        s.state.chats.find((chat) => chat.id === chatId)?.status === "idle" &&
        s.state.talk.threads.some((th) => th.key.includes(`run:${runId}`)),
    );
    const told = (events: { event: RunEvent }[]) =>
      events.flatMap(({ event }) =>
        event.kind === "message" && event.text.startsWith("[vidar]") ? [event.text] : [],
      );
    expect(sent.state.talk.threads[0]?.messages[0]).toMatchObject({ to: "build-it", state: "pending" });
    expect(told(db.listEvents(runId))).toEqual([]);

    await c.request({ type: "run_answer", runId, approvalId: "a1", allow: true });
    const delivered = await c.next("state", (s) =>
      s.state.talk.threads.some((th) => th.messages[0]?.state === "delivered"),
    );
    expect(delivered.state.talk.threads[0]?.messages[0]?.deliveredAt).toBeDefined();
    // A Claude Code run only receives: no reply hint.
    const chatHandle = delivered.state.talk.agents.find((agent) => agent.id === `chat:${chatId}`)?.handle;
    expect(told(db.listEvents(runId))).toEqual([`[vidar] @${chatHandle} (Vidar) says: Also add tests`]);
    c.close();
  });

  test("the owner writes into a held thread, lets it continue and drops what it held", async () => {
    const c = await connect(service.port);
    c.send(hello);
    await c.next("state");
    const a = (await c.request({ type: "chat_create", model: "fake/echo-1", text: "One" }))
      .createdId as string;
    await c.next("state", (s) => s.state.chats.find((chat) => chat.id === a)?.status === "idle");
    const b = (await c.request({ type: "chat_create", model: "fake/echo-1", text: "Two" }))
      .createdId as string;
    const ready = await c.next(
      "state",
      (s) => s.state.chats.find((chat) => chat.id === b)?.status === "idle",
    );
    const handleOf = (id: string) =>
      ready.state.talk.agents.find((agent) => agent.id === id)?.handle as string;
    expect(
      await c.request({ type: "talk_send", to: handleOf(`chat:${b}`), text: "Hello from you" }),
    ).toMatchObject({
      ok: true,
    });
    const own = await c.next("state", (s) => s.state.talk.threads.some((th) => th.key === `chat:${b}|owner`));
    expect(own.state.talk.threads.find((th) => th.key === `chat:${b}|owner`)?.messages[0]).toMatchObject({
      from: "owner",
      text: "Hello from you",
    });
    expect(await c.request({ type: "talk_resume", thread: `chat:${b}|owner` })).toMatchObject({
      ok: false,
      error: expect.stringContaining("Nothing in this conversation waits"),
    });
    c.close();
  });
});
