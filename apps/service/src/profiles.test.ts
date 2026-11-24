import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest } from "@cockpit/llm";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";

let dir: string;
let folder: string;
let db: ServiceDatabase;
let service: RunningService;
let calls: CallRequest[];
let script: AssistantMessage[];

function profile(root: string, file: string, text: string): void {
  mkdirSync(join(root, ".cockpit", "agents"), { recursive: true });
  writeFileSync(join(root, ".cockpit", "agents", file), text);
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cockpit-profiles-")));
  folder = join(dir, "work");
  mkdirSync(folder);
  db = openDatabase(":memory:");
  calls = [];
  script = [];
  service = startTestService(db, dir, { calls, script }, { cockpitEngine: true }).service;
});

afterEach(async () => {
  await service.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function client() {
  const c = await connect(service.port);
  c.send(hello);
  await c.next("state");
  return c;
}

test("agent_profiles_list answers the asking client with the folder's and the user's profiles and the broken files", async () => {
  profile(folder, "reviewer.md", "---\ndescription: Reviews\napprovals: write\n---\nSecret instructions.");
  profile(dir, "mine.md", "Mine.");
  profile(dir, "broken.md", "---\napprovals: sometimes\n---\n");
  const c = await client();

  expect(await c.request({ type: "agent_profiles_list", cwd: folder })).toMatchObject({ ok: true });
  const answer = await c.next("agent_profiles");
  expect(answer.cwd).toBe(folder);
  expect(answer.profiles).toEqual([
    { name: "mine", source: "user", path: join(dir, ".cockpit", "agents", "mine.md") },
    {
      name: "reviewer",
      description: "Reviews",
      approvals: "write",
      source: "project",
      path: join(folder, ".cockpit", "agents", "reviewer.md"),
    },
  ]);
  // Only the settings travel; the instructions stay on the service.
  expect(JSON.stringify(answer)).not.toContain("Secret instructions");
  expect(answer.problems).toEqual([
    { path: join(dir, ".cockpit", "agents", "broken.md"), error: expect.stringContaining("approvals") },
  ]);

  // Without a folder: home, where only the user's profiles are.
  await c.request({ type: "agent_profiles_list" });
  expect((await c.next("agent_profiles")).profiles.map((p) => p.name)).toEqual(["mine"]);
  c.close();
});

test("a chat refuses an unknown profile and runs a known one with its instructions", async () => {
  profile(folder, "reviewer.md", "---\ndescription: Reviews\n---\nAlways answer like a pirate.");
  const c = await client();

  const refused = await c.request({
    type: "chat_create",
    model: "fake/echo-1",
    cwd: folder,
    text: "hi",
    controls: { approvals: "always-ask", profile: "nobody" },
  });
  expect(refused).toMatchObject({ ok: false, error: "No agent profile named nobody in this folder." });
  expect(db.listChats(10)).toEqual([]);

  const chatId = (await c.request({ type: "chat_create", model: "fake/echo-1", cwd: folder, text: "hi" }))
    .createdId;
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.role === "assistant");
  await c.next("state", (s) => s.state.chats[0]?.status === "idle");
  expect(calls[0]?.context.systemPrompt).not.toContain("pirate");

  expect(
    await c.request({
      type: "chat_send",
      chatId,
      text: "again",
      controls: { approvals: "always-ask", profile: "nobody" },
    }),
  ).toMatchObject({ ok: false, error: "No agent profile named nobody in this folder." });

  expect(
    await c.request({
      type: "chat_send",
      chatId,
      text: "again",
      controls: { approvals: "always-ask", profile: "reviewer" },
    }),
  ).toMatchObject({ ok: true });
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.text.startsWith("echo: again"));
  expect(calls).toHaveLength(2);
  expect(calls[1]?.context.systemPrompt).toContain("Always answer like a pirate.");
  c.close();
});

test("a chat whose folder was deleted still takes messages without a profile", async () => {
  const gone = join(dir, "gone");
  mkdirSync(gone);
  const c = await client();
  const chatId = (await c.request({ type: "chat_create", model: "fake/echo-1", cwd: gone, text: "hi" }))
    .createdId;
  await c.next("state", (s) => s.state.chats[0]?.status === "idle");
  rmSync(gone, { recursive: true });

  // As a gateway sends it: no folder, no controls.
  expect(await c.request({ type: "chat_send", chatId, text: "still there?" })).toMatchObject({ ok: true });
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.text.startsWith("echo: still there?"));
  c.close();
});

test("a cockpit run starts on a profile from its folder; other engines and unknown names are refused", async () => {
  profile(folder, "reviewer.md", "---\napprovals: write\n---\nReview, do not edit.");
  const c = await client();

  expect(
    await c.request({ type: "run_start", engine: "claude", cwd: folder, prompt: "go", profile: "reviewer" }),
  ).toMatchObject({ ok: false, error: "Agent profiles work only with cockpit's engine." });
  expect(
    await c.request({
      type: "run_start",
      engine: "cockpit",
      model: "fake/echo-1",
      cwd: folder,
      prompt: "go",
      profile: "nobody",
    }),
  ).toMatchObject({ ok: false, error: "No agent profile named nobody in this folder." });
  expect(db.listRuns(10)).toEqual([]);

  const runId = (
    await c.request({
      type: "run_start",
      engine: "cockpit",
      model: "fake/echo-1",
      cwd: folder,
      prompt: "go",
      profile: "reviewer",
    })
  ).createdId;
  await c.next("state", (s) => s.state.runs.find((r) => r.id === runId)?.status === "idle");
  expect(calls[0]?.context.systemPrompt).toContain("Review, do not edit.");
  c.close();
});
