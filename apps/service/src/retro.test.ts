import { afterEach, expect, test } from "bun:test";
import type { CallRequest, Llm } from "@vidar/llm";
import { scriptedAnswer } from "@vidar/llm/testing";
import { OWNER_USER_ID, type Task, type TaskStatus } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { Distiller, type DistillSource, type Friction, parseCards, parseFriction } from "./distill.ts";
import { Memories } from "./memory.ts";
import { checksOf, type PullRequest, Retro, type RetroFinding } from "./retro.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const friction = (what: string, layer: "memory" | "code" = "memory"): Friction => ({
  area: "behavior",
  layer,
  what,
  expected: "Ask first.",
  quote: `"${what}" dedim`,
  suggestion: "Ask before deleting files.",
});

function setup(options: { answer?: string; prs?: PullRequest[][]; ancestor?: boolean } = {}) {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  let now = new Date("2026-12-01T10:00:00Z");
  let answer = options.answer ?? "[]";
  const calls: CallRequest[] = [];
  const llm = {
    call: (request: CallRequest) => {
      calls.push(request);
      return { result: async () => scriptedAnswer(answer) };
    },
  } as unknown as Llm;
  const tasks = new Map<string, Task>();
  const moves: [string, TaskStatus][] = [];
  const inbox: string[] = [];
  const remembered: string[] = [];
  const fixes: string[] = [];
  const merges: { number: number; sha: string; title: string }[] = [];
  let merge: (() => void) | undefined;
  const prs = options.prs ?? [];
  const retro = new Retro({
    store: db.retro,
    llm,
    route: () => null,
    ui: {
      get: (key) => db.getUiValue(key),
      set: (key, value) => db.setUiValue(key, value),
      remove: (key) => db.deleteUiValue(key),
    },
    tasks: {
      set: (task) => void tasks.set(task.id, task),
      move: (taskId, status) => void moves.push([taskId, status]),
    },
    inbox: ({ title }) => void inbox.push(title),
    remember: (finding) => {
      remembered.push(finding.suggestion);
      return "m-1";
    },
    startFix: async (finding, branch) => {
      fixes.push(`${finding.id} ${branch}`);
      return "run-fix";
    },
    repo: "/vidar",
    exec: async (args) => {
      if (args[1] === "repo") return { code: 0, stdout: "Emirfs/Vidar\n", stderr: "" };
      if (args[1] === "pr") return { code: 0, stdout: JSON.stringify(prs.shift() ?? []), stderr: "" };
      if (args[1] === "merge-base") return { code: options.ancestor ? 0 : 1, stdout: "", stderr: "" };
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
    merge: async (_repo, number, { sha, title }) => {
      merges.push({ number, sha, title });
      merge?.();
    },
    changed: () => {},
    ownerUserId: OWNER_USER_ID,
    now: () => now,
  });
  const source = (ref: string) => ({ ref, ownerUserId: OWNER_USER_ID, model: "fake/echo-1" });
  return {
    db,
    retro,
    calls,
    tasks,
    moves,
    inbox,
    remembered,
    fixes,
    merges,
    source,
    runRetro: () => retro.run(),
    setAnswer: (next: string) => (answer = next),
    setNow: (next: string) => (now = new Date(next)),
    onMerge: (fn: () => void) => (merge = fn),
  };
}

const waitingIds = (db: ServiceDatabase) => db.retro.waiting(100).map((s) => s.id);

test("the distillation's friction items reach the retro; cards and malformed items stay apart", async () => {
  const answer = JSON.stringify([
    { kind: "preference", title: "Worktrees", text: "Big features are built in a separate worktree." },
    {
      kind: "friction",
      area: "tools",
      layer: "code",
      what: "The agent deleted a file without asking.",
      expected: "Ask before deleting.",
      quote: "neden sormadan sildin?",
      suggestion: "Make delete an approval.",
    },
    {
      kind: "friction",
      area: "nowhere",
      layer: "code",
      what: "x",
      expected: "y",
      quote: "z",
      suggestion: "s",
    },
    { kind: "friction", area: "tools", layer: "memory", what: "no quote", expected: "y", suggestion: "s" },
  ]);
  expect(parseCards(answer).map((card) => card.kind)).toEqual(["preference"]);
  expect(parseFriction(answer)).toEqual([
    {
      area: "tools",
      layer: "code",
      what: "The agent deleted a file without asking.",
      expected: "Ask before deleting.",
      quote: "neden sormadan sildin?",
      suggestion: "Make delete an approval.",
    },
  ]);

  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  const llm = { call: () => ({ result: async () => scriptedAnswer(answer) }) } as unknown as Llm;
  const source: DistillSource = {
    ref: "chat:c1",
    ownerUserId: OWNER_USER_ID,
    model: "fake/echo-1",
    read: (afterSeq) => (afterSeq < 1 ? [{ seq: 1, text: `### User\n${"Sil şunu. ".repeat(200)}` }] : []),
  };
  const distiller = new Distiller(db, llm, new Memories(db, () => {}), () => source, 5);
  const got: [string, Friction[]][] = [];
  distiller.onFriction = (from, items) => void got.push([from.ref, items]);
  await distiller.distill("chat:c1");
  expect(got.map(([ref, items]) => [ref, items.length])).toEqual([["chat:c1", 1]]);
});

test("only the owner's conversations give signals, and Claude Code's can only be taught", () => {
  const { retro, db } = setup();
  retro.signal({ ref: "chat:x", ownerUserId: "member-1", model: "fake/echo-1" }, [friction("Not mine")]);
  retro.signal({ ref: "claude-code:s1", ownerUserId: OWNER_USER_ID, model: "fake/echo-1" }, [
    friction("Claude Code ran tests twice", "code"),
  ]);
  expect(db.retro.waiting(10).map((s) => [s.ref, s.layer])).toEqual([["claude-code:s1", "memory"]]);
  expect(retro.view().pending).toBe(1);
});

test("a retro opens a finding for two signals, keeps a lone one waiting and drops what it left out", async () => {
  const t = setup();
  t.retro.signal(t.source("chat:a"), [
    friction("Deleted without asking"),
    friction("Removed a folder unasked"),
  ]);
  t.retro.signal(t.source("run:b"), [friction("Answered in English"), friction("Just a bad day")]);
  const [a1, a2, b1, b2] = waitingIds(t.db);
  t.setAnswer(
    JSON.stringify([
      {
        signals: [a1, a2],
        title: "Silmeden önce sor",
        what: "The agent deletes files without asking.",
        expected: "It asks first.",
        area: "behavior",
        layer: "memory",
        suggestion: "Always ask before deleting a file or folder.",
      },
      {
        signals: [b1],
        title: "Türkçe cevap",
        what: "Answers in English.",
        expected: "Turkish.",
        area: "behavior",
        layer: "memory",
        suggestion: "Answer in Turkish.",
      },
    ]),
  );
  await t.runRetro();
  const [finding] = t.retro.views();
  expect(finding).toMatchObject({ state: "open", count: 2, layer: "memory", title: "Silmeden önce sor" });
  expect(finding?.evidence.map((e) => e.ref)).toEqual(["chat:a", "chat:a"]);
  expect(t.tasks.get(finding?.taskId as string)).toMatchObject({
    retroFindingId: finding?.id,
    status: "backlog",
    labels: ["retro", "memory"],
  });
  expect(t.inbox).toEqual(["From your use: Silmeden önce sor"]);
  // The lone signal waits for a second one; the one left out is gone.
  expect(waitingIds(t.db)).toEqual([b1 as string]);
  expect(b2).toBeDefined();
  expect(t.retro.view()).toMatchObject({
    pending: 1,
    running: false,
    last: { signals: 4, opened: 1, again: 0 },
  });
  expect(t.calls[0]?.model).toBe("fake/echo-1");
});

test("a failed retro keeps its signals and says why", async () => {
  const t = setup({ answer: "I could not group these." });
  t.retro.signal(t.source("chat:a"), [friction("One"), friction("Two")]);
  await t.runRetro();
  expect(t.retro.view()).toMatchObject({
    pending: 2,
    error: "The retro's model answered without a list of groups.",
  });
  // The signals are still there to try again.
  await t.retro.run();
  expect(t.calls).toHaveLength(2);
});

test("a weekly retro waits for three signals and a week since the last one", async () => {
  const t = setup();
  t.retro.signal(t.source("chat:a"), [friction("One"), friction("Two")]);
  await t.retro.due();
  expect(t.calls).toHaveLength(0);
  t.retro.signal(t.source("chat:b"), [friction("Three")]);
  await t.retro.due();
  expect(t.calls).toHaveLength(1);
  t.retro.signal(t.source("chat:c"), [friction("Four"), friction("Five"), friction("Six")]);
  t.setNow("2026-12-05T10:00:00Z");
  await t.retro.due();
  expect(t.calls).toHaveLength(1);
  t.setNow("2026-12-08T11:00:00Z");
  await t.retro.due();
  expect(t.calls).toHaveLength(2);
});

test("a lone signal waits at most thirty days", async () => {
  const t = setup();
  t.retro.signal(t.source("chat:a"), [friction("Lonely")]);
  t.setNow("2026-12-30T10:00:00Z");
  await t.retro.due();
  expect(t.retro.view().pending).toBe(1);
  t.setNow("2027-01-01T10:00:01Z");
  await t.retro.due();
  expect(t.retro.view().pending).toBe(0);
});

/** A retro that opened one finding of `layer` from two signals. */
async function opened(layer: "memory" | "code", options: Parameters<typeof setup>[0] = {}) {
  const t = setup(options);
  t.retro.signal(t.source("chat:a"), [friction("One", layer), friction("Two", layer)]);
  const ids = waitingIds(t.db);
  t.setAnswer(
    JSON.stringify([
      {
        signals: ids,
        title: "Tool output is cut",
        what: "Long tool output is cut.",
        expected: "All of it.",
        area: "tools",
        layer,
        suggestion: "Raise the cap.",
      },
    ]),
  );
  await t.runRetro();
  const finding = t.retro.views()[0] as RetroFinding;
  return { ...t, finding };
}

test("approving a memory finding writes its card; a signal before it went live only counts, after it reopens", async () => {
  const t = await opened("memory");
  expect(await t.retro.decide(t.finding.id, "approve")).toBeUndefined();
  expect(t.remembered).toEqual(["Raise the cap."]);
  expect(t.retro.views()[0]).toMatchObject({
    state: "fixed",
    memoryId: "m-1",
    liveAt: "2026-12-01T10:00:00.000Z",
  });
  expect(t.moves).toContainEqual([t.finding.taskId as string, "review"]);

  t.setNow("2026-12-02T10:00:00Z");
  t.retro.signal(t.source("chat:c"), [friction("Cut again")]);
  t.setAnswer(JSON.stringify([{ signals: waitingIds(t.db), sameAs: t.finding.id }]));
  await t.runRetro();
  expect(t.retro.views()[0]).toMatchObject({
    state: "open",
    count: 3,
    note: "Seen again after its fix went live.",
  });
  expect(t.retro.views()[0]?.liveAt).toBeUndefined();
  expect(t.moves).toContainEqual([t.finding.taskId as string, "backlog"]);
});

test("a fixed finding with no signal for two weeks after it went live is verified", async () => {
  const t = await opened("memory");
  await t.retro.decide(t.finding.id, "approve");
  t.setNow("2026-12-14T10:00:00Z");
  await t.retro.watch();
  expect(t.retro.views()[0]?.state).toBe("fixed");
  t.setNow("2026-12-15T10:00:01Z");
  await t.retro.watch();
  expect(t.retro.views()[0]?.state).toBe("verified");
  expect(t.moves).toContainEqual([t.finding.taskId as string, "done"]);
});

test("a rejected finding only counts later signals; only an open finding can be approved", async () => {
  const t = await opened("memory");
  await t.retro.decide(t.finding.id, "reject", "Böyle istiyorum");
  expect(t.retro.views()[0]).toMatchObject({ state: "rejected", note: "Böyle istiyorum" });
  await expect(t.retro.decide(t.finding.id, "approve")).rejects.toThrow("only an open one");
  t.retro.signal(t.source("chat:c"), [friction("Again")]);
  t.setAnswer(JSON.stringify([{ signals: waitingIds(t.db), sameAs: t.finding.id }]));
  await t.runRetro();
  expect(t.retro.views()[0]).toMatchObject({ state: "rejected", count: 3 });
});

const pr = (state: PullRequest["state"], checks: PullRequest["statusCheckRollup"]): PullRequest => ({
  number: 7,
  state,
  title: "fix(harness): keep long tool output",
  headRefOid: "abc123",
  mergeCommit: state === "MERGED" ? { oid: "merged1" } : null,
  statusCheckRollup: checks,
});
const check = (conclusion: string | null, status = "COMPLETED") => ({
  __typename: "CheckRun",
  name: "check",
  status,
  conclusion,
});

test("a code fix is merged by Vidar once its checks pass, and goes live when the service holds it", async () => {
  const t = await opened("code", {
    prs: [
      [],
      [pr("OPEN", [check(null, "IN_PROGRESS")])],
      [pr("OPEN", [check("FAILURE")])],
      [pr("OPEN", [check("SUCCESS"), { __typename: "StatusContext", context: "title", state: "SUCCESS" }])],
      [pr("MERGED", [check("SUCCESS")])],
    ],
    ancestor: true,
  });
  expect(await t.retro.decide(t.finding.id, "approve")).toBe("run-fix");
  expect(t.fixes).toEqual([`${t.finding.id} fix/retro-${t.finding.id.slice(2)}`]);
  expect(t.retro.views()[0]).toMatchObject({ state: "fixing", runId: "run-fix" });
  expect(t.moves).toContainEqual([t.finding.taskId as string, "in_progress"]);

  // No pull request yet, then checks running: it waits.
  await t.retro.watch();
  await t.retro.watch();
  expect(t.retro.views()[0]).toMatchObject({ state: "fixing", pr: 7 });
  // A failed check: never merged.
  await t.retro.watch();
  expect(t.merges).toEqual([]);
  expect(t.retro.views()[0]?.note).toStartWith("CI failed: check.");
  // Green: merged as the app with the reviewed head, then fixed.
  await t.retro.watch();
  expect(t.merges).toEqual([{ number: 7, sha: "abc123", title: "fix(harness): keep long tool output (#7)" }]);
  expect(t.retro.views()[0]?.state).toBe("fixed");
  expect(t.retro.views()[0]?.liveAt).toBeUndefined();
  expect(t.moves).toContainEqual([t.finding.taskId as string, "review"]);
  // The running service holds the merge commit: live from now.
  await t.retro.watch();
  expect(t.retro.views()[0]?.liveAt).toBe("2026-12-01T10:00:00.000Z");
});

test("a pull request closed unmerged opens the finding again; a merge GitHub refuses waits for the owner", async () => {
  const closed = await opened("code", { prs: [[pr("CLOSED", [check("SUCCESS")])]] });
  await closed.retro.decide(closed.finding.id, "approve");
  await closed.retro.watch();
  expect(closed.retro.views()[0]).toMatchObject({
    state: "open",
    note: "Its pull request was closed without merging.",
  });
  // Approved again: a branch of its own.
  await closed.retro.decide(closed.finding.id, "approve");
  expect(closed.fixes[1]).toEndWith(`-2`);

  const refused = await opened("code", { prs: [[pr("OPEN", [check("SUCCESS")])]] });
  refused.onMerge(() => {
    throw new Error("Vidar's app is not installed on Emirfs/Vidar.");
  });
  await refused.retro.decide(refused.finding.id, "approve");
  await refused.retro.watch();
  expect(refused.retro.views()[0]).toMatchObject({
    state: "fixing",
    note: "Not merged: Vidar's app is not installed on Emirfs/Vidar. The pull request waits for you.",
  });
});

test("checks pass only when there is at least one and every one finished green", () => {
  expect(checksOf(pr("OPEN", []))).toEqual({ state: "pending", failed: [] });
  expect(checksOf(pr("OPEN", [check("SKIPPED"), check("NEUTRAL")])).state).toBe("passed");
  expect(
    checksOf(pr("OPEN", [check("SUCCESS"), { __typename: "StatusContext", context: "ci", state: "PENDING" }]))
      .state,
  ).toBe("pending");
  expect(
    checksOf(
      pr("OPEN", [check("CANCELLED"), { __typename: "StatusContext", context: "ci", state: "ERROR" }]),
    ),
  ).toEqual({
    state: "failed",
    failed: ["check", "ci"],
  });
});
