import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Account,
  AssistantMessage,
  AssistantMessageEvent,
  CallRequest,
  Llm,
  Message,
  ToolResultMessage,
} from "@cockpit/llm";
import { eventsFor, scriptedAnswer, textBlock, toolCallBlock } from "@cockpit/llm/testing";
import type { RunEvent } from "@cockpit/protocol";
import { startChat } from "./chat.ts";
import { type ChatHistoryItem, toModelMessages } from "./conversation.ts";
import type { AgentHandle, ConversationChange } from "./engine.ts";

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
    setRotation: unsupported,
    rotation: () => "failover",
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
          const { content } = change.message;
          history.push({ role: "user", text: typeof content === "string" ? content : "", at: at() });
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
  };
}

const resultText = (message: Message | undefined) =>
  message?.role === "toolResult"
    ? message.content.map((block) => (block.type === "text" ? block.text : "")).join("")
    : "";

let folder: string;
const handles: AgentHandle[] = [];

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "cockpit-chat-")));
  await writeFile(join(folder, "note.txt"), "alpha\nbeta\n");
});

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.stop();
  await rm(folder, { recursive: true, force: true });
});

function openChat(steps: (AssistantMessage | Hang)[], history: ChatHistoryItem[] = [], autoEdit = false) {
  const { llm, requests } = fakeLlm(steps);
  const store = chatStore();
  const handle = startChat(
    llm,
    { chatId: "chat-1", cwd: folder, model: "faux/faux-1", history, autoEdit },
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
  expect(first?.context.systemPrompt).toContain(folder);
  expect(first?.context.systemPrompt).toContain("through your tools");
  expect(first?.context.systemPrompt).not.toContain("no tools");
  expect(first?.sessionId).toBe("chat-1");
  expect(resultText(second?.context.messages.at(-1))).toContain("alpha");
  expect(store.history.map((item) => item.role)).toEqual(["user", "assistant", "context", "assistant"]);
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

test("a YOLO turn writes ordinary files in a chosen folder unasked; a hidden path still asks", async () => {
  const { handle, store, requests } = openChat(
    [
      scriptedAnswer(toolCallBlock("write", { path: "out.txt", content: "beta\n" }, { id: "w1" })),
      scriptedAnswer(toolCallBlock("write", { path: ".env", content: "X=1\n" }, { id: "w2" })),
      scriptedAnswer("Done."),
    ],
    [],
    true,
  );
  handle.send("Write files", { approvals: "yolo", thinking: "high" });

  const approval = await store.next("approval");
  expect(approval).toMatchObject({ approvalId: "w2", tool: "write" });
  expect(await readFile(join(folder, "out.txt"), "utf8")).toBe("beta\n");
  expect(requests[0]?.context.thinking).toBe("high");
  handle.answer("w2", { allow: false });
  await store.idle(2);
  expect(await stat(join(folder, ".env")).catch(() => undefined)).toBeUndefined();
});

test("YOLO asks in the home fallback folder, and a message without controls asks too", async () => {
  const home = openChat([
    scriptedAnswer(toolCallBlock("write", { path: "out.txt", content: "beta\n" }, { id: "w1" })),
    scriptedAnswer("Stopped."),
  ]);
  home.handle.send("Write beta", { approvals: "yolo" });
  expect(await home.store.next("approval")).toMatchObject({ approvalId: "w1" });
  home.handle.answer("w1", { allow: false });
  await home.store.idle(2);

  const chosen = openChat(
    [scriptedAnswer(toolCallBlock("write", { path: "out.txt", content: "beta\n" }, { id: "w2" }))],
    [],
    true,
  );
  chosen.handle.send("Write beta");
  expect(await chosen.store.next("approval")).toMatchObject({ approvalId: "w2" });
  expect(chosen.requests[0]?.context.thinking).toBeUndefined();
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
