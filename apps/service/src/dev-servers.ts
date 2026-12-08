/**
 * Dev servers started from Vidar (ADR 0026, phase 4): a project's `package.json` script (dev, start,
 * serve…) run in its folder with the folder's package manager, kept running while the service runs, its
 * output kept (the last lines), and its address read from what it prints, so the preview pane can open it
 * by itself. One per folder and script; starting one that runs gives the running one. The owner's.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DevServerView } from "@vidar/protocol";
import { RequestError } from "./runs.ts";

/** Output lines kept per server. */
const KEPT_LINES = 500;
/** A script name as `package.json` may hold it and a command line may carry it unquoted. */
const SCRIPT_NAME = /^[\w:.@/+-]{1,100}$/;
/** Scripts that usually start a dev server, the likeliest first. */
const LIKELY = ["dev", "start", "serve", "dev:web", "web", "preview", "storybook"];

export type PackageManager = "bun" | "pnpm" | "yarn" | "npm";

/** The folder's package manager, by its lock file; npm when there is none. */
export function packageManagerOf(folder: string): PackageManager {
  if (existsSync(join(folder, "bun.lock")) || existsSync(join(folder, "bun.lockb"))) return "bun";
  if (existsSync(join(folder, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(folder, "yarn.lock"))) return "yarn";
  return "npm";
}

/** The folder's scripts, the likely dev servers first; none without a `package.json`. */
export function devScripts(folder: string): {
  manager: PackageManager;
  scripts: { name: string; command: string }[];
} {
  const manager = packageManagerOf(folder);
  let scripts: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { scripts?: unknown };
    if (parsed.scripts && typeof parsed.scripts === "object")
      scripts = parsed.scripts as Record<string, unknown>;
  } catch {
    return { manager, scripts: [] };
  }
  const rank = (name: string) => {
    const at = LIKELY.indexOf(name);
    if (at >= 0) return at;
    return /dev|start|serve|web|preview/i.test(name) ? LIKELY.length : LIKELY.length + 1;
  };
  return {
    manager,
    scripts: Object.entries(scripts)
      .filter(
        (entry): entry is [string, string] => typeof entry[1] === "string" && SCRIPT_NAME.test(entry[0]),
      )
      .map(([name, command]) => ({ name, command }))
      .sort((a, b) => rank(a.name) - rank(b.name)),
  };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal colour codes are what it removes.
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;

/** The local address a dev server printed (`Local: http://localhost:5173/`), as a browser reaches it. */
export function urlIn(line: string): string | undefined {
  const found =
    /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[\w.-]+\.localhost)(?::\d{2,5})?(?:\/[^\s'"<>)]*)?/i.exec(
      line.replace(ANSI, ""),
    );
  if (!found) return undefined;
  return found[0].replace("0.0.0.0", "localhost").replace(/[.,;:]+$/, "");
}

interface Server {
  view: DevServerView;
  child: Bun.Subprocess;
  lines: string[];
  stopped: boolean;
  waiters: Set<() => void>;
}

/**
 * Ends a process and, on Windows, the programs it started (a package manager runs node, node runs vite).
 * The tree goes first: killing the shell before `taskkill` walks it would leave the server running alone.
 */
export async function stopTree(child: Bun.Subprocess): Promise<void> {
  if (process.platform === "win32") {
    const taskkill = Bun.spawn(["taskkill", "/pid", String(child.pid), "/t", "/f"], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    await Promise.race([taskkill.exited, Bun.sleep(5_000)]);
  }
  if (child.exitCode === null) child.kill();
}

export class DevServers {
  readonly #servers = new Map<string, Server>();
  readonly #tell: () => void;
  #told?: ReturnType<typeof setTimeout>;

  constructor(changed: () => void) {
    this.#tell = changed;
  }

  /** A server's output can run to many lines a second: the app hears about it twice a second at most. */
  #changed(): void {
    this.#told ??= setTimeout(() => {
      this.#told = undefined;
      this.#tell();
    }, 500);
  }

  list(): DevServerView[] {
    return [...this.#servers.values()].map((server) => server.view);
  }

  get(viewId: string): DevServerView | undefined {
    for (const server of this.#servers.values()) if (server.view.id === viewId) return server.view;
    return undefined;
  }

  /** The server of a folder and script, running or ended last. */
  find(folder: string, script?: string): DevServerView | undefined {
    const all = this.list().filter((view) => view.folder === folder && (!script || view.script === script));
    return all.find((view) => view.status === "starting" || view.status === "running") ?? all.at(-1);
  }

  /** Starts `script` in `folder`; the one already running is given back as it is. */
  start(folder: string, script: string): DevServerView {
    const { manager, scripts } = devScripts(folder);
    const entry = scripts.find((s) => s.name === script);
    if (!entry) throw new RequestError(`There is no "${script}" script in this folder's package.json.`);
    const id = `${folder}\u0000${script}`;
    const running = this.#servers.get(id);
    if (running && (running.view.status === "starting" || running.view.status === "running"))
      return running.view;
    const command = `${manager} run ${script}`;
    const child = Bun.spawn(
      process.platform === "win32" ? ["cmd.exe", "/d", "/s", "/c", command] : [manager, "run", script],
      {
        cwd: folder,
        env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", BROWSER: "none", OPEN: "false" },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    const server: Server = {
      view: {
        id: crypto.randomUUID(),
        folder,
        script,
        command,
        status: "starting",
        startedAt: new Date().toISOString(),
      },
      child,
      lines: [],
      stopped: false,
      waiters: new Set(),
    };
    this.#servers.set(id, server);
    void this.#read(server, child.stdout);
    void this.#read(server, child.stderr);
    void child.exited.then((code) => {
      server.view = {
        ...server.view,
        status: server.stopped || code === 0 ? "exited" : "failed",
        exitCode: code,
        endedAt: new Date().toISOString(),
      };
      this.#wake(server);
      this.#changed();
    });
    this.#changed();
    return server.view;
  }

  /** Resolves once the server printed its address or ended, or after `ms`, with how it stands then. */
  async ready(viewId: string, ms: number): Promise<DevServerView> {
    const server = this.#byView(viewId);
    if (server.view.status !== "starting") return server.view;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        server.waiters.delete(done);
        resolve();
      }
      server.waiters.add(done);
    });
    return server.view;
  }

  stop(viewId: string): void {
    const server = this.#byView(viewId);
    if (server.view.status !== "starting" && server.view.status !== "running") return;
    server.stopped = true;
    void stopTree(server.child);
  }

  /** The server's last output lines, oldest first. */
  logs(viewId: string): string[] {
    return [...this.#byView(viewId).lines];
  }

  /** Stops every server; resolves once their process trees are gone. */
  async stopAll(): Promise<void> {
    const stopping: Promise<void>[] = [];
    for (const server of this.#servers.values())
      if (server.view.status === "starting" || server.view.status === "running") {
        server.stopped = true;
        stopping.push(stopTree(server.child));
      }
    await Promise.all(stopping);
  }

  #byView(viewId: string): Server {
    for (const server of this.#servers.values()) if (server.view.id === viewId) return server;
    throw new RequestError("This dev server is gone.");
  }

  #wake(server: Server): void {
    for (const waiter of [...server.waiters]) waiter();
  }

  async #read(server: Server, stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of stream) {
      rest += decoder.decode(chunk, { stream: true });
      const parts = rest.split(/\r?\n/);
      rest = parts.pop() ?? "";
      for (const raw of parts) this.#line(server, raw);
    }
    if (rest) this.#line(server, rest);
  }

  #line(server: Server, raw: string): void {
    const line = raw.replace(ANSI, "").trimEnd();
    if (!line) return;
    server.lines.push(line);
    if (server.lines.length > KEPT_LINES) server.lines.shift();
    const url = server.view.url === undefined ? urlIn(line) : undefined;
    server.view = {
      ...server.view,
      lastLine: line.slice(0, 300),
      ...(url ? { url, status: "running" } : {}),
    };
    if (url) this.#wake(server);
    this.#changed();
  }
}
