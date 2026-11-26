import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest } from "@cockpit/llm";
import type {
  CallEvent,
  ChatMessage,
  ChatStatus,
  PendingApproval,
  PendingQuestion,
  RunStatus,
} from "@cockpit/protocol";
import { CallManager, sentences, spokenDecision, wavFromPcm } from "./calls.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService, voiceStubs } from "./testing.ts";

const CHAT = "chat-1";
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
/** "Speech" for the stubs: the words themselves as 16-bit PCM (padded to an even length). */
const pcm = (words: string) => new TextEncoder().encode(words.length % 2 === 0 ? words : `${words} `);

/**
 * A call manager on a fake chat that records what it was told (status and pending items set by the test).
 * Whisper hears the PCM bytes as text; the voice "speaks" a sentence as `voice:<sentence>`, and while
 * `control.holdSpeech` is set each sentence waits in `held` until released. `until` waits for anything the
 * call or the chat did.
 */
function harness() {
  const events: CallEvent[] = [];
  let wake = Promise.withResolvers<void>();
  const changed = () => {
    wake.resolve();
    wake = Promise.withResolvers<void>();
  };
  const until = async <T>(find: () => T | undefined): Promise<T> => {
    for (;;) {
      const found = find();
      if (found !== undefined && found !== false) return found;
      await wake.promise;
    }
  };
  const chats = {
    status: "idle" as ChatStatus,
    approvals: [] as PendingApproval[],
    questions: [] as PendingQuestion[],
    sent: [] as string[],
    answers: [] as { approvalId: string; allow: boolean }[],
    replies: [] as string[],
    stops: 0,
    live: () => ({ status: chats.status, approvals: chats.approvals, questions: chats.questions }),
    send: async ({ text }: { chatId: string; text: string }) => {
      chats.sent.push(text);
      changed();
    },
    stop: async () => {
      chats.stops++;
      changed();
    },
    answer: (_chatId: string, approvalId: string, decision: { allow: boolean }) => {
      chats.answers.push({ approvalId, allow: decision.allow });
      changed();
    },
    reply: (_chatId: string, _questionId: string, answer: string) => {
      chats.replies.push(answer);
      changed();
    },
  };
  const held: (() => void)[] = [];
  const control = { holdSpeech: false };
  const manager = new CallManager({
    chats,
    transcribe: async (wav) => text(wav.subarray(44)).trim(),
    speak: async (sentence) => {
      if (control.holdSpeech) {
        const { promise, resolve } = Promise.withResolvers<void>();
        held.push(resolve);
        changed();
        await promise;
      }
      return { mime: "audio/wav", bytes: new TextEncoder().encode(`voice:${sentence}`) };
    },
  });
  const owner = {};
  const callId = manager.start(CHAT, owner, (_id, event) => {
    events.push(event);
    changed();
  });
  /** The first event (from `from` on) that matches, once it arrived. */
  const next = (match: (event: CallEvent) => boolean, from = 0) =>
    until(() => events.slice(from).find(match));
  const spoken = () =>
    events.flatMap((e) =>
      e.kind === "audio" ? [text(Buffer.from(e.data, "base64")).slice("voice:".length)] : [],
    );
  const message = (
    role: ChatMessage["role"],
    body: string,
    extra: Partial<ChatMessage> = {},
  ): ChatMessage => ({
    seq: 1,
    at: new Date().toISOString(),
    role,
    text: body,
    ...extra,
  });
  const status = (value: RunStatus) => {
    chats.status = value === "waiting" ? "waiting" : value === "idle" ? "idle" : "working";
    manager.chatStatus(CHAT, value);
  };
  return { manager, chats, events, next, until, spoken, message, status, owner, callId, held, control };
}

test("speech is split into sentences, never inside a code block, and decisions are heard loosely", () => {
  expect(sentences("Hi. This is the first full sentence. And here is the second one!\nLast")).toEqual([
    "Hi. This is the first full sentence.",
    "And here is the second one!",
    "Last",
  ]);
  expect(sentences("Run this:\n```\nls -la. Then more.\n```\nThat lists the files in the folder.")).toEqual([
    "Run this:\n```\nls -la. Then more.\n```",
    "That lists the files in the folder.",
  ]);
  expect(spokenDecision("Allow.")).toBe(true);
  expect(spokenDecision("yes, go ahead")).toBe(true);
  expect(spokenDecision("No!")).toBe(false);
  expect(spokenDecision("Deny it")).toBe(false);
  expect(spokenDecision("what does it do?")).toBeUndefined();
  const wav = wavFromPcm(new Uint8Array([1, 2, 3, 4]));
  expect(text(wav.subarray(0, 4))).toBe("RIFF");
  expect(new DataView(wav.buffer).getUint32(24, true)).toBe(16_000);
  expect(wav.length).toBe(48);
});

test("audio in becomes a transcript, goes to the chat, and the answer comes back as speech in order", async () => {
  const call = harness();
  expect(call.events[0]).toEqual({ kind: "state", state: "listening" });

  call.manager.audio(call.callId, call.owner, pcm("What is in my "), false);
  call.manager.audio(call.callId, call.owner, pcm("inbox today?"), true);
  expect(await call.next((e) => e.kind === "heard")).toEqual({
    kind: "heard",
    text: "What is in my inbox today?",
    final: true,
  });
  await call.next((e) => e.kind === "state" && e.state === "thinking");
  expect(call.chats.sent).toEqual(["What is in my inbox today?"]);

  // The answer streams in: each finished sentence is spoken while the rest is still being written.
  call.status("working");
  call.manager.chatDelta(CHAT, "You have three new items in the inbox. Two are");
  await call.next((e) => e.kind === "audio");
  expect(call.spoken()).toEqual(["You have three new items in the inbox."]);
  call.manager.chatDelta(CHAT, " task results and one is a budget alert.");
  call.manager.chatMessage(
    CHAT,
    call.message(
      "assistant",
      "You have three new items in the inbox. Two are task results and one is a budget alert.",
    ),
  );
  call.status("idle");
  await call.next((e) => e.kind === "audio" && e.seq === 2);
  expect(call.spoken()).toEqual([
    "You have three new items in the inbox.",
    "Two are task results and one is a budget alert.",
  ]);
  await call.next((e) => e.kind === "state" && e.state === "listening", 3);

  // An answer that arrives whole (no streaming) is spoken too.
  call.manager.chatMessage(CHAT, call.message("assistant", "Done. Anything else I can do for you?"));
  await call.next((e) => e.kind === "audio" && e.seq === 3);
  expect(call.spoken().at(-1)).toBe("Done. Anything else I can do for you?");
});

test("barge-in drops the rest of the answer; the next utterance is answered aloud again", async () => {
  const call = harness();
  call.control.holdSpeech = true;
  call.status("working");
  call.manager.chatDelta(
    CHAT,
    "This is the first long sentence of the answer. This is the second long sentence.",
  );
  // Speech of the first sentence is being made when the user starts talking over it.
  await call.until(() => call.held[0]);
  call.manager.barge(call.callId, call.owner);
  for (const release of call.held.splice(0)) release();
  call.manager.chatDelta(CHAT, " And a third sentence nobody will hear.");
  call.manager.chatMessage(CHAT, call.message("assistant", "ignored"));
  call.status("idle");
  await call.next((e) => e.kind === "state" && e.state === "listening");
  expect(call.spoken()).toEqual([]);

  call.control.holdSpeech = false;
  call.manager.audio(call.callId, call.owner, pcm("And now?"), true);
  await call.next((e) => e.kind === "heard" && e.final);
  await call.next((e) => e.kind === "state" && e.state === "thinking");
  call.manager.chatMessage(CHAT, call.message("assistant", "Now you hear me again, loud and clear."));
  await call.next((e) => e.kind === "audio");
  expect(call.spoken()).toEqual(["Now you hear me again, loud and clear."]);
});

test("approvals and questions are read out and answered by voice; talking over work stops the turn", async () => {
  const call = harness();
  call.chats.approvals = [{ approvalId: "a1", tool: "shell", summary: "Run `rm -rf build`\nin ~/app" }];
  call.status("waiting");
  call.manager.chatMessage(
    CHAT,
    call.message("event", "", {
      event: {
        kind: "approval",
        approvalId: "a1",
        tool: "shell",
        summary: "Run `rm -rf build`\nin ~/app",
        input: { command: "rm -rf build" },
      },
    }),
  );
  await call.next((e) => e.kind === "audio");
  expect(call.spoken()).toEqual([
    "The agent asks: Run rm -rf build. There is more on the card. Say allow or deny.",
  ]);

  call.manager.audio(call.callId, call.owner, pcm("banana"), true);
  await call.next((e) => e.kind === "audio" && e.seq === 2);
  expect(call.spoken().at(-1)).toBe("Say allow or deny.");
  expect(call.chats.answers).toEqual([]);

  call.manager.audio(call.callId, call.owner, pcm("Allow."), true);
  await call.next((e) => e.kind === "heard" && e.text === "Allow.");
  await call.next((e) => e.kind === "state" && e.state === "thinking");
  expect(call.chats.answers).toEqual([{ approvalId: "a1", allow: true }]);

  call.chats.approvals = [];
  call.chats.questions = [
    { questionId: "q1", question: "Which branch?", options: ["main", "dev"], allowText: false },
  ];
  call.manager.audio(call.callId, call.owner, pcm("the dev one please"), true);
  await call.next((e) => e.kind === "heard" && e.text === "the dev one please");
  await call.until(() => call.chats.replies[0]);
  expect(call.chats.replies).toEqual(["dev"]);

  // The agent is working: what the user says stops the turn and goes in once the agent is idle.
  call.chats.questions = [];
  call.status("working");
  call.manager.audio(call.callId, call.owner, pcm("Stop, do it differently"), true);
  await call.next((e) => e.kind === "heard" && e.text === "Stop, do it differently");
  await call.until(() => call.chats.stops || undefined);
  expect(call.chats.sent).toEqual([]);
  call.status("idle");
  await call.until(() => call.chats.sent[0]);
  expect(call.chats.sent).toEqual(["Stop, do it differently"]);

  call.manager.end(call.callId, call.owner);
  expect(call.events.at(-1)).toEqual({ kind: "ended", reason: "Call ended." });
  expect(() => call.manager.barge(call.callId, call.owner)).toThrow("This call has ended.");
});

test("another connection cannot drive a call, and a call ends with its connection", () => {
  const call = harness();
  expect(() => call.manager.audio(call.callId, {}, pcm("hi"), true)).toThrow("This call has ended.");
  expect(() => call.manager.audio(call.callId, call.owner, new Uint8Array(3), false)).toThrow("16-bit");
  call.manager.closed(call.owner);
  expect(call.events.at(-1)).toEqual({ kind: "ended", reason: "Disconnected." });
});

describe("through the service", () => {
  let dir: string;
  let db: ServiceDatabase;
  let service: RunningService;
  const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cockpit-calls-"));
    db = openDatabase(":memory:");
    service = startTestService(db, dir, model, { voice: voiceStubs(dir) }).service;
  });

  afterEach(async () => {
    await service.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("a call carries microphone audio to whisper, the text to the chat, and the answer back as speech", async () => {
    const client = await connect(service.port);
    client.send(hello);
    await client.next("state");
    const created = await client.request({ type: "chat_create", model: "fake/echo-1", text: "Hello" });
    await client.next("chat_message", (m) => m.message.role === "assistant");

    const started = await client.request({ type: "call_start", chatId: created.createdId });
    expect(started).toMatchObject({ ok: true });
    const callId = started.createdId as string;
    await client.next("call_event", (m) => m.event.kind === "state" && m.event.state === "listening");

    // The stub whisper hears whatever follows SPOKEN: in the audio it is given (16-bit: an even length).
    const audio = Buffer.from("SPOKEN:open the board ").toString("base64");
    expect(await client.request({ type: "call_audio", callId, audio, final: true })).toMatchObject({
      ok: true,
    });
    expect((await client.next("call_event", (m) => m.event.kind === "heard")).event).toEqual({
      kind: "heard",
      text: "open the board",
      final: true,
    });
    await client.next(
      "chat_message",
      (m) => m.message.role === "user" && m.message.text === "open the board",
    );
    const spoken = await client.next("call_event", (m) => m.event.kind === "audio");
    expect(spoken.event).toMatchObject({ kind: "audio", seq: 1, mime: "audio/wav" });
    const wav = spoken.event.kind === "audio" ? Buffer.from(spoken.event.data, "base64").toString() : "";
    // The stub voice writes SPOKEN:<text>; the fake model echoes the user's words.
    expect(wav).toStartWith("SPOKEN:echo: open the board");

    expect(await client.request({ type: "call_end", callId })).toMatchObject({ ok: true });
    expect((await client.next("call_event", (m) => m.event.kind === "ended")).event).toEqual({
      kind: "ended",
      reason: "Call ended.",
    });
    expect(await client.request({ type: "call_barge", callId })).toMatchObject({
      ok: false,
      error: "This call has ended.",
    });
    client.close();
  });

  test("a call needs speech to text on this machine and an existing chat", async () => {
    const client = await connect(service.port);
    client.send(hello);
    await client.next("state");
    expect(await client.request({ type: "call_start", chatId: "nope" })).toMatchObject({
      ok: false,
      error: "This chat no longer exists.",
    });
    client.close();
  });
});
