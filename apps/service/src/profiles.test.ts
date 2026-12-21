import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest } from "@vidar/llm";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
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
  mkdirSync(join(root, ".vidar", "agents"), { recursive: true });
  writeFileSync(join(root, ".vidar", "agents", file), text);
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "vidar-profiles-")));
  folder = join(dir, "work");
  mkdirSync(folder);
  db = openDatabase(":memory:");
  calls = [];
  script = [];
  service = startTestService(db, dir, { calls, script }, { vidarEngine: true }).service;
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
    { name: "mine", source: "user", path: join(dir, ".vidar", "agents", "mine.md"), instructions: "Mine." },
    {
      name: "reviewer",
      description: "Reviews",
      approvals: "write",
      source: "project",
      path: join(folder, ".vidar", "agents", "reviewer.md"),
      instructions: "Secret instructions.",
    },
  ]);
  expect(answer.tools).toContain("read");
  expect(answer.tools).toContain("memory");
  expect(answer.problems).toEqual([
    { path: join(dir, ".vidar", "agents", "broken.md"), error: expect.stringContaining("approvals") },
  ]);

  // Without a folder: home, where only the user's profiles are.
  await c.request({ type: "agent_profiles_list" });
  expect((await c.next("agent_profiles")).profiles.map((p) => p.name)).toEqual(["mine"]);
  c.close();
});

test("the owner saves, renames and deletes profiles from the app, and a saved one reaches the model", async () => {
  const c = await client();
  const agents = join(dir, ".vidar", "agents");

  expect(
    await c.request({
      type: "agent_profile_save",
      scope: "user",
      profile: {
        name: "Code Reviewer",
        approvals: "write",
        tools: ["read", "grep"],
        instructions: "Be a pirate.",
      },
    }),
  ).toMatchObject({ ok: true });
  const saved = await c.next("agent_profiles");
  expect(saved.cwd).toBe(dir);
  expect(saved.profiles).toEqual([
    {
      name: "Code Reviewer",
      approvals: "write",
      tools: ["read", "grep"],
      source: "user",
      path: join(agents, "code-reviewer.md"),
      instructions: "Be a pirate.",
    },
  ]);

  // A second profile of that name, or one the file format would refuse, is not written.
  expect(
    await c.request({
      type: "agent_profile_save",
      scope: "user",
      profile: { name: "Code Reviewer", instructions: "" },
    }),
  ).toMatchObject({ ok: false, error: "A profile named Code Reviewer already exists here." });
  expect(
    await c.request({
      type: "agent_profile_save",
      scope: "user",
      profile: { name: "x", tools: ["Read"], instructions: "" },
    }),
  ).toMatchObject({ ok: false, error: expect.stringContaining('no tool named "Read"') });

  // A chat in any folder can use it.
  const chatId = (
    await c.request({
      type: "chat_create",
      model: "fake/echo-1",
      cwd: folder,
      text: "hi",
      controls: { approvals: "write", profile: "Code Reviewer" },
    })
  ).createdId;
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.role === "assistant");
  expect(String(calls[0]?.context.messages.at(-1)?.content)).toContain("Be a pirate.");

  // A rename writes the new file and removes the old one.
  expect(
    await c.request({
      type: "agent_profile_save",
      scope: "user",
      originalName: "Code Reviewer",
      profile: { name: "reviewer", instructions: "Be brief." },
    }),
  ).toMatchObject({ ok: true });
  expect((await c.next("agent_profiles")).profiles.map((p) => [p.name, p.instructions])).toEqual([
    ["reviewer", "Be brief."],
  ]);
  expect(readdirSync(agents)).toEqual(["reviewer.md"]);

  // A name that looks like a path stays inside the agents folder.
  expect(
    await c.request({
      type: "agent_profile_save",
      scope: "user",
      profile: { name: "../x", instructions: "" },
    }),
  ).toMatchObject({ ok: true });
  expect((await c.next("agent_profiles")).profiles.map((p) => p.path)).toEqual([
    join(agents, "x.md"),
    join(agents, "reviewer.md"),
  ]);
  expect(existsSync(join(dir, ".vidar", "x.md"))).toBe(false);

  expect(await c.request({ type: "agent_profile_delete", scope: "user", name: "reviewer" })).toMatchObject({
    ok: true,
  });
  expect((await c.next("agent_profiles")).profiles.map((p) => p.name)).toEqual(["../x"]);
  expect(await c.request({ type: "agent_profile_delete", scope: "user", name: "reviewer" })).toMatchObject({
    ok: false,
    error: "No profile named reviewer here.",
  });
  c.close();
});

test("a folder's profile is saved in that folder and hides the user's of the same name", async () => {
  const c = await client();
  await c.request({
    type: "agent_profile_save",
    scope: "user",
    profile: { name: "helper", instructions: "Mine." },
  });
  await c.next("agent_profiles");

  expect(
    await c.request({
      type: "agent_profile_save",
      scope: "project",
      profile: { name: "helper", instructions: "" },
    }),
  ).toMatchObject({ ok: false, error: "Choose the folder the profile belongs to." });
  expect(
    await c.request({
      type: "agent_profile_save",
      scope: "project",
      cwd: dir,
      profile: { name: "helper", instructions: "" },
    }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("save it under Yours") });
  expect(
    await c.request({
      type: "agent_profile_save",
      scope: "project",
      cwd: folder,
      profile: { name: "helper", instructions: "The folder's." },
    }),
  ).toMatchObject({ ok: true });
  const listed = await c.next("agent_profiles");
  expect(listed.cwd).toBe(folder);
  expect(listed.profiles.map((p) => [p.name, p.source, p.instructions])).toEqual([
    ["helper", "project", "The folder's."],
  ]);
  expect(existsSync(join(folder, ".vidar", "agents", "helper.md"))).toBe(true);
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
  expect(String(calls[0]?.context.messages.at(-1)?.content)).not.toContain("pirate");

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
  expect(String(calls[1]?.context.messages.at(-1)?.content)).toContain("Always answer like a pirate.");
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

test("a Vidar run starts on a profile from its folder; other engines and unknown names are refused", async () => {
  profile(folder, "reviewer.md", "---\napprovals: write\n---\nReview, do not edit.");
  const c = await client();
  const controls = { approvals: "write", profile: "reviewer" } as const;

  expect(
    await c.request({ type: "run_start", engine: "claude", cwd: folder, prompt: "go", controls }),
  ).toMatchObject({
    ok: false,
    error: "Claude Code takes the approval mode; thinking and agent profiles work only with Vidar's engine.",
  });
  expect(
    await c.request({
      type: "run_start",
      engine: "vidar",
      model: "fake/echo-1",
      cwd: folder,
      prompt: "go",
      controls: { ...controls, profile: "nobody" },
    }),
  ).toMatchObject({ ok: false, error: "No agent profile named nobody in this folder." });
  expect(db.listRuns(10)).toEqual([]);
  // The approval mode alone is Claude Code's too.
  expect(
    await c.request({
      type: "run_start",
      engine: "claude",
      cwd: folder,
      prompt: "go",
      controls: { approvals: "yolo" },
    }),
  ).toMatchObject({ ok: true });

  const runId = (
    await c.request({
      type: "run_start",
      engine: "vidar",
      model: "fake/echo-1",
      cwd: folder,
      prompt: "go",
      controls,
    })
  ).createdId;
  await c.next("state", (s) => s.state.runs.find((r) => r.id === runId)?.status === "idle");
  expect(String(calls[0]?.context.messages.at(-1)?.content)).toContain("Review, do not edit.");
  c.close();
});

test("a Vidar run switches model mid-conversation and shows how full its context is", async () => {
  const c = await client();
  const runId =
    (
      await c.request({
        type: "run_start",
        engine: "vidar",
        model: "fake/echo-1",
        cwd: folder,
        prompt: "hi",
      })
    ).createdId ?? "";
  const first = await c.next("state", (s) => s.state.runs.find((r) => r.id === runId)?.status === "idle");
  // The fake model's call read 10 tokens; the run shows its model so the picker can start from it.
  expect(first.state.runs.find((r) => r.id === runId)).toMatchObject({
    modelRef: "fake/echo-1",
    contextTokens: 10,
  });

  expect(await c.request({ type: "run_send", runId, text: "Go on", model: "other/model-2" })).toMatchObject({
    ok: true,
  });
  const switched = await c.next(
    "state",
    (s) => s.state.runs.find((r) => r.id === runId)?.modelRef === "other/model-2",
  );
  expect(switched.state.runs.find((r) => r.id === runId)?.modelRef).toBe("other/model-2");
  await c.next("state", (s) => s.state.runs.find((r) => r.id === runId)?.status === "idle");
  expect(calls.at(-1)?.model).toBe("other/model-2");
  expect(db.getRun(runId)?.requestedModel).toBe("other/model-2");

  expect(await c.request({ type: "run_send", runId, text: "x", model: "not a ref" })).toMatchObject({
    ok: false,
  });
  c.close();
});

test("a run message's YOLO controls run a write unasked, and later messages without controls keep them", async () => {
  const c = await client();
  const runId = (
    await c.request({ type: "run_start", engine: "vidar", model: "fake/echo-1", cwd: folder, prompt: "hi" })
  ).createdId;
  await c.next("state", (s) => s.state.runs.find((r) => r.id === runId)?.status === "idle");

  script.push(
    scriptedAnswer(toolCallBlock("write", { path: "one.txt", content: "one\n" }, { id: "w1" })),
    scriptedAnswer("Wrote one."),
    scriptedAnswer(toolCallBlock("write", { path: "two.txt", content: "two\n" }, { id: "w2" })),
    scriptedAnswer("Wrote two."),
  );
  expect(
    await c.request({ type: "run_send", runId, text: "Write one", controls: { approvals: "yolo" } }),
  ).toMatchObject({ ok: true });
  await c.next(
    "run_event",
    (e) => e.runId === runId && e.event.kind === "message" && e.event.text === "Wrote one.",
  );
  await c.next("state", (s) => s.state.runs.find((r) => r.id === runId)?.status === "idle");
  // Like a gateway's or a schedule's message: no controls, so the run's last ones apply.
  expect(await c.request({ type: "run_send", runId, text: "Write two" })).toMatchObject({ ok: true });
  await c.next(
    "run_event",
    (e) => e.runId === runId && e.event.kind === "message" && e.event.text === "Wrote two.",
  );

  expect(existsSync(join(folder, "one.txt"))).toBe(true);
  expect(existsSync(join(folder, "two.txt"))).toBe(true);
  expect(db.listEvents(runId ?? "").some(({ event }) => event.kind === "approval")).toBe(false);
  c.close();
});
