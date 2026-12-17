import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LedgerSource, OWNER_USER_ID } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { PiSessionLog } from "./pi-sessions.ts";

let root: string;
let db: ServiceDatabase;
let folder: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vidar-pi-sessions-"));
  db = openDatabase(join(root, "vidar.db"));
  folder = join(root, "home", ".pi", "agent", "sessions", "vidar");
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function call(
  id: string,
  at: string,
  extra: { source?: LedgerSource; sessionId?: string; userId?: string; output?: number } = {},
) {
  db.recordUsage([
    {
      id,
      at,
      source: extra.source ?? "chat",
      provider: "anthropic",
      model: "claude-opus-5-5",
      cwd: "C:\\GitHub\\site",
      inputTokens: 3,
      outputTokens: extra.output ?? 100,
      cacheReadTokens: 50_000,
      cacheWriteTokens: 400,
      costUsd: 0.04,
      costIsEstimate: true,
      ...(extra.userId === undefined
        ? { userId: OWNER_USER_ID }
        : extra.userId
          ? { userId: extra.userId }
          : {}),
      ...(extra.sessionId === undefined
        ? { sessionId: "c-1" }
        : extra.sessionId
          ? { sessionId: extra.sessionId }
          : {}),
    },
  ]);
}

const lines = (session: string) =>
  readFileSync(join(folder, `${session}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

test("writes each conversation's own calls as a Pi session, leaving out calls other logs already count", async () => {
  db.insertChat({
    id: "c-1",
    title: "Site survey",
    ownerUserId: OWNER_USER_ID,
    model: "claude-opus-5-5",
    createdAt: "2026-12-16T08:00:00.000Z",
    updatedAt: "2026-12-16T08:00:00.000Z",
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costIsEstimate: false,
    forward: false,
  });
  call("chat:c-1:2", "2026-12-16T08:02:00.000Z", { output: 200 });
  call("chat:c-1:1", "2026-12-16T08:01:00.000Z");
  call("vidar:r-1:1", "2026-12-16T09:00:00.000Z", { source: "vidar", sessionId: "r-1" });
  // Read from Claude Code's and omp's own logs, which tokscale reads itself.
  call("cc-1", "2026-12-16T09:00:00.000Z", { source: "claude-code", sessionId: "", userId: "" });
  call("omp-1", "2026-12-16T09:00:00.000Z", { source: "omp", sessionId: "", userId: "" });
  // A member's call on the team is not the owner's.
  call("chat:c-9:1", "2026-12-16T09:00:00.000Z", { sessionId: "c-9", userId: "member-1" });

  const log = new PiSessionLog(db, folder);
  expect(await log.write()).toBe(2);
  expect(readdirSync(folder).sort()).toEqual(["c-1.jsonl", "r-1.jsonl"]);

  const [header, ...messages] = lines("c-1");
  expect(header).toEqual({
    type: "session",
    id: "vidar-c-1",
    timestamp: "2026-12-16T08:01:00.000Z",
    cwd: "C:\\GitHub\\site",
    title: "Vidar: Site survey",
  });
  // Oldest first, each with its own id and the tokens Pi's usage names.
  expect(messages.map((m) => [m.id, m.timestamp])).toEqual([
    ["chat:c-1:1", "2026-12-16T08:01:00.000Z"],
    ["chat:c-1:2", "2026-12-16T08:02:00.000Z"],
  ]);
  expect(messages[1]).toMatchObject({
    type: "message",
    message: {
      role: "assistant",
      provider: "anthropic",
      model: "claude-opus-5-5",
      usage: { input: 3, output: 200, cacheRead: 50_000, cacheWrite: 400, totalTokens: 50_603 },
    },
  });
  expect(lines("r-1")[0].title).toBe("Vidar");
});

test("later passes rewrite only conversations with new calls, whole and without repeats", async () => {
  // A call is recorded under the time it ended, so new ones are now.
  const now = Date.now();
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  call("chat:c-1:1", at(-90));
  call("chat:c-2:1", at(-90), { sessionId: "c-2" });
  const log = new PiSessionLog(db, folder);
  expect(await log.write()).toBe(2);
  expect(await log.write()).toBe(0);

  call("chat:c-1:2", at(0));
  expect(await log.write()).toBe(1);
  expect(
    lines("c-1")
      .slice(1)
      .map((m) => m.id),
  ).toEqual(["chat:c-1:1", "chat:c-1:2"]);

  // The ledger replaces a record it gets again; the file keeps one line for it.
  call("chat:c-1:2", at(0), { output: 300 });
  expect(await log.write()).toBe(1);
  const messages = lines("c-1").slice(1);
  expect(messages).toHaveLength(2);
  expect(messages[1].message.usage.output).toBe(300);
  expect(existsSync(join(folder, "c-1.jsonl.tmp"))).toBe(false);
});

test("a service started again writes every conversation again", async () => {
  call("chat:c-1:1", "2026-12-16T08:01:00.000Z");
  await new PiSessionLog(db, folder).write();
  rmSync(folder, { recursive: true, force: true });
  expect(await new PiSessionLog(db, folder).write()).toBe(1);
  expect(lines("c-1")).toHaveLength(2);
});
