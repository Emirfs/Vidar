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
    bots: { list: () => [], message: async () => "c", chatOf: async () => "c" },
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
  await expect(
    directory.send({ kind: "chat", id: "x" }, "chat:y", "one more", false, signal),
  ).rejects.toThrow(`reached ${AGENT_HOPS}`);
  await expect(directory.send({ kind: "chat", id: "x" }, "chat:x", "me", false, signal)).rejects.toThrow(
    "cannot write to itself",
  );
  expect(recorded).toHaveLength(AGENT_HOPS * 2);
});
