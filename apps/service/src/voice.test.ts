import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeTelegram } from "@cockpit/gateways/testing";
import { type AssistantMessage, type CallRequest, memorySecretStore } from "@cockpit/llm";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService, voiceStubs } from "./testing.ts";
import { speakable, TEST_SENTENCE } from "./voice.ts";

const owner = { id: 7001, first_name: "Owner" };

let dir: string;
let db: ServiceDatabase;
let telegram: FakeTelegram;
let service: RunningService;
const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-voice-"));
  db = openDatabase(":memory:");
  telegram = new FakeTelegram();
  model.calls = [];
  model.script = [];
  service = startTestService(db, dir, model, {
    secrets: memorySecretStore(),
    telegram: { apiBase: telegram.url, pollSeconds: 1 },
    voice: voiceStubs(dir),
  }).service;
});

afterEach(async () => {
  await service.stop();
  await telegram.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const decode = (base64: string) => new TextDecoder().decode(Buffer.from(base64, "base64"));

test("the app's mic and read-aloud buttons go through local speech to text and Windows' voice", async () => {
  const client = await connect(service.port);
  client.send(hello);
  const state = await client.next("state", (s) => s.state.voice.textToSpeech.voices.length > 0);
  expect(state.state.voice).toEqual({
    model: "base",
    speechToText: { state: "ready" },
    textToSpeech: { available: true, voices: [{ name: "Microsoft Zira Desktop", culture: "en-US" }] },
  });

  const heard = await client.request({
    type: "voice_transcribe",
    audio: Buffer.from("SPOKEN:Open the board").toString("base64"),
    mime: "audio/webm;codecs=opus",
  });
  expect(heard).toMatchObject({ ok: true, text: "Open the board" });

  const spoken = await client.request({
    type: "voice_speak",
    text: "**Done.** See [the file](https://x.y/z).",
  });
  expect(spoken).toMatchObject({ ok: true, audio: { mime: "audio/ogg" } });
  expect(decode(spoken.audio?.data ?? "")).toBe("converted:SPOKEN:Done. See the file.");

  expect(await client.request({ type: "voice_test" })).toMatchObject({ ok: true, text: TEST_SENTENCE });

  expect(await client.request({ type: "voice_set", voice: "Nobody" })).toMatchObject({
    ok: false,
    error: 'Windows has no voice called "Nobody".',
  });
  await client.request({ type: "voice_set", model: "tiny", voice: "Microsoft Zira Desktop" });
  const changed = await client.next("state", (s) => s.state.voice.model === "tiny");
  // Only the base model is on disk: the tiny one would download on first use.
  expect(changed.state.voice).toMatchObject({
    speechToText: { state: "not_downloaded" },
    textToSpeech: { voice: "Microsoft Zira Desktop" },
  });
  client.close();
});

test("a Telegram voice note is transcribed, echoed, answered, and the answer comes back as a voice note", async () => {
  const client = await connect(service.port);
  client.send(hello);
  await client.next("state");
  await client.request({ type: "telegram_set_token", token: telegram.token });
  await client.next("state", (s) => s.state.telegram.state === "connected");
  await client.request({ type: "gateway_pair", gateway: "telegram" });
  const code = (await client.next("state", (s) => s.state.telegram.pairingCode !== undefined)).state.telegram
    .pairingCode;
  telegram.say(owner, `/start ${code}`);
  await client.next("state", (s) => s.state.telegram.owner !== undefined);
  await client.request({ type: "chat_create", model: "fake/echo-1", text: "first" });
  await telegram.waitFor(() =>
    telegram.sentTo(owner.id).find((m) => m.text.startsWith('Chat "first" answered')),
  );
  await client.request({ type: "gateway_voice_replies", gateway: "telegram", on: true });
  await client.next("state", (s) => s.state.telegram.voiceReplies);

  telegram.sayVoice(owner, new TextEncoder().encode("SPOKEN:What is new?"));
  await telegram.waitFor(() => telegram.sentTo(owner.id).find((m) => m.text === "Heard: What is new?"));
  await telegram.waitFor(() => telegram.sentTo(owner.id).find((m) => m.text === "echo: What is new? (1)"));
  const note = await telegram.waitFor(() => telegram.sentTo(owner.id).find((m) => m.voice !== undefined));
  expect(new TextDecoder().decode(note.voice)).toBe("converted:SPOKEN:echo: What is new? (1)");
  client.close();
});

test("markdown is read as words", () => {
  expect(
    speakable(
      "# Plan\n- **Fix** the `build`\n\n```ts\nconst x = 1;\n```\nSee https://example.com and [docs](./a.md).",
    ),
  ).toBe("Plan Fix the build (code) See a link and docs.");
});
