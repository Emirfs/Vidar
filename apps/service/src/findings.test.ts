import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FindingInput } from "@vidar/harness";
import { scriptedAnswer } from "@vidar/llm/testing";
import type { Task, TaskStatus } from "@vidar/protocol";
import { openDatabase } from "./db.ts";
import { type Finding, Findings, fingerprintOf } from "./findings.ts";
import { fixPrompt, mergeText, watchMain } from "./tester-watch.ts";
import { connect, type FakeModel, hello, startTestService } from "./testing.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PNG = Buffer.from("fake-png").toString("base64");
const pictures = (...widths: number[]) =>
  widths.map((width) => ({ width, mimeType: "image/png", data: PNG }));

const input: FindingInput = {
  title: "Ayarlar diyaloğu telefonda taşıyor",
  what: "The dialog is 420 px wide at 375 px.",
  expected: "It fits the phone.",
  kind: "layout",
  place: "test",
  page: "http://localhost:41002/",
  widths: [375],
  journey: "journey: settings",
  selector: ".settings-dialog",
};

function setup() {
  const folder = mkdtempSync(join(tmpdir(), "vidar-findings-"));
  dirs.push(folder);
  const db = openDatabase(":memory:");
  const tasks = new Map<string, Task>();
  const moves: [string, TaskStatus][] = [];
  const inbox: string[] = [];
  const lessons: string[] = [];
  const fixes: string[] = [];
  const findings = new Findings({
    store: db.findings,
    folder,
    tasks: {
      set: (task) => void tasks.set(task.id, task),
      get: (taskId) => tasks.get(taskId),
      move: (taskId, status) => {
        moves.push([taskId, status]);
        const task = tasks.get(taskId);
        if (task) tasks.set(taskId, { ...task, status });
      },
    },
    inbox: ({ title }) => void inbox.push(title),
    tester: () => ({ id: "bot-tester", model: "fake/echo-1", chatId: "chat-tester" }),
    learn: (_botId, text) => void lessons.push(text),
    startFix: async (finding) => {
      fixes.push(finding.id);
      return { runId: "run-fix", branch: `fix/finding-${finding.id.slice(2)}` };
    },
    changed: () => {},
    repo: () => undefined,
    ownerUserId: "owner",
  });
  return { findings, db, folder, tasks, moves, inbox, lessons, fixes };
}

test("a new finding gets a card and an inbox item; seen again it only counts and gets a fresh picture", () => {
  const { findings, tasks, inbox, folder } = setup();
  expect(findings.file(input, pictures(375))).toMatch(/^Filed f-[0-9a-f]{8} with a card on the board\.$/);
  const [view] = findings.views();
  expect(view).toMatchObject({
    state: "open",
    count: 1,
    journey: "journey: settings",
    conversation: "chat:chat-tester",
  });
  const card = tasks.get(view?.taskId as string);
  expect(card).toMatchObject({
    title: input.title,
    status: "backlog",
    findingId: view?.id,
    labels: ["finding", "layout"],
  });
  expect(card?.description).toContain("**What is wrong:** The dialog is 420 px wide at 375 px.");
  expect(inbox).toEqual([`New finding: ${input.title}`]);
  expect(readFileSync(join(folder, view?.id as string, "before-375.png"), "utf8")).toBe("fake-png");

  // Other words, same problem: same kind, place, page path and element.
  const again = findings.file(
    { ...input, title: "Dialog too wide", widths: [375, 1280] },
    pictures(375, 1280),
  );
  expect(again).toBe(`Seen again: ${view?.id} (2×, open). No new card.`);
  expect(tasks.size).toBe(1);
  expect(findings.views()[0]).toMatchObject({ count: 2, widths: [375, 1280] });
  expect(
    findings
      .views()[0]
      ?.pictures.map((p) => `${p.when}-${p.width}`)
      .sort(),
  ).toEqual(["before-1280", "before-375"]);
});

test("a rejected finding teaches the tester, closes its card and is never filed again", async () => {
  const { findings, tasks, lessons } = setup();
  findings.file(input, pictures(375));
  const id = findings.views()[0]?.id as string;
  await findings.decide(id, "reject", "That width is not used");
  expect(findings.views()[0]?.state).toBe("rejected");
  expect([...tasks.values()][0]?.status).toBe("done");
  expect(lessons).toEqual([
    `Not a problem: "${input.title}" — That width is not used. Do not file it again.`,
  ]);
  expect(findings.file(input, pictures(375))).toBe(
    "Not filed: the owner rejected this as not a problem (That width is not used).",
  );
});

test("approved it is fixed by a run; merged it waits for the tester; verified its card is done", async () => {
  const { findings, moves, fixes } = setup();
  findings.file(input, pictures(375));
  const view = findings.views()[0];
  const id = view?.id as string;
  await findings.decide(id, "approve");
  expect(fixes).toEqual([id]);
  expect(findings.views()[0]).toMatchObject({
    state: "fixing",
    runId: "run-fix",
    branch: `fix/finding-${id.slice(2)}`,
  });
  await expect(findings.decide(id, "approve")).rejects.toThrow("only an open one can be approved");
  expect(findings.fixing().map((f) => f.id)).toEqual([id]);
  findings.merged(id);
  expect(findings.views()[0]?.state).toBe("fixed");
  expect(findings.list("fixed")).toContain(`${id} [fixed]`);
  expect(findings.verify(id, true, "Fits at 375 px now.", pictures(375))).toBe(
    `${id} verified; its card is done.`,
  );
  expect(findings.views()[0]).toMatchObject({ state: "verified", note: "Fits at 375 px now." });
  expect(
    findings
      .views()[0]
      ?.pictures.map((p) => p.when)
      .sort(),
  ).toEqual(["after", "before"]);
  expect(moves.at(-1)).toEqual([view?.taskId as string, "done"]);
});

test("not fixed after all it goes back to the backlog; seen again after a merge it reopens", async () => {
  const { findings, moves } = setup();
  findings.file(input, pictures(375));
  const id = findings.views()[0]?.id as string;
  await findings.decide(id, "approve");
  findings.merged(id);
  expect(findings.verify(id, false, "Still 420 px.", pictures(375))).toBe(
    `${id} is open again; its card is back in the backlog.`,
  );
  expect(findings.views()[0]).toMatchObject({ state: "open", note: "Not fixed: Still 420 px." });
  await findings.decide(id, "approve");
  findings.merged(id);
  expect(findings.file(input, pictures(375))).toBe(`Seen again: ${id} (2×, open). No new card.`);
  expect(moves.at(-1)?.[1]).toBe("backlog");
});

test("a finding's card moved to To do by hand approves it", async () => {
  const { findings, tasks, fixes } = setup();
  findings.file(input, pictures(375));
  const card = [...tasks.values()][0] as Task;
  findings.cardMoved({ ...card, status: "todo" }, card);
  await Bun.sleep(10);
  expect(fixes).toHaveLength(1);
});

test("pictures are served only with the service's token and a finding's own file names", async () => {
  const { findings } = setup();
  findings.file(input, pictures(375));
  const url = findings.views()[0]?.pictures[0]?.url as string;
  expect(url).toMatch(/^\/findings\/[0-9a-f-]{36}\/f-[0-9a-f]{8}\/before-375\.png$/);
  expect(await findings.serve(url)?.text()).toBe("fake-png");
  expect(findings.serve(url.replace(/findings\/[^/]+/, "findings/wrong"))?.status).toBe(404);
  expect(findings.serve(url.replace("before-375.png", "..%2f..%2fsecret"))?.status).toBe(404);
  expect(findings.serve("/elsewhere")).toBeUndefined();
});

test("the fingerprint ignores the port and the words when an element is named", () => {
  const a = fingerprintOf(input);
  expect(fingerprintOf({ ...input, page: "http://127.0.0.1:9999/", title: "other words" })).toBe(a);
  expect(fingerprintOf({ ...input, place: "real" })).not.toBe(a);
  const { selector: _s, ...noSelector } = input;
  expect(fingerprintOf({ ...noSelector, title: "  AYARLAR  diyaloğu telefonda taşıyor " })).toBe(
    fingerprintOf({ ...noSelector, title: "ayarlar diyaloğu telefonda taşıyor" }),
  );
});

function finding(id: string, branch: string): Finding {
  return {
    id,
    fingerprint: "x",
    title: `Problem ${id}`,
    what: "w",
    expected: "e",
    kind: "layout",
    place: "test",
    page: "/",
    widths: [375],
    state: "fixing",
    count: 1,
    firstSeen: "2026-12-08T10:00:00.000Z",
    lastSeen: "2026-12-08T10:00:00.000Z",
    branch,
    pictures: [],
  };
}

test("the watch remembers main, then on a move marks merged fixes and wakes the tester with what changed", async () => {
  let seen: string | undefined;
  let head = "aaa";
  const merged: string[] = [];
  const woke: string[] = [];
  const commands: string[] = [];
  const deps = {
    exec: async (args: readonly string[]) => {
      commands.push(args.join(" "));
      if (args.join(" ") === "git rev-parse origin/main") return { code: 0, stdout: `${head}\n`, stderr: "" };
      if (args[0] === "gh")
        return {
          code: 0,
          stdout: args.includes("fix/finding-11111111") ? '[{"number":7}]' : "[]",
          stderr: "",
        };
      if (args[1] === "diff") return { code: 0, stdout: "apps/desktop/src/Settings.tsx\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    repo: () => "/repo",
    active: () => true,
    seen: () => seen,
    remember: (h: string) => {
      seen = h;
    },
    fixing: () => [
      finding("f-11111111", "fix/finding-11111111"),
      finding("f-22222222", "fix/finding-22222222"),
    ],
    merged: (id: string) => void merged.push(id),
    wake: (text: string) => void woke.push(text),
  };
  expect(await watchMain(deps)).toBe("first");
  expect(await watchMain(deps)).toBe("same");
  head = "bbb";
  expect(await watchMain(deps)).toBe("woke");
  expect(merged).toEqual(["f-11111111"]);
  expect(woke).toEqual([
    mergeText(["apps/desktop/src/Settings.tsx"], [finding("f-11111111", "fix/finding-11111111")]),
  ]);
  expect(woke[0]).toContain("- f-11111111: Problem f-11111111");
  expect(commands).toContain("git diff --name-only aaa bbb");
  expect(await watchMain({ ...deps, active: () => false })).toBe("idle");
});

test("the fix run is told the finding, its branch, the pictures and to open a pull request it never merges", () => {
  const prompt = fixPrompt(
    finding("f-11111111", "fix/finding-11111111"),
    "fix/finding-11111111",
    "/data/findings/f-11111111",
  );
  expect(prompt).toContain("Fix this problem the tester found in Vidar's interface (finding f-11111111).");
  expect(prompt).toContain("Pictures of it: /data/findings/f-11111111");
  expect(prompt).toContain("git push -u origin fix/finding-11111111");
  expect(prompt).toContain("Never merge it");
});

async function git(cwd: string, ...args: string[]) {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
}

test("over the socket: findings are in the state, their pictures load with the token, approving starts a fix on its own branch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vidar-fix-"));
  dirs.push(dir);
  const origin = join(dir, "origin.git");
  const repo = join(dir, "repo");
  await git(dir, "init", "--bare", "-b", "main", origin);
  await git(dir, "clone", origin, repo);
  await git(
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "start",
  );
  await git(repo, "push", "origin", "HEAD:main");

  const db = openDatabase(":memory:");
  const base = {
    ...finding("f-abcdef12", ""),
    state: "open" as const,
    pictures: [{ width: 375, when: "before" as const }],
  };
  const { branch: _b, ...planted } = base;
  db.findings.put({ ...planted, taskId: "card-1" });
  const card: Task = {
    id: "card-1",
    title: "Problem f-abcdef12",
    description: "",
    engine: "vidar",
    status: "backlog",
    priority: "normal",
    labels: ["finding"],
    model: "fake/echo-1",
    findingId: "f-abcdef12",
  };
  const at = "2026-12-08T10:00:00.000Z";
  db.saveTask({ task: card, ownerUserId: "owner", createdAt: at, updatedAt: at });
  db.findings.put({ ...planted, id: "f-00000002", fingerprint: "y", title: "Not a problem" });
  mkdirSync(join(dir, "data", "tester", "findings", "f-abcdef12"), { recursive: true });
  writeFileSync(join(dir, "data", "tester", "findings", "f-abcdef12", "before-375.png"), "png-bytes");

  const model: FakeModel = { calls: [], script: [scriptedAnswer("Fixed.")] };
  const { service } = startTestService(db, dir, model, {});
  try {
    const client = await connect(service.port);
    client.send(hello);
    const first = await client.next("state");
    const shown = first.state.findings?.find((f) => f.id === "f-abcdef12");
    expect(shown).toMatchObject({ state: "open", title: "Problem f-abcdef12" });
    const url = shown?.pictures[0]?.url as string;
    expect(await (await fetch(`http://127.0.0.1:${service.port}${url}`)).text()).toBe("png-bytes");
    expect(
      (await fetch(`http://127.0.0.1:${service.port}/findings/x/f-abcdef12/before-375.png`)).status,
    ).toBe(404);

    expect(
      await client.request({
        type: "finding_decide",
        findingId: "f-00000002",
        decision: "reject",
        note: "Fine as is",
      }),
    ).toMatchObject({ ok: true });
    // No repository yet: the finding stays open with why.
    expect(
      await client.request({ type: "finding_decide", findingId: "f-abcdef12", decision: "approve" }),
    ).toMatchObject({
      ok: false,
      error: "Set the Vidar repository folder on the tester's page first.",
    });
    // A card from a client cannot claim a finding; an edit keeps the link the card has.
    const { findingId: _f, ...unlinked } = card;
    expect(
      await client.request({ type: "task_set", task: { ...card, id: "card-2", findingId: "f-abcdef12" } }),
    ).toMatchObject({ ok: true });
    await client.request({ type: "task_set", task: { ...unlinked, title: "Edited" } });
    const edited = await client.next("state", (s) =>
      s.state.tasks.some((t) => t.task.id === "card-1" && t.task.title === "Edited"),
    );
    expect(edited.state.tasks.find((t) => t.task.id === "card-2")?.task.findingId).toBeUndefined();
    expect(edited.state.tasks.find((t) => t.task.id === "card-1")?.task).toMatchObject({
      title: "Edited",
      findingId: "f-abcdef12",
    });
    expect(await client.request({ type: "task_start", taskId: "card-1" })).toMatchObject({
      ok: false,
      error: "Approve the finding's fix on its card instead: it runs on a branch of its own.",
    });
    expect(await client.request({ type: "bot_tester_create", model: "fake/echo-1" })).toMatchObject({
      ok: true,
    });
    expect(
      await client.request({
        type: "tester_settings_set",
        repo,
        fromHour: 9,
        toHour: 19,
        everyMinutes: 120,
        dailyRounds: 6,
      }),
    ).toMatchObject({ ok: true });
    const approved = await client.request({
      type: "finding_decide",
      findingId: "f-abcdef12",
      decision: "approve",
    });
    expect(approved).toMatchObject({ ok: true });
    const fixing = await client.next("state", (s) =>
      (s.state.findings ?? []).some((f) => f.state === "fixing"),
    );
    const fixed = fixing.state.findings?.find((f) => f.id === "f-abcdef12");
    expect(fixed).toMatchObject({ state: "fixing", branch: "fix/finding-abcdef12" });
    expect(fixing.state.findings?.find((f) => f.id === "f-00000002")?.state).toBe("rejected");
    const run = fixing.state.runs.find((r) => r.id === fixed?.runId);
    expect(approved.createdId).toBe(fixed?.runId as string);
    // The fix runs as its card's run, and the card is in progress.
    const fixCard = fixing.state.tasks.find((t) => t.task.id === "card-1");
    expect(fixCard?.runs.map((r) => r.runId)).toContain(fixed?.runId as string);
    expect(run?.cwd.replaceAll("\\", "/").endsWith("/data/fixes/f-abcdef12")).toBe(true);
    expect(existsSync(join(dir, "data", "fixes", "f-abcdef12", ".git"))).toBe(true);
    client.close();
  } finally {
    await service.stop();
  }
});

test("fixed by hand, a finding waits for the tester like a merged fix; only an open one can be marked", async () => {
  const { findings, moves, fixes } = setup();
  findings.file(input, pictures(375));
  const view = findings.views()[0];
  const id = view?.id as string;
  await findings.decide(id, "fixed", "PR #36");
  expect(findings.views()[0]).toMatchObject({ state: "fixed", note: "PR #36" });
  expect(moves.at(-1)).toEqual([view?.taskId as string, "review"]);
  expect(fixes).toHaveLength(0);
  expect(findings.list("fixed")).toContain(`${id} [fixed]`);
  await expect(findings.decide(id, "fixed")).rejects.toThrow("only an open one can be marked fixed");
  expect(findings.verify(id, true, "Fits now.", pictures(375))).toBe(`${id} verified; its card is done.`);
});
