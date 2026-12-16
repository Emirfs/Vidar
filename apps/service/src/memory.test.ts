import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import { type Bot, OWNER_USER_ID } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { Memories } from "./memory.ts";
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
  const first = memories.retain(OWNER_USER_ID, "The user's projects use Bun, not Node.", ["Tooling"]);
  const again = memories.retain(OWNER_USER_ID, "  the user's project uses bun, not node ", [
    "bun",
    "tooling",
  ]);
  memories.retain(OWNER_USER_ID, "The user writes commit messages in English.", []);
  expect(again.id).toBe(first.id);
  const views = memories.views(OWNER_USER_ID);
  expect(views.map((m) => m.text)).toEqual([
    "The user writes commit messages in English.",
    "the user's project uses bun, not node",
  ]);
  expect(views[1]?.tags).toEqual(["bun", "tooling"]);
  expect(views[1]?.createdAt).not.toBe(views[1]?.updatedAt);
  expect(changes).toEqual([OWNER_USER_ID, OWNER_USER_ID, OWNER_USER_ID]);
  // Saved: a fresh store on the same database reads it back.
  expect(new Memories(db, () => {}).views(OWNER_USER_ID)).toEqual(views);
});

test("recall puts the best match first, counts tags, and gives the newest for an empty query", () => {
  const { memories } = store();
  memories.retain(OWNER_USER_ID, "Deploys of Vidar go through the release workflow.", ["vidar"]);
  memories.retain(OWNER_USER_ID, "The user runs tests with bun test before every commit.", ["testing"]);
  memories.retain(OWNER_USER_ID, "The user likes short answers.", []);
  expect(memories.recall(OWNER_USER_ID, "how do I run the tests?", 5).map((m) => m.text)[0]).toBe(
    "The user runs tests with bun test before every commit.",
  );
  expect(memories.recall(OWNER_USER_ID, "vidar", 5).map((m) => m.text)).toEqual([
    "Deploys of Vidar go through the release workflow.",
  ]);
  expect(memories.recall(OWNER_USER_ID, "kubernetes", 5)).toEqual([]);
  expect(memories.recall(OWNER_USER_ID, "", 2).map((m) => m.text)).toEqual([
    "The user likes short answers.",
    "The user runs tests with bun test before every commit.",
  ]);
  expect(memories.recall("nobody", "", 5)).toEqual([]);
});

test("forget removes one memory; deleting an unknown one is refused", async () => {
  const { memories } = store();
  const kept = memories.retain(OWNER_USER_ID, "Keep this fact.", []);
  const gone = memories.retain(OWNER_USER_ID, "Drop that other one.", []);
  const access = memories.accessFor(() => OWNER_USER_ID);
  await access.forget(gone.id);
  await access.forget("m-unknown");
  expect((await access.all()).map((m) => m.id)).toEqual([kept.id]);
  expect(() => memories.delete(OWNER_USER_ID, gone.id)).toThrow("This memory no longer exists.");
});

test("cards: kinds filter recall, get reads them whole and counts a use, replaces hides the old one", async () => {
  const { memories } = store();
  const access = memories.accessFor(() => OWNER_USER_ID, "chat:c1");
  const old = await access.retain("Releases go out on Fridays.", ["release"], { kind: "decision" });
  const pref = await access.retain("The user wants answers in Turkish.", [], { kind: "preference" });
  const pinned = await access.retain("Big features live in a separate worktree.", ["git"], { pinned: true });
  const fixed = await access.retain("Releases go out on Mondays after the canary.", ["release"], {
    kind: "decision",
    replaces: old.id,
  });
  expect((await access.recall("release", 5)).map((m) => m.id)).toEqual([fixed.id]);
  expect((await access.recall("", 5, { kind: "preference" })).map((m) => m.id)).toEqual([pref.id]);
  const [card] = (await access.get?.([fixed.id])) ?? [];
  expect(card).toMatchObject({ source: "chat:c1", kind: "decision", uses: 1 });
  expect((await access.pinned?.())?.map((m) => m.id)).toEqual([pinned.id, pref.id]);
  // The replaced card stays for the timeline.
  expect(memories.views(OWNER_USER_ID).find((m) => m.id === old.id)?.supersededBy).toBe(fixed.id);
});

test("recall and get count per card and recaller; forgetting the card or removing the bot drops its rows", async () => {
  const { memories, db } = store();
  db.addUser({ id: "peer", name: "Peer", role: "member", createdAt: new Date().toISOString() });
  const release = memories.retain(OWNER_USER_ID, "Releases go out on Fridays.", ["release"]);
  const bun = memories.retain(OWNER_USER_ID, "The user's projects use Bun.", ["tooling"]);
  const other = memories.retain("peer", "The peer's releases go out on Mondays.", ["release"]);
  let botId = "b-fan";
  const fan = memories.accessFor(
    () => OWNER_USER_ID,
    "chat:c1",
    undefined,
    () => botId,
  );
  const direct = memories.accessFor(() => OWNER_USER_ID, "chat:c2");
  await fan.recall("release", 5);
  await fan.get?.([release.id, bun.id]);
  await direct.recall("release", 5);
  botId = "b-lead";
  await fan.recall("release", 5);
  // Another user's card id counts nothing for this user.
  memories.recalled(OWNER_USER_ID, [other.id], "b-fan");
  const recalls = memories.recalls(OWNER_USER_ID, [release.id, bun.id, other.id]);
  const of = (id: string) =>
    recalls.filter((r) => r.memoryId === id).map(({ by, count, lastAt }) => [by, count, lastAt]);
  // Latest first: the fan bot's second recall (its `get`) came before the direct chat's and the lead's.
  expect(of(release.id)).toEqual([
    ["b-lead", 1, "2026-11-24T10:00:10.000Z"],
    ["direct", 1, "2026-11-24T10:00:09.000Z"],
    ["b-fan", 2, "2026-11-24T10:00:08.000Z"],
  ]);
  expect(of(bun.id)).toEqual([["b-fan", 1, "2026-11-24T10:00:08.000Z"]]);
  expect(of(other.id)).toEqual([]);
  expect(memories.recalls("peer", [other.id])).toEqual([]);
  // Forgetting the card takes its recalls along; a removed bot's recalls go with it.
  const revision = db.allMemory(OWNER_USER_ID).find((entry) => entry.id === release.id)?.revision ?? 0;
  memories.forget(OWNER_USER_ID, release.id, revision);
  expect(memories.recalls(OWNER_USER_ID, [release.id, bun.id]).map((r) => r.memoryId)).toEqual([bun.id]);
  db.saveBot({ bot: { id: "b-fan", updatedAt: new Date().toISOString() } as Bot });
  db.removeBot("b-fan");
  expect(memories.recalls(OWNER_USER_ID, [bun.id])).toEqual([]);
});

test("the timeline lists each change; undo puts a deleted card back and removes a created one", () => {
  const { memories } = store();
  const kept = memories.retain(OWNER_USER_ID, "The user deploys on Mondays.", [], { source: "chat:c1" });
  const wrong = memories.retain(OWNER_USER_ID, "The user hates tests.", [], {
    source: "chat:c2",
    distilled: true,
  });
  memories.delete(OWNER_USER_ID, kept.id);
  const changes = memories.changes(OWNER_USER_ID);
  expect(changes.map((c) => [c.action, c.memoryId])).toEqual([
    ["deleted", kept.id],
    ["created", wrong.id],
    ["created", kept.id],
  ]);
  expect(changes[1]).toMatchObject({ source: "chat:c2", distilled: true });
  memories.undo(OWNER_USER_ID, changes[0]?.id as string);
  memories.undo(OWNER_USER_ID, changes[1]?.id as string);
  expect(memories.views(OWNER_USER_ID).map((m) => m.text)).toEqual(["The user deploys on Mondays."]);
  expect(memories.changes(OWNER_USER_ID)[0]?.undone).toBe(true);
  expect(() => memories.undo(OWNER_USER_ID, changes[0]?.id as string)).toThrow("undone already");
});

test("facts kept in the old per-user list move into memory_items once", () => {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  const at = "2026-11-01T10:00:00.000Z";
  db.setUiValue(`memories:${OWNER_USER_ID}`, [
    { id: "m-00000001", text: "The user likes Bun.", tags: ["bun"], createdAt: at, updatedAt: at },
  ]);
  const memories = new Memories(db, () => {});
  expect(memories.views(OWNER_USER_ID)).toMatchObject([
    { id: "m-00000001", text: "The user likes Bun.", updatedAt: at },
  ]);
  expect(db.getUiValue(`memories:${OWNER_USER_ID}`)).toBeUndefined();
  expect(db.listMemory(OWNER_USER_ID, "Bun").map((m) => m.id)).toEqual(["m-00000001"]);
});

/** A service on a fresh database; `seed` writes memories before it starts. */
function service(seed: (memories: Memories) => void = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "vidar-memory-"));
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

test("a card stays within what a stored card may hold, so it is never lost on reading", () => {
  const { memories, db } = store();
  expect(() => memories.retain(OWNER_USER_ID, "x".repeat(4_001), [])).toThrow("at most 4000 characters");
  const tags = Array.from({ length: 15 }, (_, i) => `old-${i}`);
  const first = memories.retain(OWNER_USER_ID, "The user deploys from the release branch.", tags);
  // A near-duplicate merges its tags in: the card keeps the newest twenty.
  const again = memories.retain(
    OWNER_USER_ID,
    "The user deploys from the release branch!",
    Array.from({ length: 10 }, (_, i) => `new-${i}`),
  );
  expect(again.id).toBe(first.id);
  const [card] = memories.views(OWNER_USER_ID);
  expect(card?.tags).toHaveLength(20);
  expect(card?.tags?.[0]).toBe("new-0");
  expect(db.listMemory(OWNER_USER_ID, "")).toHaveLength(1);
});

test("recall matches Turkish spelling and suffixes: İstanbul, IŞIK/ışık, proje/projeyi", () => {
  const { memories } = store();
  memories.retain(OWNER_USER_ID, "Ofis İstanbul'da, Kadıköy'de.", ["ofis"]);
  memories.retain(OWNER_USER_ID, "Salondaki IŞIK sensörü 2. katta.", []);
  memories.retain(OWNER_USER_ID, "Projeyi her cuma yedekle.", []);
  const first = (query: string) => memories.recall(OWNER_USER_ID, query, 1)[0]?.text;
  expect(first("istanbul")).toBe("Ofis İstanbul'da, Kadıköy'de.");
  expect(first("ışık")).toBe("Salondaki IŞIK sensörü 2. katta.");
  expect(first("proje")).toBe("Projeyi her cuma yedekle.");
  // Three letters are too few to count as the start of a word.
  expect(memories.recall(OWNER_USER_ID, "pro", 5)).toEqual([]);
});

test("memory never keeps a password, token or key, whoever writes it", () => {
  const { memories } = store();
  expect(() => memories.retain(OWNER_USER_ID, "The deploy key is sk-abcdefghijklmnopqrstuvwx", [])).toThrow(
    "never keeps",
  );
  expect(() => memories.retain(OWNER_USER_ID, "Router şifre: hunter2", [])).toThrow("never keeps");
  expect(memories.views(OWNER_USER_ID)).toEqual([]);
});

test("deleting or undoing a card that replaced another brings the old one back to recall", () => {
  const { memories } = store();
  const old = memories.retain(OWNER_USER_ID, "Builds run on the old CI server.", ["ci"]);
  const fresh = memories.retain(OWNER_USER_ID, "Builds run on GitHub Actions now.", ["ci"], {
    replaces: old.id,
  });
  expect(memories.recall(OWNER_USER_ID, "builds", 5).map((item) => item.id)).toEqual([fresh.id]);
  memories.delete(OWNER_USER_ID, fresh.id);
  expect(memories.recall(OWNER_USER_ID, "builds", 5).map((item) => item.id)).toEqual([old.id]);
});

test("the fixed block names pinned cards past its budget instead of leaving them out", () => {
  const { memories } = store();
  memories.retain(OWNER_USER_ID, `Long rule. ${"Always do this. ".repeat(140)}`, [], {
    pinned: true,
    title: "Long rule",
  });
  memories.retain(OWNER_USER_ID, "Answer in Turkish.", [], { kind: "preference" });
  const pinned = memories.pinned(OWNER_USER_ID);
  expect(pinned.map((item) => item.text)).toEqual([
    "Long rule (longer card: read it with get)",
    "Answer in Turkish.",
  ]);
});

test("the memory page's edits are logged and searched like the agent's cards", () => {
  const { memories } = store();
  memories.save(OWNER_USER_ID, {
    id: crypto.randomUUID(),
    revision: 0,
    title: "Kahve",
    text: "Kahve şekersiz.",
    source: "you",
  });
  expect(memories.changes(OWNER_USER_ID).map((change) => change.action)).toEqual(["created"]);
  const [found] = memories.search(OWNER_USER_ID, "KAHVE");
  expect(found?.text).toBe("Kahve şekersiz.");
  memories.forget(OWNER_USER_ID, found?.id ?? "", found?.revision ?? 0);
  expect(memories.search(OWNER_USER_ID, "kahve")).toEqual([]);
  expect(memories.changes(OWNER_USER_ID).map((change) => change.action)).toEqual(["deleted", "created"]);
});
