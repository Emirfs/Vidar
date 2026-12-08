/**
 * The test Vidar (ADR 0042 §3A): a second service and its web app the tester bot may click through
 * freely. It runs from its own working copy of the repository (a worktree on `bot/tester`, kept at
 * `origin/main`), with its own data folder, ports, sample data and the tests' fake model, so nothing in
 * it is the owner's. The service starts and stops both processes, moves the copy to new commits on main
 * and says which files changed, so the tester knows what to look at again.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TesterEnvView, TesterSettings } from "@vidar/protocol";
import { stopTree } from "./dev-servers.ts";

/** Runs a program without a shell; never throws. */
export type TesterExec = (
  args: readonly string[],
  options?: { cwd?: string; timeoutMs?: number },
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Starts a long-running program; the caller stops it with `stopTree`. */
export type TesterSpawn = (
  args: readonly string[],
  options: { cwd: string; env: Record<string, string | undefined>; onLine: (line: string) => void },
) => Bun.Subprocess;

export const testerExec: TesterExec = async (args, options = {}) => {
  const child = Bun.spawn([...args], {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const timer = setTimeout(() => void stopTree(child), options.timeoutMs ?? 120_000);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
};

export const testerSpawn: TesterSpawn = (args, { cwd, env, onLine }) => {
  const child = Bun.spawn([...args], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  for (const stream of [child.stdout, child.stderr]) {
    void (async () => {
      const decoder = new TextDecoder();
      let rest = "";
      for await (const chunk of stream as ReadableStream<Uint8Array>) {
        rest += decoder.decode(chunk, { stream: true });
        const lines = rest.split(/\r?\n/);
        rest = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) onLine(line);
      }
    })().catch(() => undefined);
  }
  return child;
};

export interface TesterEnvDeps {
  /** The tester's own folder under Vidar's data: the working copy and the test data live in it. */
  folder: string;
  settings: () => TesterSettings;
  changed: () => void;
  exec?: TesterExec;
  spawn?: TesterSpawn;
  /** A free port on loopback. */
  freePort?: () => number;
  /** Resolves once `url` answers (any HTTP status); false after `timeoutMs`. */
  reachable?: (url: string, timeoutMs: number) => Promise<boolean>;
}

/** What a move to the newest main brought. */
export interface TesterUpdate {
  moved: boolean;
  from?: string;
  to?: string;
  /** Changed files, repository-relative. */
  changed: string[];
}

const LOG_LINES = 40;
const START_TIMEOUT_MS = 90_000;
const INSTALL_TIMEOUT_MS = 10 * 60_000;
export const TESTER_BRANCH = "bot/tester";

const defaultFreePort = (): number => {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = server;
  server.stop(true);
  return port;
};

const defaultReachable = async (url: string, timeoutMs: number): Promise<boolean> => {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(2_000) });
      return true;
    } catch {
      await Bun.sleep(500);
    }
  }
  return false;
};

export class TesterEnv {
  readonly #deps: Required<Omit<TesterEnvDeps, "folder" | "settings" | "changed">> & TesterEnvDeps;
  #view: TesterEnvView = { state: "off", log: [] };
  #children: Bun.Subprocess[] = [];
  #busy: Promise<unknown> = Promise.resolve();

  constructor(deps: TesterEnvDeps) {
    this.#deps = {
      exec: testerExec,
      spawn: testerSpawn,
      freePort: defaultFreePort,
      reachable: defaultReachable,
      ...deps,
    };
  }

  /** The working copy the test Vidar runs from. */
  get copy(): string {
    return join(this.#deps.folder, "vidar");
  }

  /** The test Vidar's own data folder. */
  get dataDir(): string {
    return join(this.#deps.folder, "vidar-data");
  }

  view(): TesterEnvView {
    return { ...this.#view, log: [...this.#view.log] };
  }

  /** One operation at a time: a start while an update runs waits for it. */
  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#busy.then(work, work);
    this.#busy = next.catch(() => undefined);
    return next;
  }

  #set(patch: Partial<TesterEnvView>): void {
    this.#view = { ...this.#view, ...patch };
    this.#deps.changed();
  }

  #log(line: string): void {
    this.#view.log = [...this.#view.log, line.slice(0, 300)].slice(-LOG_LINES);
  }

  async #git(args: readonly string[], cwd: string): Promise<string> {
    const result = await this.#deps.exec(["git", ...args], { cwd });
    if (result.code !== 0)
      throw new Error(`git ${args.join(" ")}: ${(result.stderr || result.stdout).trim()}`);
    return result.stdout.trim();
  }

  /** The repository the owner named, as a git working folder; throws a sentence the owner can act on. */
  async #repo(): Promise<string> {
    const repo = this.#deps.settings().repo.trim();
    if (!repo) throw new Error("Set the Vidar repository folder on the tester's page first.");
    if (!existsSync(repo)) throw new Error(`The repository folder ${repo} does not exist.`);
    await this.#git(["rev-parse", "--git-dir"], repo).catch(() => {
      throw new Error(`${repo} is not a git repository.`);
    });
    return repo;
  }

  /** Makes the working copy at `origin/main` when there is none yet. */
  async #ensureCopy(): Promise<void> {
    if (existsSync(join(this.copy, ".git"))) return;
    const repo = await this.#repo();
    await this.#deps.exec(["git", "fetch", "origin"], { cwd: repo });
    await this.#git(["worktree", "add", "-B", TESTER_BRANCH, this.copy, "origin/main"], repo);
  }

  /** `bun install` when the copy has no packages yet, or its lock file changed since the last install. */
  async #install(): Promise<void> {
    const lock = join(this.copy, "bun.lock");
    const stamp = join(this.#deps.folder, "installed.lock");
    const now = existsSync(lock) ? readFileSync(lock, "utf8") : "";
    const done = existsSync(stamp) ? readFileSync(stamp, "utf8") : undefined;
    if (existsSync(join(this.copy, "node_modules")) && done === now) return;
    this.#log("bun install");
    const result = await this.#deps.exec(["bun", "install"], {
      cwd: this.copy,
      timeoutMs: INSTALL_TIMEOUT_MS,
    });
    if (result.code !== 0)
      throw new Error(`bun install failed: ${(result.stderr || result.stdout).trim().slice(-500)}`);
    writeFileSync(stamp, now);
  }

  /** Starts the test service and its web app; resolves once both answer. */
  start(): Promise<TesterEnvView> {
    return this.#serial(async () => {
      if (this.#view.state === "on") return this.view();
      this.#set({ state: "starting", log: [] });
      delete this.#view.error;
      try {
        await this.#ensureCopy();
        await this.#install();
        const servicePort = this.#deps.freePort();
        const webPort = this.#deps.freePort();
        const env = {
          ...process.env,
          VIDAR_DATA_DIR: this.dataDir,
          VIDAR_PORT: String(servicePort),
          VIDAR_FAKE_MODEL: "1",
          VIDAR_ALLOW_ORIGINS: "loopback",
          VIDAR_SEED: "1",
          VIDAR_DEVICE_HOMES: join(this.#deps.folder, "device-homes"),
          COCKPIT_DATA_DIR: undefined,
          COCKPIT_PORT: undefined,
        };
        const onLine = (line: string) => this.#log(line);
        this.#children.push(
          this.#deps.spawn(["bun", "apps/service/src/main.ts"], { cwd: this.copy, env, onLine }),
        );
        const serviceUrl = `ws://127.0.0.1:${servicePort}`;
        if (!(await this.#deps.reachable(`http://127.0.0.1:${servicePort}/`, START_TIMEOUT_MS)))
          throw new Error("The test service did not start; see its output.");
        this.#children.push(
          this.#deps.spawn(
            ["bun", "run", "--cwd", "apps/desktop", "dev", "--port", String(webPort), "--strictPort"],
            { cwd: this.copy, env: { ...process.env, VITE_VIDAR_URL: serviceUrl }, onLine },
          ),
        );
        const webUrl = `http://localhost:${webPort}/`;
        if (!(await this.#deps.reachable(webUrl, START_TIMEOUT_MS)))
          throw new Error("The test web app did not start; see its output.");
        const head = await this.#git(["rev-parse", "--short", "HEAD"], this.copy).catch(() => undefined);
        this.#set({
          state: "on",
          webUrl,
          serviceUrl,
          startedAt: new Date().toISOString(),
          ...(head ? { head } : {}),
        });
      } catch (error) {
        await this.#stopChildren();
        this.#set({ state: "failed", error: error instanceof Error ? error.message : String(error) });
      }
      return this.view();
    });
  }

  async #stopChildren(): Promise<void> {
    const children = this.#children.splice(0);
    await Promise.all(children.map((child) => stopTree(child)));
  }

  stop(): Promise<TesterEnvView> {
    return this.#serial(async () => {
      await this.#stopChildren();
      const { log } = this.#view;
      this.#view = { state: "off", log };
      this.#deps.changed();
      return this.view();
    });
  }

  /** Back to fresh sample data: stops, empties the test data folder, starts again. */
  async reset(): Promise<TesterEnvView> {
    await this.stop();
    await this.#serial(async () => rmSync(this.dataDir, { recursive: true, force: true }));
    return this.start();
  }

  /**
   * Moves the working copy to the newest `origin/main` and restarts what was running; says which files
   * changed. The copy is the tester's alone, so it is reset hard.
   */
  update(): Promise<TesterUpdate> {
    return this.#serial(async () => {
      if (!existsSync(join(this.copy, ".git"))) return { moved: false, changed: [] };
      await this.#deps.exec(["git", "fetch", "origin"], { cwd: this.copy });
      const from = await this.#git(["rev-parse", "HEAD"], this.copy);
      const to = await this.#git(["rev-parse", "origin/main"], this.copy);
      if (from === to) return { moved: false, from, to, changed: [] };
      const diff = await this.#git(["diff", "--name-only", from, to], this.copy);
      const changed = diff.split(/\r?\n/).filter(Boolean);
      const running = this.#view.state === "on";
      await this.#stopChildren();
      this.#view = { state: "off", log: this.#view.log };
      await this.#git(["reset", "--hard", to], this.copy);
      return { moved: true, from, to, changed, running };
    }).then(async ({ running, ...update }: TesterUpdate & { running?: boolean }) => {
      if (running) await this.start();
      else this.#deps.changed();
      return update;
    });
  }

  /** The service is stopping: the test Vidar goes with it. */
  async close(): Promise<void> {
    await this.#stopChildren();
  }
}
