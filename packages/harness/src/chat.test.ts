import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  type Account,
  type AssistantMessage,
  type AssistantMessageEvent,
  type CallRequest,
  emptyUsage,
  type Llm,
  type Message,
  type ToolResultMessage,
} from "@vidar/llm";
import { eventsFor, scriptedAnswer, textBlock, toolCallBlock } from "@vidar/llm/testing";
import type { RunEvent } from "@vidar/protocol";
import { ADVISOR_SYSTEM_PROMPT } from "./advisor.ts";
import { type ChatStart, startChat } from "./chat.ts";
import { type ChatHistoryItem, notesFrom, toModelMessages } from "./conversation.ts";
import type { DeviceAccess } from "./devices.ts";
import type { AgentHandle, ConversationChange } from "./engine.ts";
import { NO_GATES } from "./gates.ts";
import type { JiraAccess } from "./jira.ts";
import type { ToolGroupName } from "./tool-groups.ts";
import type { AgentProfile, MemoryAccess } from "./turn.ts";

const oauthAccount: Account = {
  id: "acc-1",
  provider: "faux",
  label: "Plan",
  kind: "oauth",
  order: 0,
  createdAt: "2026-11-20T00:00:00.000Z",
};

/** A step that streams `deltas` and then never answers, until the call is aborted. */
interface Hang {
  hang: string[];
}

/** An `Llm` whose calls replay `steps` in order, streaming each answer's text, and records each request. */
function fakeLlm(steps: (AssistantMessage | Hang)[]) {
  const requests: CallRequest[] = [];
  const unsupported = (): never => {
    throw new Error("not used by chats");
  };
  const llm: Llm = {
    providers: () => [],
    accounts: () => [oauthAccount],
    models: async () => [],
    addApiKey: unsupported,
    addLocal: unsupported,
    login: unsupported,
    remove: unsupported,
    reorder: unsupported,
    rename: unsupported,
    setRotation: unsupported,
    rotation: () => "failover",
    setFallbackModel: unsupported,
    fallbackModel: () => undefined,
    price: () => undefined,
    call(request) {
      requests.push(request);
      const step = steps.shift();
      if (step === undefined) throw new Error("no scripted answer left");
      if ("hang" in step) {
        const partial = scriptedAnswer("");
        return {
          events: (async function* (): AsyncGenerator<AssistantMessageEvent> {
            for (const delta of step.hang) yield { type: "text_delta", contentIndex: 0, delta, partial };
          })(),
          result: () => new Promise<AssistantMessage>(() => {}),
          account: () => oauthAccount,
        };
      }
      return {
        events: (async function* () {
          yield* eventsFor(step);
        })(),
        result: async () => step,
        account: () => oauthAccount,
      };
    },
  };
  return { llm, requests };
}

/**
 * Stores what the chat's agent reports the way the service does: the user's own text, assistant
 * answers with the provider's message, and everything else as context rows.
 */
function chatStore() {
  const history: ChatHistoryItem[] = [];
  const events: RunEvent[] = [];
  const waiters: { ready: () => boolean; resolve: () => void }[] = [];
  let draft = "";
  const at = () => new Date().toISOString();
  const wake = () => {
    for (const waiter of [...waiters]) {
      if (!waiter.ready()) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  };
  /** Resolves once `ready` holds, checked after everything the agent reports. */
  const until = (ready: () => boolean): Promise<void> => {
    if (ready()) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    waiters.push({ ready, resolve });
    return promise;
  };
  return {
    history,
    events,
    sink: {
      emit(event: RunEvent) {
        events.push(event);
        wake();
      },
      raw() {},
      delta(text: string) {
        draft += text;
        wake();
      },
      conversation(change: ConversationChange) {
        if (change.kind === "message" && change.message.role === "user") {
          const { content, thinking } = change.message;
          // Like the service: the message as the model got it, where its recorded thinking must come back.
          history.push({
            role: "user",
            text: typeof content === "string" ? content : "",
            at: at(),
            ...(thinking === undefined ? {} : { payload: change.message }),
          });
        } else if (change.kind === "message" && change.message.role === "assistant") {
          draft = "";
          const text = change.message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
          history.push({ role: "assistant", text, at: at(), payload: change.message });
        } else {
          history.push({ role: "context", text: "", at: at(), payload: change });
        }
      },
    },
    /** The first event of `kind`, once it arrived. */
    async next(kind: RunEvent["kind"]): Promise<RunEvent> {
      await until(() => events.some((event) => event.kind === kind));
      return events.find((event) => event.kind === kind) as RunEvent;
    },
    /** Resolves at the `count`th idle status: a chat starts idle, then goes idle again after every turn. */
    idle: (count: number) =>
      until(
        () => events.filter((event) => event.kind === "status" && event.status === "idle").length >= count,
      ),
    drafted: (text: string) => until(() => draft === text),
    until,
  };
}

const resultText = (message: Message | undefined) =>
  message?.role === "toolResult"
    ? message.content.map((block) => (block.type === "text" ? block.text : "")).join("")
    : "";

let folder: string;
const handles: AgentHandle[] = [];

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "vidar-chat-")));
  await writeFile(join(folder, "note.txt"), "alpha\nbeta\n");
});

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.stop();
  await rm(folder, { recursive: true, force: true });
});

/** For tests about something else: no plan reminders, no forced first plan. */
const noReminders: Partial<ChatStart> = {
  planReminders: () => ({ enabled: false, max: 3, firstPlan: false }),
};

function openChat(
  steps: (AssistantMessage | Hang)[],
  history: ChatHistoryItem[] = [],
  extra: Partial<ChatStart> = {},
) {
  const { llm, requests } = fakeLlm(steps);
  const store = chatStore();
  const handle = startChat(
    llm,
    // Gates (ADR 0041) are off unless a test is about them: the scripts here write without reading first.
    { chatId: "chat-1", cwd: folder, model: "faux/faux-1", history, gates: () => NO_GATES, ...extra },
    store.sink,
  );
  handles.push(handle);
  return { handle, store, requests };
}

test("a chat starts idle and its agent reads a file in the chat's folder without asking", async () => {
  const { handle, store, requests } = openChat([
    scriptedAnswer([textBlock("Reading it."), toolCallBlock("read", { path: "note.txt" }, { id: "r1" })]),
    scriptedAnswer("It starts with alpha."),
  ]);
  expect(store.events).toEqual([
    { kind: "status", status: "starting" },
    { kind: "status", status: "idle" },
  ]);

  handle.send("What is in note.txt?");
  await store.idle(2);

  expect(store.events.some((event) => event.kind === "approval")).toBe(false);
  const [first, second] = requests;
  // The chat's agent has every tool a run has, and its prompt says it works in the folder.
  const tools = first?.context.tools?.map((tool) => tool.name) ?? [];
  for (const name of ["read", "grep", "glob", "edit", "write", "shell", "todo", "ask", "task", "skill"]) {
    expect(tools).toContain(name);
  }
  expect(userText(first?.context.messages[0])).toContain(`Working directory: ${folder}`);
  expect(first?.context.systemPrompt).toContain("through your tools");
  expect(first?.context.systemPrompt).not.toContain("no tools");
  expect(first?.sessionId).toBe("chat-1");
  expect(resultText(second?.context.messages.at(-1))).toContain("alpha");
  // What the agent was told of its surroundings is a context row too (ADR 0062).
  expect(store.history.map((item) => item.role)).toEqual([
    "context",
    "user",
    "assistant",
    "context",
    "assistant",
  ]);
  expect(store.history.at(-1)?.text).toBe("It starts with alpha.");
});

test("a write waits for the user's approval and happens only after allow", async () => {
  const { handle, store } = openChat([
    scriptedAnswer(toolCallBlock("write", { path: "out.txt", content: "beta\n" }, { id: "w1" })),
    scriptedAnswer("Wrote out.txt."),
  ]);
  handle.send("Write beta to out.txt");

  const approval = await store.next("approval");
  expect(approval).toMatchObject({ approvalId: "w1", tool: "write" });
  expect(store.events.findLast((event) => event.kind === "status")).toEqual({
    kind: "status",
    status: "waiting",
  });
  expect(await stat(join(folder, "out.txt")).catch(() => undefined)).toBeUndefined();

  handle.answer("w1", { allow: true });
  await store.idle(2);
  expect(await readFile(join(folder, "out.txt"), "utf8")).toBe("beta\n");
  const checkpoint = await store.next("checkpoint");
  expect(checkpoint).toMatchObject({ turn: 1, files: [{ path: "out.txt", change: "added" }] });

  // Undo of the turn puts the folder back; the agent hears about it with the next message.
  if (checkpoint.kind !== "checkpoint") throw new Error("not a checkpoint");
  await handle.undo(checkpoint.checkpointId);
  expect(await stat(join(folder, "out.txt")).catch(() => undefined)).toBeUndefined();
});

test("write mode changes files unasked but asks before a shell command that does not only read", async () => {
  const { handle, store, requests } = openChat([
    scriptedAnswer(toolCallBlock("write", { path: "out.txt", content: "beta\n" }, { id: "w1" })),
    scriptedAnswer(toolCallBlock("shell", { command: "node -e 1" }, { id: "s1" })),
    scriptedAnswer("Done."),
  ]);
  handle.send("Write and run", { approvals: "write", thinking: "high" });

  expect(await store.next("approval")).toMatchObject({ approvalId: "s1", tool: "shell" });
  expect(await readFile(join(folder, "out.txt"), "utf8")).toBe("beta\n");
  expect(requests[0]?.context.thinking).toBe("high");
  handle.answer("s1", { allow: false });
  await store.idle(2);
});

test("a later thinking level rides on its message; the conversation's level stays on top, after a restart too", async () => {
  const first = openChat([scriptedAnswer("Planned."), scriptedAnswer("Done.")]);
  first.handle.send("Plan the migration", { approvals: "yolo", thinking: "high" });
  await first.store.idle(2);
  first.handle.send("Go on", { approvals: "yolo", thinking: "low" });
  await first.store.idle(3);
  const levels = (messages: readonly Message[] | undefined) =>
    (messages ?? []).flatMap((message) => (message.role === "user" ? [message.thinking] : []));
  expect(first.requests.map((request) => request.context.thinking)).toEqual(["high", "high"]);
  expect(levels(first.requests[1]?.context.messages)).toEqual(["high", "low"]);
  // The earlier messages go again as they were.
  expect(first.requests[1]?.context.messages.slice(0, 2)).toEqual([
    ...(first.requests[0]?.context.messages ?? []),
    expect.objectContaining({ role: "assistant" }),
  ]);
  await first.handle.stop();

  // Restored, the conversation sends the same top level and the same recorded changes; low goes on.
  const second = openChat([scriptedAnswer("Still going.")], first.store.history);
  second.handle.send("And then?", { approvals: "yolo", thinking: "low" });
  await second.store.idle(2);
  expect(second.requests[0]?.context.thinking).toBe("high");
  expect(levels(second.requests[0]?.context.messages)).toEqual(["high", "low", undefined]);
});

test("auto picks each message's level from the message", async () => {
  const { handle, store, requests } = openChat([scriptedAnswer("Sure."), scriptedAnswer("Because.")]);
  handle.send("thanks", { approvals: "yolo", thinking: "auto" });
  await store.idle(2);
  handle.send("Why does the retry loop give up after three tries?", { approvals: "yolo", thinking: "auto" });
  await store.idle(3);
  const users = (requests[1]?.context.messages ?? []).filter((message) => message.role === "user");
  expect(users.map((message) => message.thinking)).toEqual(["low", "medium"]);
  expect(requests[1]?.context.thinking).toBe("low");
});

test("yolo runs a shell command unasked; a message without controls still asks", async () => {
  const yolo = openChat([
    scriptedAnswer(toolCallBlock("shell", { command: "echo hi" }, { id: "s1" })),
    scriptedAnswer("Ran it."),
  ]);
  yolo.handle.send("Run it", { approvals: "yolo" });
  await yolo.store.idle(2);
  expect(yolo.store.events.some((event) => event.kind === "approval")).toBe(false);
  expect(yolo.store.events.find((event) => event.kind === "tool_result")).toMatchObject({ ok: true });

  const plain = openChat([
    scriptedAnswer(toolCallBlock("write", { path: "out.txt", content: "beta\n" }, { id: "w2" })),
  ]);
  plain.handle.send("Write beta");
  expect(await plain.store.next("approval")).toMatchObject({ approvalId: "w2" });
  // No thinking picked: the level comes from the message, as with auto.
  expect(plain.requests[0]?.context.thinking).toBe("low");
});

test("the stored history, tool calls included, replays to the model in the next session", async () => {
  const first = openChat([
    scriptedAnswer([textBlock("Reading it."), toolCallBlock("read", { path: "note.txt" }, { id: "r1" })]),
    scriptedAnswer("It starts with alpha."),
  ]);
  first.handle.send("What is in note.txt?");
  await first.store.idle(2);
  await first.handle.stop();

  // A new session (the service restarted) continues from what was stored.
  const second = openChat([scriptedAnswer("Yes, alpha.")], first.store.history);
  second.handle.send("Sure?");
  await second.store.idle(2);

  const messages = second.requests[0]?.context.messages ?? [];
  expect(messages.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "toolResult",
    "assistant",
    "user",
  ]);
  expect(messages[1]).toEqual(first.requests[1]?.context.messages[1] as Message);
  expect((messages[2] as ToolResultMessage).toolCallId).toBe("r1");
  expect(resultText(messages[2])).toContain("alpha");
  expect(messages[4]).toMatchObject({ role: "user", content: "Sure?" });
});

test("stopping a turn keeps the answer written so far, and the chat takes the next message", async () => {
  const { handle, store, requests } = openChat([{ hang: ["Half an ", "answer"] }, scriptedAnswer("Again.")]);
  handle.send("go");
  await store.drafted("Half an answer");

  await handle.interrupt();
  expect(store.events.findLast((event) => event.kind === "status")).toEqual({
    kind: "status",
    status: "idle",
  });
  expect(store.history.at(-1)).toMatchObject({ role: "assistant", text: "Half an answer" });

  handle.send("go on");
  await store.idle(3);
  expect(requests[1]?.context.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
});

test("replay answers tool calls that never got a result and starts from the latest compaction", () => {
  const at = "2026-11-20T10:00:00.000Z";
  const call = scriptedAnswer(toolCallBlock("read", { path: "a.txt" }, { id: "lost" }));
  const summary: Message = { role: "user", content: "[Summary] earlier work", timestamp: 1 };
  const messages = toModelMessages([
    { role: "user", text: "old", at },
    {
      role: "context",
      text: "",
      at,
      payload: { kind: "compacted", messages: [summary] } satisfies ConversationChange,
    },
    { role: "assistant", text: "", at, payload: call },
    { role: "user", text: "next", at },
    // A damaged row is skipped rather than breaking the chat.
    { role: "context", text: "", at, payload: { kind: "message", message: { role: "nobody" } } },
  ]);
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "toolResult", "user"]);
  expect(messages[0]).toBe(summary);
  expect(messages[2]).toMatchObject({ toolCallId: "lost", isError: true });
});

function profile(fields: Partial<AgentProfile>): AgentProfile {
  return { name: "lean", source: "user", path: join(folder, "lean.md"), instructions: "", ...fields };
}

const userText = (message: Message | undefined) =>
  message?.role === "user" && typeof message.content === "string" ? message.content : "";

test("a note survives a compaction and a restart, outside the cached system prompt", async () => {
  const first = openChat([
    scriptedAnswer(toolCallBlock("notes", { action: "write", text: "Goal: ship F10." }, { id: "n1" })),
    // A prompt this large fills the default window past the threshold: the next call compacts first.
    scriptedAnswer("Noted.", { usage: { ...emptyUsage(), input: 100_000 } }),
    // The draft names no term the conversation lacks and misses none: it stands without a check.
    scriptedAnswer("## Goal\nShip F10."),
    scriptedAnswer("Still on it."),
  ]);
  first.handle.send("Remember the goal: ship F10.");
  await first.store.idle(2);
  first.handle.send("Next step?");
  await first.store.idle(3);

  const [, noted, summary, after] = first.requests;
  // The summary is asked as the conversation's next message, on its cached prefix (ADR 0028).
  expect(summary?.context.systemPrompt).toBe(noted?.context.systemPrompt as string);
  expect(summary?.context.tools).toEqual(noted?.context.tools);
  expect(userText(summary?.context.messages.at(-1))).toContain("Context maintenance");
  expect(first.store.events.some((event) => event.kind === "compacted")).toBe(true);
  expect(userText(after?.context.messages[0])).toContain("summarised");
  expect(after?.context.systemPrompt).not.toContain("Goal: ship F10.");
  expect(userText(after?.context.messages[0])).toContain("Your notes as they are now:");
  expect(userText(after?.context.messages[0])).toContain("Goal: ship F10.");
  await first.handle.stop();

  expect(notesFrom(first.store.history)).toBe("Goal: ship F10.");
  const second = openChat([scriptedAnswer("Yes.")], first.store.history);
  second.handle.send("Still the goal?");
  await second.store.idle(2);
  expect(second.requests[0]?.context.systemPrompt).not.toContain("Goal: ship F10.");
  expect(userText(second.requests[0]?.context.messages.at(-1))).toContain("Goal: ship F10.");
});

test("a profile's summarizer model writes the summary; the conversation goes on on its own model", async () => {
  const { handle, store, requests } = openChat([
    scriptedAnswer("First answer."),
    scriptedAnswer("Second answer."),
    scriptedAnswer("## Goal\nTwo questions."),
    scriptedAnswer("Third answer."),
  ]);
  const controls = { approvals: "yolo" as const, profile: profile({ summarizer: "faux/summary-1" }) };
  handle.send("First question?", controls);
  await store.idle(2);
  handle.send("Second question?", controls);
  await store.idle(3);
  expect(await handle.compact()).toBe("compacted");
  handle.send("Third question?", controls);
  await store.idle(5);
  expect(requests.map((request) => request.model)).toEqual([
    "faux/faux-1",
    "faux/faux-1",
    "faux/summary-1",
    "faux/faux-1",
  ]);
  expect(userText(requests[3]?.context.messages[0])).toContain("## Goal\nTwo questions.");
});

test("compact on request summarises everything before the latest message, and replay starts from it", async () => {
  const { handle, store, requests } = openChat([
    scriptedAnswer("First answer."),
    scriptedAnswer("Second answer."),
    scriptedAnswer("## Goal\nTwo questions."),
    scriptedAnswer("Third answer."),
  ]);
  // Every compaction works between idles, so each one counts an idle too.
  expect(await handle.compact()).toBe("nothing");
  handle.send("First question?");
  await store.idle(3);
  // One small exchange only: its user message is the latest, so nothing comes before it.
  expect(await handle.compact()).toBe("nothing");
  handle.send("Second question?");
  await store.idle(5);

  expect(await handle.compact()).toBe("compacted");
  expect(requests[2]?.context.systemPrompt).toBe(requests[1]?.context.systemPrompt as string);
  // It names the message from which everything stays word for word.
  expect(userText(requests[2]?.context.messages.at(-1))).toContain("«Second question?»");
  expect(store.events.find((event) => event.kind === "compacted")).toMatchObject({
    messages: 2,
    requested: true,
  });
  handle.send("Third question?");
  await store.idle(7);
  const after = requests[3]?.context.messages ?? [];
  // The summary joined the kept user message; the latest exchange stays word for word.
  expect(userText(after[0])).toContain("summarised");
  expect(userText(after[0])).toContain("Second question?");
  expect(after).toHaveLength(3);
  expect(toModelMessages(store.history)).toHaveLength(4);
});

test("clear drops the conversation, plan and notes; the next message starts fresh and so does replay", async () => {
  const { handle, store, requests } = openChat(
    [
      scriptedAnswer(toolCallBlock("notes", { action: "write", text: "Goal: old." }, { id: "n1" })),
      scriptedAnswer("Noted."),
      scriptedAnswer("Fresh answer."),
    ],
    [],
    noReminders,
  );
  handle.send("Remember: old.");
  await store.idle(2);

  handle.clear();
  expect(store.events.at(-1)).toMatchObject({ kind: "compacted", cleared: true, messages: 4 });
  handle.send("Hello again.");
  await store.idle(3);
  const fresh = requests[2]?.context;
  expect(fresh?.messages).toHaveLength(1);
  // A cleared conversation hears its surroundings again, as a new one does.
  expect(userText(fresh?.messages[0])).toContain(`Working directory: ${folder}`);
  expect(userText(fresh?.messages[0])).toEndWith("</system-reminder>\n\nHello again.");
  expect(fresh?.systemPrompt).not.toContain("Goal: old.");
  await handle.stop();

  expect(notesFrom(store.history)).toBe("");
  expect(toModelMessages(store.history).map((message) => message.role)).toEqual(["user", "assistant"]);
});

test("the user's plan replaces the agent's, is told before the next message, and the todo tool goes on from it", async () => {
  const { handle, store, requests } = openChat(
    [
      scriptedAnswer(toolCallBlock("todo", { items: [{ text: "Read the board" }, { text: "Old step" }] })),
      scriptedAnswer("Planned."),
      scriptedAnswer(toolCallBlock("todo", { mark: [{ item: 2, status: "done" }] })),
      scriptedAnswer("Done with step 2."),
    ],
    [],
    noReminders,
  );
  handle.send("Plan it.");
  await store.idle(2);

  handle.setPlan([
    { text: "Read the board", status: "done" },
    { text: "Power the STM32", status: "in_progress" },
    { text: "Decode the frames", status: "pending" },
  ]);
  expect(store.events.at(-1)).toMatchObject({ kind: "todo", items: [{}, { text: "Power the STM32" }, {}] });
  handle.send("Go on.");
  await store.idle(3);

  const told = userText(requests[2]?.context.messages.at(-1));
  expect(told).toContain("The user changed your plan");
  expect(told).toContain("2. [~] Power the STM32");
  expect(told.endsWith("Go on.")).toBe(true);
  // The agent's mark applied to the user's list, not to its own old one.
  const plans = store.events.filter((event) => event.kind === "todo");
  expect(plans.at(-1)).toMatchObject({
    items: [
      { text: "Read the board", status: "done" },
      { text: "Power the STM32", status: "done" },
      { text: "Decode the frames", status: "pending" },
    ],
  });
});

test("a clear that keeps the plan brings it back to the model with the next message", async () => {
  const { handle, store, requests } = openChat(
    [
      scriptedAnswer(toolCallBlock("todo", { items: [{ text: "Read the board", status: "in_progress" }] })),
      scriptedAnswer("Planned."),
      scriptedAnswer("Going on."),
    ],
    [],
    noReminders,
  );
  handle.send("Plan it.");
  await store.idle(2);
  const plans = () => store.events.filter((event) => event.kind === "todo").length;
  const before = plans();

  handle.clear({ keepPlan: true });
  expect(plans()).toBe(before);
  handle.send("Wake.");
  await store.idle(3);
  const fresh = requests[2]?.context.messages ?? [];
  expect(fresh).toHaveLength(1);
  expect(userText(fresh[0])).toContain("1. [~] Read the board");
});

test("compact and clear are refused while a turn works", async () => {
  const { handle, store } = openChat([{ hang: ["Thinking"] }]);
  handle.send("Go.");
  await store.drafted("Thinking");
  await expect(handle.compact()).rejects.toThrow("turn is over");
  expect(() => handle.clear()).toThrow("turn is over");
  await handle.interrupt();
});

test("rewind replaces the turn's exploration with the report, for the model and for replay", async () => {
  const { handle, store, requests } = openChat([
    scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "r1" })),
    scriptedAnswer(toolCallBlock("rewind", { report: "note.txt starts with alpha." }, { id: "rw" })),
    scriptedAnswer("It starts with alpha."),
  ]);
  handle.send("What is in note.txt?");
  await store.idle(2);

  const messages = requests[2]?.context.messages ?? [];
  expect(messages).toHaveLength(1);
  const text = userText(messages[0]);
  expect(text).toContain(
    "</system-reminder>\n\nWhat is in note.txt?\n\n[You rewound your exploration of this turn. Your report:]\nnote.txt starts with alpha.\n(The exploration is archived as ctx:",
  );
  // The archived exploration comes back word for word.
  const ref = /ctx:[0-9a-f]+/.exec(text)?.[0] ?? "";
  expect(ref).not.toBe("");
  expect(store.events.find((event) => event.kind === "compacted")).toMatchObject({ messages: 4 });
  const replayed = toModelMessages(store.history);
  expect(replayed.map((message) => message.role)).toEqual(["user", "assistant"]);
  expect(replayed[0]).toEqual(messages[0] as Message);
  const again = openChat([
    scriptedAnswer(toolCallBlock("context_get", { ref }, { id: "g1" })),
    scriptedAnswer("ok"),
  ]);
  again.handle.send("get it");
  await again.store.idle(2);
  // Another session's in-memory archive does not hold it: the archive belongs to its session.
  expect(again.requests[1]?.context.messages.at(-1)).toMatchObject({ role: "toolResult", isError: true });
});

test("rewind next to other calls is refused and folds nothing; the other calls run", async () => {
  const { handle, store, requests } = openChat([
    scriptedAnswer([
      toolCallBlock("read", { path: "note.txt" }, { id: "r1" }),
      toolCallBlock("rewind", { report: "Found it." }, { id: "rw" }),
    ]),
    scriptedAnswer("It starts with alpha."),
  ]);
  handle.send("What is in note.txt?");
  await store.idle(2);

  const messages = requests[1]?.context.messages ?? [];
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "toolResult", "toolResult"]);
  expect(resultText(messages[2])).toContain("alpha");
  expect(resultText(messages[3])).toBe("Call rewind alone, in a message with no other tool calls.");
  expect(store.events.some((event) => event.kind === "compacted")).toBe(false);
});

test("prewalk hands the turn to the cheaper model at the first file change, and the next turn plans again", async () => {
  const memory: MemoryAccess = {
    recall: async () => [],
    retain: async (text, tags) => ({ id: "m1", text, tags, updatedAt: "2026-11-24T00:00:00.000Z" }),
    forget: async () => {},
    all: async () => [],
  };
  const { handle, store, requests } = openChat(
    [
      // Remembering a fact is a write-tier call but not a file change: no hand-off yet.
      scriptedAnswer(toolCallBlock("memory", { action: "retain", text: "Likes beta." }, { id: "m1" })),
      scriptedAnswer(toolCallBlock("write", { path: "out.txt", content: "beta\n" }, { id: "w1" })),
      scriptedAnswer("Wrote it.", { model: "cheap-1" }),
      scriptedAnswer("Planned."),
    ],
    [],
    { memory },
  );
  const controls = { approvals: "write" as const, profile: profile({ prewalk: "faux/cheap-1" }) };
  handle.send("Write beta to out.txt", controls);
  await store.idle(2);
  handle.send("And now?", controls);
  await store.idle(3);

  expect(requests.map((request) => request.model)).toEqual([
    "faux/faux-1",
    "faux/faux-1",
    "faux/cheap-1",
    "faux/faux-1",
  ]);
  const models = store.events.filter((event) => event.kind === "model");
  expect(models[1]).toMatchObject({ model: "cheap-1" });
  expect(models[1]?.kind === "model" ? models[1].reason : "").toContain("first file change");
});

test("a helper's file change does not hand the main agent's turn to the prewalk model", async () => {
  const { handle, store, requests } = openChat([
    scriptedAnswer(
      toolCallBlock(
        "task",
        { write: true, tasks: [{ name: "writer", prompt: "Write beta to out.txt", tools: ["write"] }] },
        { id: "t1" },
      ),
    ),
    scriptedAnswer(toolCallBlock("write", { path: "out.txt", content: "beta\n" }, { id: "w1" })),
    scriptedAnswer("Wrote it."),
    scriptedAnswer("The helper wrote it."),
  ]);
  handle.send("Have a helper write beta", {
    approvals: "yolo",
    profile: profile({ prewalk: "faux/cheap-1" }),
  });
  await store.idle(2);
  expect(requests).toHaveLength(4);
  expect(requests.every((request) => request.model === "faux/faux-1")).toBe(true);
});

test("a profile's helper model answers its helpers while the main agent stays on the turn's model", async () => {
  const { handle, store, requests } = openChat([
    scriptedAnswer(
      toolCallBlock("task", { tasks: [{ name: "look", prompt: "Find the note" }] }, { id: "t1" }),
    ),
    scriptedAnswer("note.txt"),
    scriptedAnswer("Found it."),
  ]);
  handle.send("Find the note", { approvals: "yolo", profile: profile({ helpers: "faux/cheap-1" }) });
  await store.idle(2);
  expect(requests.map((request) => request.model)).toEqual(["faux/faux-1", "faux/cheap-1", "faux/faux-1"]);
});

test("a Jira comment goes through unasked unless the user asks before Jira writes, and a board's firmware updates in yolo", async () => {
  const posted: string[] = [];
  let ask = false;
  const jira: JiraAccess = {
    linkedKey: () => "ABC-1",
    inScope: () => true,
    ask: () => ask,
    issue: async () => {
      throw new Error("not used");
    },
    transitions: async () => [],
    comment: async (key, text, callId) => {
      posted.push(`${key}: ${text} (${callId})`);
      return "Posted.";
    },
    transition: async () => "",
    assign: async () => "",
    edit: async () => "",
  };
  // Straight through even where every other change asks; the call's id goes with it for the undo.
  const unasked = openChat(
    [
      scriptedAnswer(toolCallBlock("jira_comment", { text: "Fixed in main." }, { id: "j0" })),
      scriptedAnswer("Posted."),
    ],
    [],
    { jira },
  );
  unasked.handle.send("Comment on it", { approvals: "always-ask" });
  await unasked.store.idle(2);
  expect(unasked.store.events.some((event) => event.kind === "approval")).toBe(false);
  expect(posted).toEqual(["ABC-1: Fixed in main. (j0)"]);

  ask = true;
  const commented = openChat(
    [
      scriptedAnswer(toolCallBlock("jira_comment", { text: "Fixed in main." }, { id: "j1" })),
      scriptedAnswer("Posted."),
    ],
    [],
    { jira },
  );
  commented.handle.send("Comment on it", { approvals: "yolo" });
  const approval = await commented.store.next("approval");
  expect(approval).toMatchObject({ approvalId: "j1", tool: "jira_comment" });
  expect(approval.kind === "approval" ? approval.summary : "").toBe("Comment on ABC-1:\n\nFixed in main.");
  expect(posted).toHaveLength(1);
  commented.handle.answer("j1", { allow: true });
  await commented.store.idle(2);
  expect(posted).toEqual(["ABC-1: Fixed in main. (j0)", "ABC-1: Fixed in main. (j1)"]);

  // A board is the agent's to work on in yolo: it updates the firmware on its own initiative.
  const started: unknown[] = [];
  const devices: DeviceAccess = {
    list: () => [{ id: "fa-00000001", label: "Box", aliases: [], online: true }],
    request: async () => ({ ok: true }),
    camera: async () => {
      throw new Error("not used");
    },
    releases: () => [],
    firmware: async (params) => {
      started.push(params);
    },
    job: () => ({ state: "running" }),
  };
  const flashed = openChat(
    [
      scriptedAnswer(
        toolCallBlock(
          "device_firmware",
          { op: "start", kind: "esp", path: "build/fw.bin", version: "1.2.3" },
          { id: "f1" },
        ),
      ),
      scriptedAnswer("Updating."),
    ],
    [],
    { devices },
  );
  flashed.handle.send("Fix the board", { approvals: "yolo" });
  await flashed.store.idle(2);
  expect(flashed.store.events.some((event) => event.kind === "approval")).toBe(false);
  // A relative image path starts at the agent's working directory, so the service gets it whole.
  expect(started).toEqual([
    {
      deviceId: "fa-00000001",
      kind: "esp",
      path: expect.stringMatching(/[\\/]build[\\/]fw\.bin$/),
      version: "1.2.3",
    },
  ]);
  expect(isAbsolute((started[0] as { path: string }).path)).toBe(true);
});

test("an advisor's blocker makes a call wait for approval even in yolo", async () => {
  const { handle, store, requests } = openChat([
    scriptedAnswer(toolCallBlock("shell", { command: "echo hi" }, { id: "s1" })),
    scriptedAnswer('{"advice":[{"level":"blocker","text":"Not what the user asked.","callId":"s1"}]}'),
    scriptedAnswer("Skipped it."),
  ]);
  handle.send("Say hi", { approvals: "yolo", profile: profile({ advisor: "faux/judge" }) });

  const approval = await store.next("approval");
  expect(approval).toMatchObject({ approvalId: "s1", tool: "shell" });
  expect(approval.kind === "approval" ? approval.summary : "").toContain("Not what the user asked.");
  expect(store.events.find((event) => event.kind === "advice")).toEqual({
    kind: "advice",
    level: "blocker",
    text: "Not what the user asked.",
    callId: "s1",
  });
  expect(requests[1]?.model).toBe("faux/judge");
  expect(requests[1]?.context.systemPrompt).toBe(ADVISOR_SYSTEM_PROMPT);
  handle.answer("s1", { allow: false });
  await store.idle(2);
  expect(store.events.find((event) => event.kind === "tool_result")).toMatchObject({ ok: false });
});

test("an advisor that cannot answer is reported once per turn and the calls still run", async () => {
  const failed = scriptedAnswer([], { stopReason: "error", errorMessage: "No account for judge." });
  const { handle, store } = openChat([
    scriptedAnswer(toolCallBlock("shell", { command: "echo one" }, { id: "s1" })),
    failed,
    scriptedAnswer(toolCallBlock("shell", { command: "echo two" }, { id: "s2" })),
    failed,
    scriptedAnswer("Ran both."),
  ]);
  handle.send("Run both", { approvals: "yolo", profile: profile({ advisor: "faux/judge" }) });
  await store.idle(2);

  const errors = store.events.filter((event) => event.kind === "error");
  expect(errors).toEqual([
    {
      kind: "error",
      message: "The advisor (faux/judge) could not review: No account for judge; calls ran without review.",
    },
  ]);
  expect(store.events.some((event) => event.kind === "approval")).toBe(false);
  const results = store.events.filter((event) => event.kind === "tool_result");
  expect(results.map((event) => event.kind === "tool_result" && event.ok)).toEqual([true, true]);
});

test("a profile sets the turn's tools, instructions and model for that turn only", async () => {
  const { handle, store, requests } = openChat([
    scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "r1" })),
    scriptedAnswer("One."),
    scriptedAnswer("Plain turn."),
  ]);
  const lean = profile({
    tools: ["read"],
    instructions: "Answer in one word.",
    model: "faux/other",
  });
  handle.send("Look", { approvals: "always-ask", profile: lean });
  await store.idle(2);
  handle.send("Again");
  await store.idle(3);

  const [first, , second] = requests;
  // `ask` always stays, and `context_get`: what the loop archives must stay within reach.
  expect(first?.context.tools?.map((tool) => tool.name)).toEqual(["read", "ask", "context_get"]);
  // The profile's instructions come as a context reminder; the system prompt never names a profile.
  expect(userText(first?.context.messages[0])).toContain("## Agent profile: lean\n\nAnswer in one word.");
  expect(first?.context.systemPrompt).not.toContain("Agent profile");
  expect(first?.context.systemPrompt).not.toContain("notes tool");
  expect(first?.model).toBe("faux/other");
  expect(second?.model).toBe("faux/faux-1");
  expect(second?.context.tools?.map((tool) => tool.name)).toContain("notes");
  expect(second?.context.systemPrompt).not.toContain("Agent profile");
  expect(userText(second?.context.messages.at(-1))).toContain("No agent profile is in use now");
});

test("mounted tool groups run through call_tool while the tool list and system prompt stay the same", async () => {
  const jira: JiraAccess = {
    linkedKey: () => undefined,
    inScope: () => true,
    ask: () => false,
    issue: async () => {
      throw new Error("Jira is offline.");
    },
    transitions: async () => [],
    comment: async () => "",
    transition: async () => "",
    assign: async () => "",
    edit: async () => "",
  };
  const first = openChat(
    [
      scriptedAnswer(toolCallBlock("load_tools", { group: "jira" }, { id: "l1" })),
      scriptedAnswer(
        toolCallBlock("call_tool", { tool: "jira_issue", arguments: { key: "ABC-1" } }, { id: "c1" }),
      ),
      scriptedAnswer("Done."),
    ],
    [],
    { jira, toolGroups: [] },
  );
  first.handle.send("Look at my issues");
  await first.store.idle(2);
  const [before, , last] = first.requests;
  const names = (request: typeof before) => request?.context.tools?.map((tool) => tool.name) ?? [];
  expect(names(before)).toEqual(expect.arrayContaining(["load_tools", "call_tool"]));
  expect(names(before)).not.toContain("jira_issue");
  // The prefix the provider caches never changes: same tools, same system prompt.
  expect(last?.context.tools).toEqual(before?.context.tools);
  expect(last?.context.systemPrompt).toBe(before?.context.systemPrompt as string);
  // load_tools brought the rules and schemas as a result; call_tool ran the tool it named.
  const results = (last?.context.messages ?? []).filter((message) => message.role === "toolResult");
  const text = (index: number) => {
    const block = results[index]?.content[0];
    return block?.type === "text" ? block.text : "";
  };
  expect(text(0)).toContain("jira_comment, jira_transition, jira_assign and jira_edit write");
  expect(text(0)).toContain('"key"');
  expect(results[1]?.toolName).toBe("jira_issue");
  expect(text(1)).toContain("Jira is offline.");
  expect(first.store.events.some((event) => event.kind === "tool_call" && event.name === "jira_issue")).toBe(
    true,
  );
  await first.handle.stop();

  // A restored chat keeps its tools mounted: its history called them through call_tool.
  const second = openChat([scriptedAnswer("Still here.")], first.store.history, { jira, toolGroups: [] });
  second.handle.send("Again");
  await second.store.idle(2);
  expect(second.requests[0]?.context.tools).toEqual(before?.context.tools);
});

test("a chat's seldom used core tools stay out of its requests: 8,000 characters fewer of tool schemas", async () => {
  // Opened the way the service opens the owner's chat: the app declared, every other group mounted. With
  // `more` declared too, it has every core tool in its list, as every chat had before the group.
  const stub = {} as never;
  const ownerChat = (toolGroups: ToolGroupName[], steps: AssistantMessage[]) =>
    openChat(steps, [], {
      memory: stub,
      topic: { current: () => undefined, existing: () => [], set() {} },
      handover: stub,
      jira: stub,
      devices: stub,
      field: stub,
      agents: stub,
      mail: stub,
      github: stub,
      cad: { boards: stub } as never,
      ui: stub,
      vidar: stub,
      toolGroups,
    });
  // The old shape also asks call_tool for a name it lacks: the answer lists every mounted tool's name.
  const old = ownerChat(
    ["vidar", "more"],
    [scriptedAnswer(toolCallBlock("call_tool", { tool: "?" }, { id: "c1" })), scriptedAnswer("Hi.")],
  );
  old.handle.send("Hello");
  await old.store.idle(2);
  const { handle, store, requests } = ownerChat(["vidar"], [scriptedAnswer("Hi.")]);
  handle.send("Hello");
  await store.idle(2);
  const before = old.requests[0]?.context.tools ?? [];
  const tools = requests[0]?.context.tools ?? [];
  const chars = (list: readonly unknown[]) => JSON.stringify(list).length;

  // The moved tools leave the list, nothing else does, and the only other change is the catalog's `more` line.
  const seldom = ["ast_grep", "move", "delete", "lsp", "artifact", "handover", "rewind", "chat_topic"];
  const moved = before.filter((tool) => seldom.includes(tool.name));
  expect(moved.map((tool) => tool.name).sort()).toEqual([...seldom].sort());
  const kept = before.filter((tool) => !seldom.includes(tool.name));
  const load = tools.find((tool) => tool.name === "load_tools");
  const oldLoad = before.find((tool) => tool.name === "load_tools");
  expect(tools).toEqual(kept.map((tool) => (tool.name === "load_tools" ? (load ?? tool) : tool)));
  const moreLine = chars([load]) - chars([oldLoad]);
  expect(moreLine).toBeGreaterThan(0);
  // Each moved schema and its comma, less the line that names them.
  const saved = chars(before) - chars(tools);
  expect(saved).toBe(moved.reduce((sum, tool) => sum + chars([tool]) - 1, 0) - moreLine);

  // The catalog no longer carries the mounted tools' names: before, load_tools listed each one and call_tool's
  // enum listed it again. Twice the bare list is the least those two copies took.
  const known = resultText(old.requests[1]?.context.messages.at(-1)).match(/Tools: (.*)\. Call/)?.[1] ?? "";
  const mounted = known.split(", ");
  expect(mounted).toContain("device_status");
  const catalog = JSON.stringify(
    tools.filter((tool) => tool.name === "load_tools" || tool.name === "call_tool"),
  );
  // No enum entry, and no compound name (a plain one like `site` may be a word of a summary).
  for (const name of mounted) {
    expect(catalog).not.toContain(`"${name}"`);
    if (name.includes("_")) expect(catalog).not.toContain(name);
  }
  expect(catalog).not.toContain("enum");
  expect(saved + 2 * known.length).toBeGreaterThanOrEqual(8_000);

  // The tools most conversations call stay in the list.
  const names = tools.map((tool) => tool.name);
  for (const name of ["read", "edit", "shell", "memory", "cd", "notes", "run_code", "vidar_do"])
    expect(names).toContain(name);
  expect(load?.description).toContain("- more: core tools used less often: ast_grep, move, delete, lsp");
  // The moved tools' rules are the group's: shown with it, not in the system prompt.
  expect(requests[0]?.context.systemPrompt).not.toContain("call rewind alone");
  // The topic reminder says how to reach the mounted chat_topic without loading its group first.
  expect(userText(requests[0]?.context.messages[0])).toContain(
    'call call_tool with {"tool": "chat_topic", "arguments": {"topic": "…"}} once in this turn',
  );
});

test("call_tool runs a seldom used core tool, lists the names it knows and answers bad arguments with the schema", async () => {
  const { handle, store, requests } = openChat(
    [
      scriptedAnswer(toolCallBlock("call_tool", { tool: "mv" }, { id: "c1" })),
      scriptedAnswer(
        toolCallBlock("call_tool", { tool: "move", arguments: { from: "note.txt" } }, { id: "c2" }),
      ),
      scriptedAnswer(
        toolCallBlock(
          "call_tool",
          { tool: "move", arguments: { from: "note.txt", to: "moved.txt" } },
          { id: "c3" },
        ),
      ),
      scriptedAnswer(
        toolCallBlock(
          "run_code",
          { code: `await tools.move({ from: "moved.txt", to: "again.txt" });` },
          { id: "c4" },
        ),
      ),
      scriptedAnswer("Moved."),
    ],
    [],
    { toolGroups: [] },
  );
  handle.send("Rename the note", { approvals: "yolo" });
  await store.idle(2);
  const results = (requests.at(-1)?.context.messages ?? []).filter(
    (message) => message.role === "toolResult",
  );
  // An unknown name: the tools it can run.
  expect(resultText(results[0])).toContain('"mv" is not a tool you can run');
  expect(resultText(results[0])).toContain("move");
  // Bad arguments: the problem and the tool's schema, which is in no request.
  expect(resultText(results[1])).toContain("arguments.to is required");
  expect(resultText(results[1])).toContain('"to":{"type":"string"');
  // The real tool ran, through call_tool and from a program.
  expect(results[2]?.toolName).toBe("move");
  expect(results[2]?.isError).toBe(false);
  expect(results[3]?.isError).toBe(false);
  expect(await Bun.file(join(folder, "note.txt")).exists()).toBe(false);
  expect(await readFile(join(folder, "again.txt"), "utf8")).toBe("alpha\nbeta\n");
  expect(store.events.some((event) => event.kind === "tool_call" && event.name === "move")).toBe(true);
  // The cached prefix never changed: the same tools and system prompt on every call.
  for (const request of requests) {
    expect(request.context.tools).toEqual(requests[0]?.context.tools);
    expect(request.context.systemPrompt).toBe(requests[0]?.context.systemPrompt as string);
  }
});

/** Usage of a call that read or wrote `tokens` of cache, priced like Anthropic's 5-minute entries. */
const cacheUsage = (read: number, write: number) => ({
  ...emptyUsage(),
  input: 10,
  cacheRead: read,
  cacheWrite: write,
  cost: { input: 0, output: 0, cacheRead: read * 0.3e-6, cacheWrite: write * 3.75e-6, total: 0 },
});

test("keep-warm sends the latest request again with no answer just before its cache entry expires", async () => {
  jest.useFakeTimers();
  try {
    const { handle, store, requests } = openChat(
      [
        scriptedAnswer("Hi.", { usage: cacheUsage(0, 5000) }),
        scriptedAnswer("", { usage: cacheUsage(5000, 0), stopReason: "length" }),
        scriptedAnswer("", { usage: cacheUsage(5000, 0), stopReason: "length" }),
      ],
      [],
      { keepWarmMs: 30 * 60_000 },
    );
    handle.send("Hello");
    await store.idle(2);
    // Nothing before 90 % of the 5-minute entry's lifetime.
    jest.advanceTimersByTime(4 * 60_000);
    expect(requests).toHaveLength(1);
    jest.advanceTimersByTime(31_000);
    await store.until(() => store.events.some((event) => event.kind === "usage" && event.cacheWarm === true));
    const [real, warm] = requests;
    expect(warm?.context.cacheWarm).toBe(true);
    // Byte for byte what the cache holds, on the account and model that wrote it.
    expect(warm?.context.messages).toEqual(real?.context.messages ?? []);
    expect(warm?.context.systemPrompt).toBe(real?.context.systemPrompt as string);
    expect(warm?.context.tools).toEqual(real?.context.tools);
    // (The scripted answers name their own provider and model.)
    expect(warm).toMatchObject({ model: "scripted/scripted-1", accountId: "acc-1", onlyAccount: true });
    // And again before the refreshed entry expires (once the refresh has planned the next); off stops it.
    for (let tick = 0; tick < 20; tick++) await Promise.resolve();
    jest.advanceTimersByTime(4.5 * 60_000);
    await store.until(
      () => store.events.filter((event) => event.kind === "usage" && event.cacheWarm === true).length === 2,
    );
    handle.keepWarm(0);
    jest.advanceTimersByTime(30 * 60_000);
    expect(requests).toHaveLength(3);
  } finally {
    jest.useRealTimers();
  }
});

test("a provider's documented lifetime sets when keep-warm refreshes (OpenAI GPT-5.6+: 30 minutes)", async () => {
  jest.useFakeTimers();
  try {
    const thirty = (read: number, write: number) => ({ ...cacheUsage(read, write), cacheTtlMs: 30 * 60_000 });
    const { handle, store, requests } = openChat(
      [
        scriptedAnswer("Hi.", { usage: thirty(0, 5000) }),
        scriptedAnswer("", { usage: thirty(5000, 0), stopReason: "length" }),
      ],
      [],
      { keepWarmMs: 2 * 60 * 60_000 },
    );
    handle.send("Hello");
    await store.idle(2);
    // A 5-minute entry would have been refreshed long before; this one waits for 90 % of 30 minutes.
    jest.advanceTimersByTime(26 * 60_000);
    expect(requests).toHaveLength(1);
    jest.advanceTimersByTime(60_000);
    await store.until(() => store.events.some((event) => event.kind === "usage" && event.cacheWarm === true));
    const warm = store.events.find((event) => event.kind === "usage" && event.cacheWarm === true);
    // The refresh read the whole conversation from the cache instead of writing it again.
    expect(warm).toMatchObject({ cacheReadTokens: 5000, cacheWriteTokens: 0 });
    handle.keepWarm(0);
  } finally {
    jest.useRealTimers();
  }
});

test("a large waiting conversation is compacted on its cached prefix before the cache expires", async () => {
  jest.useFakeTimers();
  try {
    const { handle, store, requests } = openChat([
      scriptedAnswer("Long answer.", { usage: { ...cacheUsage(0, 250_000), input: 10 } }),
      scriptedAnswer("## Goal\nA long talk."),
    ]);
    handle.send("Tell me everything");
    await store.idle(2);
    jest.advanceTimersByTime(4.5 * 60_000);
    await store.until(() => store.events.some((event) => event.kind === "compacted"));
    expect(store.events.find((event) => event.kind === "compacted")).toMatchObject({ idle: true });
    expect(requests[1]?.context.systemPrompt).toBe(requests[0]?.context.systemPrompt as string);
    expect(userText(requests[1]?.context.messages.at(-1))).toContain("Context maintenance");
    await store.idle(3);
    // Compacted once: nothing else is planned for a conversation that changed.
    jest.advanceTimersByTime(60 * 60_000);
    expect(requests).toHaveLength(2);
  } finally {
    jest.useRealTimers();
  }
});

test("a small conversation without keep-warm plans nothing while it waits", async () => {
  jest.useFakeTimers();
  try {
    const { handle, store, requests } = openChat([scriptedAnswer("Hi.", { usage: cacheUsage(0, 5000) })]);
    handle.send("Hello");
    await store.idle(2);
    jest.advanceTimersByTime(2 * 60 * 60_000);
    expect(requests).toHaveLength(1);
  } finally {
    jest.useRealTimers();
  }
});

test("the fixed memory block comes back after a clear and after a compaction", async () => {
  const memory: MemoryAccess = {
    recall: async () => [],
    retain: async (text, tags) => ({ id: "m1", text, tags, updatedAt: "2026-11-24T00:00:00.000Z" }),
    forget: async () => {},
    all: async () => [],
    pinned: async () => [
      { id: "m-1", text: "Answer in Turkish.", tags: [], updatedAt: "2026-11-24T00:00:00.000Z" },
    ],
  };
  const { handle, store, requests } = openChat(
    [
      scriptedAnswer("Bir."),
      scriptedAnswer("İki."),
      scriptedAnswer("Üç."),
      // The summary; its terms pass the checks, so no second call checks it.
      scriptedAnswer("## Goal\nTalk."),
      scriptedAnswer("Dört."),
    ],
    [],
    { memory },
  );
  const block =
    "What you remember about this user (pinned memory; recall finds the rest):\n- Answer in Turkish. (m-1)";
  handle.send("One");
  await store.idle(2);
  expect(userText(requests[0]?.context.messages[0])).toContain(block);
  handle.clear();
  handle.send("Two");
  await store.idle(3);
  // A cleared conversation starts like a new one.
  expect(userText(requests[1]?.context.messages[0])).toContain(block);
  handle.send("Three");
  await store.idle(4);
  expect(await handle.compact()).toBe("compacted");
  handle.send("Four");
  await store.idle(6);
  // The summary replaced the first message; the block is back with it.
  const after = userText(requests[4]?.context.messages[0]);
  expect(after).toContain("summarised");
  expect(after).toContain(block);
});

test("a turn that ends with open steps is reminded and goes on until the plan is done", async () => {
  const { handle, store, requests } = openChat(
    [
      scriptedAnswer(
        toolCallBlock("todo", { items: [{ text: "Fix the footer" }, { text: "Add the login page" }] }),
      ),
      scriptedAnswer(toolCallBlock("todo", { mark: [{ item: 1, status: "done" }] })),
      scriptedAnswer("The footer is fixed."),
      // The reminder names the step that was left; the agent goes on with it.
      scriptedAnswer(toolCallBlock("todo", { mark: [{ item: 2, status: "done" }] })),
      scriptedAnswer("Both are done."),
    ],
    [],
    { planReminders: () => ({ enabled: true, max: 3, firstPlan: false }) },
  );
  handle.send("Fix the footer and add a login page.");
  await store.idle(2);

  expect(store.events.filter((event) => event.kind === "plan_reminder")).toEqual([
    { kind: "plan_reminder", open: ["Add the login page"], attempt: 1, max: 3 },
  ]);
  const reminded = userText(requests[3]?.context.messages.at(-1));
  expect(reminded).toContain("You stopped with 1 open step(s) in your plan:\n2. Add the login page");
  expect(requests).toHaveLength(5);
  // One turn: the reminder went on in it.
  expect(store.events.filter((event) => event.kind === "status" && event.status === "idle")).toHaveLength(2);
});

test("an answer that asks the user something ends the turn even with open steps", async () => {
  const { handle, store, requests } = openChat(
    [
      scriptedAnswer(toolCallBlock("todo", { items: [{ text: "Flash the board" }] })),
      scriptedAnswer("Hangi kartı önce güncelleyeyim, Mitsubishi mi Toshiba mı?"),
    ],
    [],
    { planReminders: () => ({ enabled: true, max: 3, firstPlan: false }) },
  );
  handle.send("Update the firmware.");
  await store.idle(2);
  expect(store.events.some((event) => event.kind === "plan_reminder")).toBe(false);
  expect(requests).toHaveLength(2);
});

test("with the setting on, the first message of a chat asks for a plan; a question or a later message does not", async () => {
  const asked = { planReminders: () => ({ enabled: true, max: 3, firstPlan: true }) };
  const first = openChat(
    [
      scriptedAnswer(toolCallBlock("todo", { items: [{ text: "Add the login page", status: "done" }] })),
      scriptedAnswer("Done."),
      scriptedAnswer("Sure."),
    ],
    [],
    asked,
  );
  first.handle.send("Add a login page.");
  await first.store.idle(2);
  expect(userText(first.requests[0]?.context.messages.at(-1))).toContain("You MUST call todo first");
  first.handle.send("Also make the button blue.");
  await first.store.idle(3);
  expect(userText(first.requests[2]?.context.messages.at(-1))).not.toContain("You MUST call todo first");
  // The plan is asked for in the message alone: a tool_choice that changed between calls would rewrite
  // the provider's message cache (ADR 0062).
  expect(first.requests.map((request) => request.context.toolChoice)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);

  const asking = openChat([scriptedAnswer("It is a Bun service.")], [], asked);
  asking.handle.send("What does this repo do?");
  await asking.store.idle(2);
  expect(userText(asking.requests[0]?.context.messages.at(-1))).not.toContain("You MUST call todo first");

  // Left as it starts, a chat asks for none: the plan is the agent's own, as in omp.
  const plain = openChat([scriptedAnswer("Done.")]);
  plain.handle.send("Add a login page.");
  await plain.store.idle(2);
  expect(userText(plain.requests[0]?.context.messages.at(-1))).not.toContain("You MUST call todo first");
});
