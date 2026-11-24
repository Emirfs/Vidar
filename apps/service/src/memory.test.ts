import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedAnswer, toolCallBlock } from "@cockpit/llm/testing";
import { OWNER_USER_ID } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { MAX_MEMORIES, MEMORIES_IN_STATE, Memories } from "./memory.ts";
import type { RunningService } from "./server.ts";
import { connect, type FakeModel, hello, startTestService } from "./testing.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function store(): { memories: Memories; db: ServiceDatabase; changes: string[] } {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  let clock = Date.parse("2026-11-24T10:00:00Z");
  const changes: string[] = [];
  return {
    memories: new Memories(
      db,
      (userId) => changes.push(userId),
      () => (clock += 1000),
    ),
    db,
    changes,
  };
}

test("a nearly identical fact updates the one kept instead of adding a second", () => {
  const { memories, db, changes } = store();
  const first = memories.retain("u1", "The user's projects use Bun, not Node.", ["Tooling"]);
  const again = memories.retain("u1", "  the user's project uses bun, not node ", ["bun", "tooling"]);
  memories.retain("u1", "The user writes commit messages in English.", []);
  expect(again.id).toBe(first.id);
  const views = memories.views("u1");
  expect(views.map((m) => m.text)).toEqual([
    "The user writes commit messages in English.",
    "the user's project uses bun, not node",
  ]);
  expect(views[1]?.tags).toEqual(["bun", "tooling"]);
  expect(views[1]?.createdAt).not.toBe(views[1]?.updatedAt);
  expect(changes).toEqual(["u1", "u1", "u1"]);
  // Saved: a fresh store on the same database reads it back.
  expect(new Memories(db, () => {}).views("u1")).toEqual(views);
});

test("recall puts the best match first, counts tags, and gives the newest for an empty query", () => {
  const { memories } = store();
  memories.retain("u1", "Deploys of cockpit go through the release workflow.", ["cockpit"]);
  memories.retain("u1", "The user runs tests with bun test before every commit.", ["testing"]);
  memories.retain("u1", "The user likes short answers.", []);
  expect(memories.recall("u1", "how do I run the tests?", 5).map((m) => m.text)[0]).toBe(
    "The user runs tests with bun test before every commit.",
  );
  expect(memories.recall("u1", "cockpit", 5).map((m) => m.text)).toEqual([
    "Deploys of cockpit go through the release workflow.",
  ]);
  expect(memories.recall("u1", "kubernetes", 5)).toEqual([]);
  expect(memories.recall("u1", "", 2).map((m) => m.text)).toEqual([
    "The user likes short answers.",
    "The user runs tests with bun test before every commit.",
  ]);
  expect(memories.recall("u2", "", 5)).toEqual([]);
});

test("forget removes one memory; deleting an unknown one is refused", async () => {
  const { memories } = store();
  const kept = memories.retain("u1", "Keep this fact.", []);
  const gone = memories.retain("u1", "Drop that other one.", []);
  const access = memories.accessFor(() => "u1");
  await access.forget(gone.id);
  await access.forget("m-unknown");
  expect((await access.all()).map((m) => m.id)).toEqual([kept.id]);
  expect(() => memories.delete("u1", gone.id)).toThrow("This memory no longer exists.");
});

test("past the cap the memory changed longest ago is dropped; state carries only the newest", () => {
  const { memories } = store();
  for (let i = 0; i < MAX_MEMORIES; i++) memories.retain("u1", `Fact about item${i}.`, []);
  // Touching the oldest makes it the newest, so the next one out is item1.
  memories.retain("u1", "Fact about item0.", []);
  memories.retain("u1", "One fact too many.", []);
  const texts = memories.recall("u1", "", MAX_MEMORIES).map((m) => m.text);
  expect(texts).toHaveLength(MAX_MEMORIES);
  expect(texts.slice(0, 2)).toEqual(["One fact too many.", "Fact about item0."]);
  expect(texts).not.toContain("Fact about item1.");
  expect(texts).toContain("Fact about item2.");
  expect(memories.views("u1").map((m) => m.text)).toEqual(texts.slice(0, MEMORIES_IN_STATE));
});

/** A service on a fresh database; `seed` writes memories before it starts. */
function service(seed: (memories: Memories) => void = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-memory-"));
  const db = openDatabase(":memory:");
  seed(new Memories(db, () => {}));
  const model: FakeModel = { calls: [], script: [] };
  const started = startTestService(db, dir, model).service;
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  cleanups.push(() => db.close());
  cleanups.push(() => started.stop());
  return { service: started, db, model };
}

test("each user sees and changes only their own memories; viewers change none", async () => {
  let owners = "";
  const people = await team(
    service((memories) => {
      owners = memories.retain(OWNER_USER_ID, "The owner's fact.", ["owner"]).id;
    }).service,
  );
  const ana = await people.invite("Ana", "member");
  const vic = await people.invite("Vic", "viewer");
  expect(ana.state.memories).toEqual([]);
  expect(await ana.client.request({ type: "memory_delete", memoryId: owners })).toMatchObject({
    ok: false,
    error: "This memory no longer exists.",
  });
  expect(await ana.client.request({ type: "memory_clear" })).toMatchObject({ ok: true });
  expect(await vic.client.request({ type: "memory_clear" })).toMatchObject({
    ok: false,
    error: "Viewers can look at the workspace but not change it.",
  });
  // The owner's fact outlived both attempts, and only the owner removes it.
  const local = people.local;
  expect(await local.request({ type: "memory_delete", memoryId: owners })).toMatchObject({ ok: true });
  expect((await local.next("state", (s) => s.state.memories.length === 0)).state.memories).toEqual([]);
});

test("a chat handed over when its user leaves remembers into the new owner's list", async () => {
  const { service: started, db, model } = service();
  const people = await team(started);
  const ana = await people.invite("Ana", "member");
  const yolo = { approvals: "yolo" };
  model.script.push(
    scriptedAnswer(toolCallBlock("memory", { action: "retain", text: "Ana prefers tabs." }, { id: "r1" })),
    scriptedAnswer("Noted for Ana."),
  );
  const chatId = (
    await ana.client.request({ type: "chat_create", model: "fake/echo-1", controls: yolo, text: "Use tabs." })
  ).createdId as string;
  await ana.client.next("chat_message", (m) => m.message.text === "Noted for Ana.");
  expect((await ana.client.next("state", (s) => s.state.memories.length === 1)).state.memories[0]?.text).toBe(
    "Ana prefers tabs.",
  );

  expect(await people.local.request({ type: "team_remove", userId: ana.userId })).toMatchObject({ ok: true });
  expect(db.getUiValue(`memories:${ana.userId}`)).toBeUndefined();
  // The same live agent, now the owner's, stores into the owner's list and leaves Ana's deleted.
  model.script.push(
    scriptedAnswer(toolCallBlock("memory", { action: "retain", text: "The team uses tabs." }, { id: "r2" })),
    scriptedAnswer("Noted for the owner."),
  );
  await people.local.request({ type: "chat_send", chatId, controls: yolo, text: "Remember for the team." });
  await people.local.next("chat_message", (m) => m.message.text === "Noted for the owner.");
  const owners = (await people.local.next("state", (s) => s.state.memories.length === 1)).state.memories;
  expect(owners.map((m) => m.text)).toEqual(["The team uses tabs."]);
  expect(db.getUiValue(`memories:${ana.userId}`)).toBeUndefined();
});

/** The computer's own app with remote access on; `invite` adds a person and connects a device of theirs. */
async function team(started: RunningService) {
  const local = await connect(started.port);
  local.send(hello);
  await local.next("state");
  await local.request({ type: "remote_set", enabled: true, host: "127.0.0.1", port: 0 });
  const listening = (await local.next("state", (s) => s.state.remote.listening !== undefined)).state.remote
    .listening;
  const invite = async (name: string, role: "member" | "viewer") => {
    const userId = (await local.request({ type: "team_invite", name, role })).createdId as string;
    const { pairing } = (
      await local.next(
        "state",
        (s) => s.state.remote.pairing?.userId === userId && !!s.state.remote.pairing.qrSvg,
      )
    ).state.remote;
    const response = await fetch(`http://127.0.0.1:${listening}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: pairing?.code, name: `${name}'s phone` }),
    });
    const { token } = (await response.json()) as { token: string };
    const client = await connect(`ws://127.0.0.1:${listening}/ws`, { authorization: `Bearer ${token}` });
    client.send(hello);
    await client.next("welcome");
    return { client, userId, state: (await client.next("state")).state };
  };
  return { local, invite };
}
