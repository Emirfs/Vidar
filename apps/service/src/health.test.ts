import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Account, AssistantMessage } from "@vidar/llm";
import type { ScheduleFire } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { Health } from "./health.ts";
import { TURNED_OFF } from "./scheduler.ts";

let db: ServiceDatabase;
let accounts: Account[];
let now: number;
let health: Health;

beforeEach(() => {
  db = openDatabase(":memory:");
  accounts = [];
  now = Date.parse("2026-12-17T09:00:00.000Z");
  health = new Health({ db, accounts: () => accounts, changed: () => {}, now: () => now });
});

afterEach(() => db.close());

const account = (extra: Partial<Account> = {}): Account => ({
  id: "max",
  provider: "anthropic",
  label: "Personal Max",
  kind: "oauth",
  order: 0,
  createdAt: "2026-12-01T00:00:00.000Z",
  ...extra,
});

const reply = (errorMessage?: string): AssistantMessage => ({
  role: "assistant",
  content: [],
  api: "anthropic-messages",
  provider: "anthropic",
  model: "claude-x",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: errorMessage === undefined ? "stop" : "error",
  ...(errorMessage === undefined ? {} : { errorMessage }),
  timestamp: now,
});

const fire = (id: string, status: ScheduleFire["status"], detail?: string): ScheduleFire => ({
  id,
  at: new Date(now).toISOString(),
  trigger: "timer",
  status,
  ...(detail === undefined ? {} : { detail }),
});

test("a schedule shows while its last fire failed, as turned off once it was, and after held fires", () => {
  const schedule = {
    id: "s1",
    name: "Follow the PR",
    spec: "every 15 minutes",
    target: { kind: "run", engine: "claude", prompt: "Check" },
    enabled: true,
  } as const;
  db.saveSchedule({ schedule, createdAt: "2026-12-01T00:00:00.000Z" });
  db.saveScheduleFire("s1", fire("f1", "failed", "The engine would not start."));
  expect(health.items()).toMatchObject([
    { id: "schedule:s1:failed", severity: "error", detail: "The engine would not start." },
  ]);

  db.saveSchedule({ schedule: { ...schedule, enabled: false }, createdAt: "2026-12-01T00:00:00.000Z" });
  db.saveScheduleFire("s1", fire("f1", "failed", `${TURNED_OFF} The engine would not start.`));
  expect(health.items()).toMatchObject([{ id: "schedule:s1:off", severity: "error" }]);

  // Back on, its next fire worked: nothing to show.
  now += 60_000;
  db.saveScheduleFire("s1", fire("f2", "ok", "Done."));
  expect(health.items()).toEqual([]);

  // Held three times in a row (a quota reserve, a turn still working): worth a look, not an alarm.
  for (const id of ["h1", "h2", "h3"]) {
    now += 60_000;
    db.saveScheduleFire("s1", fire(id, "held", "The previous turn is still working."));
  }
  expect(health.items()).toMatchObject([{ id: "schedule:s1:held", severity: "warning" }]);
});

test("an account shows while its login expired, a provider refuses its version, or its plan is spent; a call that goes through clears a refusal", () => {
  accounts = [account()];
  health.callEnded(accounts[0] as Account, reply("400 claude_code_version_too_old: please update"));
  expect(health.items()).toMatchObject([
    {
      id: "account:max:refused",
      kind: "account",
      severity: "error",
      title: "Personal Max",
      detail: "400 claude_code_version_too_old: please update",
      ref: { kind: "account", id: "max" },
    },
  ]);
  // A limit is the plan's, not a refusal of the account: it shows by how long it lasts.
  health.callEnded(accounts[0] as Account, reply("429 rate_limit_error"));
  health.callEnded(accounts[0] as Account, reply());
  expect(health.items()).toEqual([]);

  accounts = [account({ needsLogin: true, limitedUntil: new Date(now + 3 * 86_400_000).toISOString() })];
  expect(health.items()).toMatchObject([
    { id: "account:max:login", severity: "error", detail: "Its login no longer works; sign in again." },
    { id: "account:max:limit", severity: "warning" },
  ]);
  // A short burst limit clears by itself.
  accounts = [account({ limitedUntil: new Date(now + 5 * 60_000).toISOString() })];
  expect(health.items()).toEqual([]);
});

test("work an update set aside in the service's checkout shows until its stash is gone", () => {
  health.setAside([
    {
      stash: "stash@{0}",
      message: "Set aside by the Vidar update to v0.13.2",
      at: "2026-12-17T14:00:00.000Z",
    },
  ]);
  expect(health.items()).toEqual([
    expect.objectContaining({
      kind: "failure",
      severity: "warning",
      title: "Vidar's code",
      detail: expect.stringContaining("stash@{0}"),
    }),
  ]);
  health.setAside([]);
  expect(health.items()).toEqual([]);
});

test("failures the owner must fix are kept for a day, one per message, the newest few", () => {
  const run = (id: string, title: string) =>
    db.insertRun({
      id,
      cwd: "C:/w",
      engine: "vidar",
      ownerUserId: "owner",
      title,
      status: "failed",
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costIsEstimate: false,
      forward: false,
    });
  run("r1", "Release notes");
  // Retried and cleared by themselves: not the owner's.
  health.failed({ kind: "run", id: "r1", class: "timeout", message: "fetch failed" });
  health.failed({ kind: "run", id: "r1", class: "limit", message: "429" });
  expect(health.items()).toEqual([]);

  health.failed({
    kind: "run",
    id: "r1",
    class: "auth",
    message: "401 Unauthorized: sk-ant-api03-abcdefghijklmnop",
  });
  health.failed({
    kind: "model",
    id: "distill:run:r1",
    class: "auth",
    message: "401 Unauthorized: sk-ant-api03-abcdefghijklmnop",
  });
  const [item] = health.items();
  expect(health.items()).toHaveLength(1);
  expect(item).toMatchObject({
    kind: "failure",
    severity: "error",
    title: "Release notes",
    detail: "401 Unauthorized: *** (2 times)",
    ref: { kind: "run", id: "r1" },
  });

  for (let i = 0; i < 7; i++)
    health.failed({ kind: "chat", id: "gone", class: "other", message: `Odd ${i}` });
  const shown = health.items();
  expect(shown.filter((h) => h.kind === "failure")).toHaveLength(5);
  // Errors first.
  expect(shown[0]?.id).toBe(item?.id);
  expect(shown[1]).toMatchObject({ severity: "warning", title: "A model call", detail: "Odd 6" });

  // A dismissed one stays away; the next one takes its place.
  health.dismiss(item?.id ?? "");
  expect(health.items().map((h) => h.detail)).toEqual(["Odd 6", "Odd 5", "Odd 4", "Odd 3", "Odd 2"]);

  // A day later they are gone.
  now += 25 * 3_600_000;
  expect(health.items()).toEqual([]);
});
