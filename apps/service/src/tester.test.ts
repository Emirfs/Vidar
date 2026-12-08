import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import { PROTOCOL_VERSION } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { seedIfEmpty } from "./seed.ts";
import { Tester } from "./tester.ts";
import { TesterEnv, type TesterExec, type TesterSpawn } from "./tester-env.ts";
import { connect, type FakeModel, hello, startTestService } from "./testing.ts";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "vidar-tester-"));
  dirs.push(dir);
  return dir;
};
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fake git and bun: records every command, answers rev-parse and diff from `heads`. */
function fakeShell(heads: { head: string; main: string }) {
  const commands: string[] = [];
  const exec: TesterExec = async (args, options) => {
    const line = args.join(" ");
    commands.push(`${options?.cwd ? `[${options.cwd.split(/[\\/]/).at(-1)}] ` : ""}${line}`);
    if (line.startsWith("git worktree add")) {
      const path = args[args.length - 2] as string;
      mkdirSync(join(path, ".git"), { recursive: true });
      writeFileSync(join(path, "bun.lock"), "lock-1");
    }
    if (line === "bun install" && options?.cwd)
      mkdirSync(join(options.cwd, "node_modules"), { recursive: true });
    if (line === "git rev-parse HEAD") return { code: 0, stdout: `${heads.head}\n`, stderr: "" };
    if (line === "git rev-parse origin/main") return { code: 0, stdout: `${heads.main}\n`, stderr: "" };
    if (line === "git rev-parse --short HEAD")
      return { code: 0, stdout: `${heads.head.slice(0, 7)}\n`, stderr: "" };
    if (line.startsWith("git diff --name-only"))
      return { code: 0, stdout: "apps/desktop/src/Composer.tsx\nbun.lock\n", stderr: "" };
    if (line.startsWith("git reset --hard")) heads.head = heads.main;
    return { code: 0, stdout: "", stderr: "" };
  };
  const spawned: { args: string[]; env: Record<string, string | undefined> }[] = [];
  const spawn: TesterSpawn = (args, { env }) => {
    spawned.push({ args: [...args], env });
    return Bun.spawn(["bun", "-e", "setInterval(() => {}, 1000)"], { stdout: "ignore", stderr: "ignore" });
  };
  return { commands, exec, spawn, spawned };
}

function testEnv(folder: string, repo: string, shell: ReturnType<typeof fakeShell>) {
  let port = 41000;
  const env = new TesterEnv({
    folder,
    settings: () => ({ repo, fromHour: 9, toHour: 19, everyMinutes: 120, dailyRounds: 6 }),
    changed: () => {},
    exec: shell.exec,
    spawn: shell.spawn,
    freePort: () => ++port,
    reachable: async () => true,
  });
  stops.push(() => env.close());
  return env;
}

test("the test Vidar runs from its own working copy at main, with its own data, ports, seed and fake model", async () => {
  const repo = temp();
  const folder = temp();
  const shell = fakeShell({ head: "aaaaaaaaaa", main: "aaaaaaaaaa" });
  const env = testEnv(folder, repo, shell);
  const view = await env.start();
  expect(view).toMatchObject({
    state: "on",
    serviceUrl: "ws://127.0.0.1:41001",
    webUrl: "http://localhost:41002/",
    head: "aaaaaaa",
  });
  expect(shell.commands).toContain(
    `[${repo.split(/[\\/]/).at(-1)}] git worktree add -B bot/tester ${join(folder, "vidar")} origin/main`,
  );
  expect(shell.commands).toContain("[vidar] bun install");
  const [service, web] = shell.spawned;
  expect(service?.args).toEqual(["bun", "apps/service/src/main.ts"]);
  expect(service?.env).toMatchObject({
    VIDAR_DATA_DIR: join(folder, "vidar-data"),
    VIDAR_PORT: "41001",
    VIDAR_FAKE_MODEL: "1",
    VIDAR_ALLOW_ORIGINS: "loopback",
    VIDAR_SEED: "1",
  });
  expect(web?.args).toEqual([
    "bun",
    "run",
    "--cwd",
    "apps/desktop",
    "dev",
    "--port",
    "41002",
    "--strictPort",
  ]);
  expect(web?.env.VITE_VIDAR_URL).toBe("ws://127.0.0.1:41001");
  // Started again it reuses the copy and its packages.
  await env.stop();
  shell.commands.length = 0;
  await env.start();
  expect(shell.commands.some((c) => c.includes("worktree add") || c.endsWith("bun install"))).toBe(false);
});

test("without a repository the test Vidar fails with what to do", async () => {
  const env = testEnv(temp(), "", fakeShell({ head: "a", main: "a" }));
  expect(await env.start()).toMatchObject({
    state: "failed",
    error: "Set the Vidar repository folder on the tester's page first.",
  });
});

test("an update moves the copy to the newest main, says what changed, installs again and restarts", async () => {
  const repo = temp();
  const folder = temp();
  const heads = { head: "1111111111", main: "1111111111" };
  const shell = fakeShell(heads);
  const env = testEnv(folder, repo, shell);
  await env.start();
  expect(await env.update()).toEqual({ moved: false, from: "1111111111", to: "1111111111", changed: [] });
  heads.main = "2222222222";
  writeFileSync(join(folder, "vidar", "bun.lock"), "lock-2");
  shell.commands.length = 0;
  const update = await env.update();
  expect(update).toEqual({
    moved: true,
    from: "1111111111",
    to: "2222222222",
    changed: ["apps/desktop/src/Composer.tsx", "bun.lock"],
  });
  expect(shell.commands).toContain("[vidar] git reset --hard 2222222222");
  expect(shell.commands).toContain("[vidar] bun install");
  expect(env.view()).toMatchObject({ state: "on", head: "2222222" });
});

function tester(db: ServiceDatabase, now: Date) {
  return new Tester({ db, folder: temp(), changed: () => {}, lookUrl: () => undefined, now: () => now });
}

test("a check runs only in working hours and under the daily cap; a merge or a message always does", () => {
  const db = openDatabase(":memory:");
  const evening = tester(db, new Date(2026, 11, 8, 20, 0));
  expect(evening.takeRound(true)).toEqual({ ok: false, why: "outside working hours (9:00–19:00)" });
  expect(evening.takeRound(false)).toEqual({ ok: true });
  const noon = tester(db, new Date(2026, 11, 8, 12, 0));
  noon.setSettings({ ...noon.settings(), dailyRounds: 2 });
  expect(noon.takeRound(true)).toEqual({ ok: true });
  expect(noon.roundsToday()).toBe(2);
  expect(noon.takeRound(true)).toEqual({ ok: false, why: "the daily cap of 2 rounds is reached" });
  expect(noon.waiting()).toBe("cap");
  expect(evening.waiting()).toBe("hours");
  expect(noon.lastRoundAt()).toBe(new Date(2026, 11, 8, 12, 0).getTime());
  // The next day starts again.
  const tomorrow = tester(db, new Date(2026, 11, 9, 10, 0));
  expect(tomorrow.waiting()).toBeUndefined();
  expect(tomorrow.takeRound(true)).toEqual({ ok: true });
});

function service(options: { loopbackOrigins?: boolean; webRoot?: string } = {}) {
  const dir = temp();
  const db = openDatabase(":memory:");
  const model: FakeModel = { calls: [], script: [] };
  const { service } = startTestService(db, dir, model, {
    ...(options.loopbackOrigins ? { loopbackOrigins: true } : {}),
    remote: {
      tunnels: { cloudflared: null, tailscale: null },
      ...(options.webRoot ? { webRoot: options.webRoot } : {}),
    },
  });
  stops.push(() => service.stop());
  return { service, dir, db };
}

test("a fresh test Vidar is seeded once: a project, chats and a card in every column", async () => {
  const { service: running, dir } = service();
  expect(await seedIfEmpty(running.port, dir)).toBe(true);
  expect(await seedIfEmpty(running.port, dir)).toBe(false);
  const client = await connect(running.port);
  client.send(hello);
  const { state } = await client.next("state");
  expect(state.chats).toHaveLength(3);
  expect(new Set(state.tasks.map((t) => t.task.status))).toEqual(
    new Set(["backlog", "todo", "in_progress", "review", "done"]),
  );
  expect(state.projects.map((p) => basename(p.path))).toEqual(["sample-project"]);
  client.close();
});

test("pages from other ports on this computer may connect to a test Vidar only", async () => {
  const origin = { Origin: "http://localhost:5555" };
  const owners = service();
  const open = (port: number) =>
    new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}`, { headers: origin });
      socket.onopen = () => {
        socket.close();
        resolve(101);
      };
      socket.onerror = () => resolve(403);
    });
  expect(await open(owners.service.port)).toBe(403);
  const testVidar = service({ loopbackOrigins: true });
  expect(await open(testVidar.service.port)).toBe(101);
});

test("the look-only page carries its socket, and that socket reads the owner's state but changes nothing", async () => {
  const web = temp();
  mkdirSync(join(web, "assets"));
  writeFileSync(
    join(web, "index.html"),
    '<!doctype html><html><head><script src="/assets/app.js"></script></head></html>',
  );
  writeFileSync(join(web, "assets", "app.js"), "console.log(1)");
  const { service: running } = service({ webRoot: web });
  const owner = await connect(running.port);
  owner.send(hello);
  const lookUrl = (await owner.next("state")).state.tester?.lookUrl;
  expect(lookUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/look\/[0-9a-f-]{36}\/$/);
  const page = await (await fetch(lookUrl as string)).text();
  const socketPath = /window\.__vidarLook="([^"]+)"/.exec(page)?.[1];
  expect(socketPath).toBe(`${new URL(lookUrl as string).pathname}ws`);
  expect(await (await fetch(`http://127.0.0.1:${running.port}/assets/app.js`)).text()).toBe("console.log(1)");
  expect((await fetch(`http://127.0.0.1:${running.port}/look/not-the-token/`)).status).toBe(404);

  const look = await connect(`ws://127.0.0.1:${running.port}${socketPath}`);
  look.send({ type: "hello", protocolVersion: PROTOCOL_VERSION, client: "web" });
  const { state } = await look.next("state");
  expect(state.tester).toBeDefined();
  expect(await look.request({ type: "preferences_set", preferences: state.preferences })).toMatchObject({
    ok: false,
    error: "Look only: this page shows Vidar as it is and cannot change anything.",
  });
  expect(await look.request({ type: "chat_create", model: "fake/echo-1", text: "hi" })).toMatchObject({
    ok: false,
  });
  expect(await look.request({ type: "ledger_query", from: "2026-12-01", to: "2026-12-08" })).toMatchObject({
    ok: true,
  });
  // The owner's own app is not held back.
  expect(await owner.request({ type: "chat_create", model: "fake/echo-1", text: "hi" })).toMatchObject({
    ok: true,
  });
  look.close();
  owner.close();
});

test("the tester is added off, turns on only with an approved soul.md, and its soul is drafted from history", async () => {
  const dir = temp();
  const db = openDatabase(":memory:");
  const model: FakeModel = { calls: [], script: [] };
  const { service: running } = startTestService(db, dir, model, {});
  stops.push(() => running.stop());
  const client = await connect(running.port);
  client.send(hello);
  await client.next("state");
  await client.request({ type: "chat_create", model: "fake/echo-1", text: "Telefonda da düzgün görünsün." });
  const created = await client.request({ type: "bot_tester_create", model: "fake/echo-1" });
  expect(created).toMatchObject({ ok: true });
  const botId = created.createdId as string;
  expect(await client.request({ type: "bot_tester_create", model: "fake/echo-1" })).toMatchObject({
    ok: false,
    error: "There is a tester already.",
  });
  expect(await client.request({ type: "bot_set", botId, enabled: true })).toMatchObject({
    ok: false,
    error: "Approve the tester's soul.md before turning it on.",
  });

  model.script.push(scriptedAnswer("# Who I stand in for\n\nWants the phone to work too."));
  expect(await client.request({ type: "soul_draft", botId })).toMatchObject({ ok: true });
  const drafted = await client.next("state", (s) => s.state.bots.some((b) => b.soul?.draft !== undefined));
  expect(drafted.state.bots.find((b) => b.id === botId)?.soul).toEqual({
    draft: "# Who I stand in for\n\nWants the phone to work too.",
  });
  // The draft was made from the owner's own words.
  expect(JSON.stringify(model.calls.at(-1)?.context.messages)).toContain("Telefonda da düzgün görünsün.");

  expect(
    await client.request({ type: "soul_save", botId, text: "# Mine\n\nPhone first.", approve: true }),
  ).toMatchObject({
    ok: true,
  });
  expect(await client.request({ type: "bot_set", botId, enabled: true })).toMatchObject({ ok: true });
  const on = await client.next("state", (s) => s.state.bots.some((b) => b.id === botId && b.enabled));
  expect(on.state.bots.find((b) => b.id === botId)?.soul).toEqual({ text: "# Mine\n\nPhone first." });
  client.close();
});

test("turned on, the tester starts a round at once (its check would wait an interval); Run a round now starts another", async () => {
  const dir = temp();
  const db = openDatabase(":memory:");
  const model: FakeModel = { calls: [], script: [] };
  const { service: running } = startTestService(db, dir, model, {});
  stops.push(() => running.stop());
  const client = await connect(running.port);
  client.send(hello);
  await client.next("state");
  const created = await client.request({ type: "bot_tester_create", model: "fake/echo-1" });
  const botId = created.createdId as string;
  expect(await client.request({ type: "tester_round" })).toMatchObject({
    ok: false,
    error: "Turn the tester on first.",
  });
  await client.request({ type: "soul_save", botId, text: "# Me\n\nPhone first.", approve: true });

  // Its first step starts a program (tier exec): a wake runs in YOLO, so it does not wait for an Allow.
  model.script.push(
    scriptedAnswer(toolCallBlock("tester_env", { op: "start" })),
    scriptedAnswer("Round done: the test Vidar needs its repository folder."),
  );
  expect(await client.request({ type: "bot_set", botId, enabled: true })).toMatchObject({ ok: true });
  const done = await client.next("state", (s) => s.state.tester?.roundsToday === 1);
  expect(done.state.tester?.roundsToday).toBe(1);
  for (let i = 0; i < 250 && model.calls.length < 2; i++) await Bun.sleep(20);
  const first = JSON.stringify(model.calls[0]?.context.messages);
  expect(first).toContain("You were just turned on: do your first round now.");
  // The tool ran (and said what is missing) instead of asking.
  expect(JSON.stringify(model.calls[1]?.context.messages)).toContain("repository");

  model.script.push(scriptedAnswer("Nothing new."));
  expect(await client.request({ type: "tester_round" })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.tester?.roundsToday === 2);
  for (let i = 0; i < 250 && model.calls.length < 3; i++) await Bun.sleep(20);
  expect(JSON.stringify(model.calls[2]?.context.messages)).toContain("The owner asked for a round now");
  client.close();
});
