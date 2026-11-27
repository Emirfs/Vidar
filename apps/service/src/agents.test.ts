import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest } from "@cockpit/llm";
import { scriptedAnswer, toolCallBlock } from "@cockpit/llm/testing";
import { AGENT_HOPS, type RunEvent } from "@cockpit/protocol";
import { AgentDirectory } from "./agents.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";

let dir: string;
let db: ServiceDatabase;
let service: RunningService;
let calls: CallRequest[];
let script: AssistantMessage[];

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cockpit-agents-")));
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

test("one chat asks another and waits for its answer; both keep the messages and the canvas draws them", async () => {
  const c = await connect(service.port);
  c.send(hello);
  await c.next("state");
  // The chat that answers, at rest after its first turn (the fake model echoes).
  const b = (
    await c.request({ type: "chat_create", model: "fake/echo-1", text: "You keep the shopping list." })
  ).createdId as string;
  await c.next("state", (s) => s.state.chats.find((chat) => chat.id === b)?.status === "idle");

  script.push(
    scriptedAnswer(
      toolCallBlock(
        "agent_send",
        { to: `chat:${b}`, message: "What is on the list?", wait: true },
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
  expect(JSON.stringify(toB?.context.messages)).toContain(`[Message from Ask the other chat (chat:${a})]`);
  expect(JSON.stringify(toB?.context.messages)).toContain("The sender waits for your answer");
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
  const edges = done.state.agentGraph.edges.filter((edge) => edge.kind === "message");
  expect(edges.map((edge) => [edge.from, edge.to])).toEqual([
    [`chat:${a}`, `chat:${b}`],
    [`chat:${b}`, `chat:${a}`],
  ]);
  expect(done.state.agentGraph.nodes.map((node) => node.id)).toEqual(
    expect.arrayContaining([`chat:${a}`, `chat:${b}`]),
  );
  c.close();
});

test(`a chain of agent messages stops after ${AGENT_HOPS}`, async () => {
  const recorded: string[] = [];
  const directory = new AgentDirectory({
    db,
    chats: {
      summaries: () => [],
      send: async () => {},
      record: (chatId, event) => recorded.push(`${chatId}:${event.kind}`),
      statusOf: () => "idle",
      lastSeq: () => 0,
      answersAfter: () => "",
    },
    runs: {
      summaries: () => [],
      send: () => {},
      record: () => {},
      statusOf: () => "idle",
      lastSeq: () => 0,
      answersAfter: () => "",
    },
    devices: { view: () => ({ list: [] }) },
    deviceAgents: { message: async () => "c" },
    deviceChat: async () => "c",
    bots: { list: () => [], message: async () => "c", chatOf: async () => "c" },
    owner: "owner",
    changed: () => {},
  });
  const signal = new AbortController().signal;
  // x and y answer each other: every message goes one hop further.
  for (let hop = 1; hop <= AGENT_HOPS; hop++) {
    const [from, to] = hop % 2 === 1 ? ["x", "chat:y"] : ["y", "chat:x"];
    await directory.send({ kind: "chat", id: from as string }, to as string, `hop ${hop}`, false, signal);
  }
  await expect(
    directory.send({ kind: "chat", id: "x" }, "chat:y", "one more", false, signal),
  ).rejects.toThrow(`reached ${AGENT_HOPS}`);
  await expect(directory.send({ kind: "chat", id: "x" }, "chat:x", "me", false, signal)).rejects.toThrow(
    "cannot write to itself",
  );
  expect(recorded).toHaveLength(AGENT_HOPS * 2);
});
