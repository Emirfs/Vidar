/**
 * Designs without a window (ADR 0023, phase 5). When no window's CAD pane holds a design, the agent's calls
 * go to a headless SolidCraft session instead: `solidcraft-cli mcp --headless`, one process per design,
 * spoken to over stdio with MCP (JSON-RPC, a message per line). It starts from the design's latest revision
 * and saves each change back as the next one, exactly as the pane does, so a window opened later shows it.
 * The same program exports a design to STEP, STL, 3MF… and brings files (STEP, KiCad, SolidCraft) in as
 * new designs. Only one place drives a design at a time: a pane that attaches closes its headless session.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { type CadCall, type DesignFacts, designFacts } from "@cockpit/protocol";
import type { Designs } from "./designs.ts";
import { RequestError } from "./runs.ts";
import type { Actor } from "./team.ts";

/** One tool result of an MCP server. */
export interface McpResult {
  isError: boolean;
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
}

/** What the sessions need of an MCP server process; a fake one in tests. */
export interface McpConnection {
  call(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<McpResult>;
  /** Ends the program; resolves once it has exited, so its folder can be removed (Windows locks it). */
  close(): Promise<void> | void;
}

/** How long one call may take: a large batch or export may run for minutes. */
const CALL_TIMEOUT_MS = 10 * 60_000;
/** A session nobody used this long is closed; the design is saved after every change, so nothing is lost. */
export const HEADLESS_IDLE_MS = 10 * 60_000;

/** An MCP client over a child process's stdin and stdout. */
export class McpProcess implements McpConnection {
  readonly #child: Bun.Subprocess<"pipe", "pipe", "pipe">;
  readonly #pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  #next = 1;
  #stderr = "";
  #exited = false;

  private constructor(command: string[], cwd: string) {
    const child = Bun.spawn(command, { cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    this.#child = child;
    void this.#read();
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of child.stderr)
        this.#stderr = (this.#stderr + decoder.decode(chunk)).slice(-4_000);
    })();
    void child.exited.then(() => {
      this.#exited = true;
      const reason = new Error(
        `SolidCraft stopped${this.#stderr ? `: ${this.#stderr.trim().split("\n").at(-1)}` : "."}`,
      );
      for (const pending of this.#pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(reason);
      }
      this.#pending.clear();
    });
  }

  /** Starts the program and goes through MCP's handshake. */
  static async start(command: string[], cwd: string): Promise<McpProcess> {
    const process = new McpProcess(command, cwd);
    await process.#request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "cockpit", version: "1" },
    });
    process.#send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return process;
  }

  async call(name: string, args: Record<string, unknown>, timeoutMs = CALL_TIMEOUT_MS): Promise<McpResult> {
    const result = (await this.#request(
      "tools/call",
      { name, arguments: args },
      timeoutMs,
    )) as Partial<McpResult>;
    return { isError: result.isError === true, content: Array.isArray(result.content) ? result.content : [] };
  }

  async close(): Promise<void> {
    if (!this.#exited) this.#child.kill();
    await this.#child.exited;
  }

  #send(message: unknown): void {
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
    void this.#child.stdin.flush();
  }

  #request(method: string, params: unknown, timeoutMs = 60_000): Promise<unknown> {
    if (this.#exited) return Promise.reject(new Error("SolidCraft is not running."));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`SolidCraft did not answer ${method} in time.`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  async #read(): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of this.#child.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        let message: { id?: number; result?: unknown; error?: { message?: string } };
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        const pending = message.id === undefined ? undefined : this.#pending.get(message.id);
        if (!pending || message.id === undefined) continue;
        this.#pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message ?? "SolidCraft refused the call."));
        else pending.resolve(message.result);
      }
    }
  }
}

/** The text of a result, as JSON when it is. */
export function resultValue(result: McpResult): unknown {
  const text = result.content
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("");
  if (result.isError) throw new RequestError(text || "SolidCraft refused the call.");
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The formats a design is exported to, with their file extensions. */
export const EXPORT_FORMATS = {
  step: "step",
  iges: "igs",
  stl: "stl",
  "3mf": "3mf",
  obj: "obj",
  glb: "glb",
  json: "json",
} as const;
export type ExportFormat = keyof typeof EXPORT_FORMATS;

/** Removes a working folder; one Windows still holds is left for the next start to clear. */
function removeQuietly(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Kept until the folder is reused, which clears it first.
  }
}

/** A file name from a design's name: letters, digits, spaces, dashes and underscores only. */
export const fileNameOf = (name: string) =>
  name
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} _-]+/gu, "")
    .trim()
    .slice(0, 80) || "design";

interface Session {
  connection: McpConnection;
  dir: string;
  file: string;
  /** The design revision the session holds. */
  base: number;
  /** The camera view asked for the next picture. */
  view?: string;
  queue: Promise<unknown>;
  timer?: ReturnType<typeof setTimeout>;
}

export interface HeadlessOptions {
  /** Where sessions keep their working files: `<data>/solidcraft/sessions`. */
  dir: string;
  designs: Designs;
  /** The command-line program, downloaded on first use. */
  cli: () => Promise<string>;
  /** Starts an MCP server with these arguments in `cwd`; `McpProcess.start` with the program by default. */
  connect?: (args: string[], cwd: string) => Promise<McpConnection>;
  idleMs?: number;
}

export class HeadlessCad {
  readonly #options: HeadlessOptions;
  readonly #sessions = new Map<string, Promise<Session>>();

  constructor(options: HeadlessOptions) {
    this.#options = options;
  }

  active(designId: string): boolean {
    return this.#sessions.has(designId);
  }

  /** Runs one of the agent's calls on the design, as the pane would. */
  call(actor: Pick<Actor, "userId" | "role">, designId: string, call: CadCall): Promise<unknown> {
    return this.#turn(designId, actor, async (session) => {
      switch (call.op) {
        case "execute":
          return resultValue(
            await session.connection.call("execute", {
              command: call.command ?? "",
              params: (call.params as Record<string, unknown> | undefined) ?? {},
            }),
          );
        case "commands": {
          const listed = resultValue(await session.connection.call("list_commands", {}));
          const commands = (listed as { commands?: unknown } | undefined)?.commands;
          return Array.isArray(commands) ? commands : listed;
        }
        case "capture": {
          const shot = await session.connection.call(
            "screenshot",
            session.view ? { view: session.view } : {},
          );
          const image = shot.content.find((c) => c.type === "image" && c.data);
          if (shot.isError || !image?.data)
            throw new RequestError("SolidCraft gave no picture without a window.");
          const info = resultValue({
            isError: false,
            content: shot.content.filter((c) => c.type === "text"),
          });
          const size = (typeof info === "object" && info !== null ? info : {}) as {
            width?: number;
            height?: number;
          };
          return {
            dataUrl: `data:${image.mimeType ?? "image/png"};base64,${image.data}`,
            width: size.width ?? 0,
            height: size.height ?? 0,
          };
        }
        case "save":
          return this.#save(actor, designId, session, call.summary);
        case "request":
          return this.#request(
            session,
            call.method ?? "",
            (call.params as Record<string, unknown> | undefined) ?? {},
          );
      }
    });
  }

  /** Writes the design's latest revision as `format` to `dest`, and returns where it went. */
  async exportTo(
    actor: Pick<Actor, "userId" | "role">,
    designId: string,
    format: ExportFormat,
    dest: string,
  ): Promise<string> {
    const design = this.#options.designs.read(actor, designId);
    if (!design.text) throw new RequestError("The design is empty: nothing to export yet.");
    mkdirSync(dirname(dest), { recursive: true });
    if (format === "json") {
      writeFileSync(dest, design.text);
      return dest;
    }
    return this.#turn(designId, actor, async (session) => {
      const out = join(session.dir, `export.${EXPORT_FORMATS[format]}`);
      rmSync(out, { force: true });
      resultValue(await session.connection.call("export", { path: out, format }));
      if (!existsSync(out)) throw new RequestError("SolidCraft wrote no file.");
      copyFileSync(out, dest);
      return dest;
    });
  }

  /**
   * Brings a file (STEP, IGES, STL, a KiCad board, a SolidCraft design) in as a new design, opened by
   * SolidCraft and saved as its first revision. Returns the design's id.
   */
  async importFile(
    actor: Pick<Actor, "userId" | "role">,
    path: string,
    input: { name?: string; chatId?: string },
  ): Promise<string> {
    if (!existsSync(path)) throw new RequestError(`There is no file at ${path}.`);
    const dir = this.#workDir(`import-${crypto.randomUUID()}`);
    const copy = join(dir, `source${extname(path).toLowerCase()}`);
    copyFileSync(path, copy);
    const connection = await this.#connect(dir, undefined);
    try {
      resultValue(await connection.call("open", { path: copy }));
      const file = join(dir, "design.json");
      resultValue(await connection.call("save", { path: file, format: "json", overwrite: true }));
      const facts = await this.#facts(connection);
      const designs = this.#options.designs;
      const designId = designs.create(actor, {
        name: input.name?.trim() || basename(path, extname(path)),
        ...(input.chatId ? { chatId: input.chatId } : {}),
      });
      designs.save(actor, {
        designId,
        baseRevision: 0,
        text: readFileSync(file, "utf8"),
        source: "import",
        summary: `Brought in from ${basename(path)}`,
        ...(facts ? { facts } : {}),
      });
      return designId;
    } finally {
      await connection.close();
      removeQuietly(dir);
    }
  }

  /** A window's pane holds the design now: its headless session ends once its last call is done. */
  async close(designId: string): Promise<void> {
    const opening = this.#sessions.get(designId);
    if (!opening) return;
    this.#sessions.delete(designId);
    const session = await opening.catch(() => undefined);
    if (!session) return;
    await session.queue.catch(() => undefined);
    if (session.timer) clearTimeout(session.timer);
    await session.connection.close();
    removeQuietly(session.dir);
  }

  async stop(): Promise<void> {
    await Promise.all([...this.#sessions.keys()].map((id) => this.close(id)));
  }

  /** Runs `job` on the design's session after the calls before it, starting the session when needed. */
  #turn<T>(
    designId: string,
    actor: Pick<Actor, "userId">,
    job: (session: Session) => Promise<T>,
  ): Promise<T> {
    let opening = this.#sessions.get(designId);
    if (!opening) {
      opening = this.#open(actor, designId);
      this.#sessions.set(designId, opening);
      opening.catch(() => this.#sessions.delete(designId));
    }
    return opening.then((session) => {
      const run = session.queue.then(async () => {
        await this.#follow(actor, designId, session);
        return job(session);
      });
      session.queue = run.catch(() => undefined);
      this.#idle(designId, session);
      return run;
    });
  }

  async #open(actor: Pick<Actor, "userId">, designId: string): Promise<Session> {
    const design = this.#options.designs.read(actor, designId);
    const dir = this.#workDir(designId);
    const file = join(dir, "design.json");
    if (design.text) writeFileSync(file, design.text);
    const connection = await this.#connect(dir, design.text ? file : undefined);
    return { connection, dir, file, base: design.revision, queue: Promise.resolve() };
  }

  /** A revision saved elsewhere since (a restore, a hand edit in a window that closed) is opened first. */
  async #follow(actor: Pick<Actor, "userId">, designId: string, session: Session): Promise<void> {
    const design = this.#options.designs.read(actor, designId);
    if (design.revision === session.base || !design.text) return;
    writeFileSync(session.file, design.text);
    resultValue(await session.connection.call("open", { path: session.file }));
    session.base = design.revision;
  }

  async #save(
    actor: Pick<Actor, "userId" | "role">,
    designId: string,
    session: Session,
    summary: string | undefined,
  ): Promise<{ saved: boolean; revision: number }> {
    resultValue(
      await session.connection.call("save", { path: session.file, format: "json", overwrite: true }),
    );
    const text = readFileSync(session.file, "utf8");
    const facts = await this.#facts(session.connection);
    const saved = this.#options.designs.save(actor, {
      designId,
      baseRevision: session.base,
      text,
      source: "agent",
      ...(summary ? { summary } : {}),
      ...(facts ? { facts } : {}),
    });
    if (saved.conflict)
      throw new RequestError("The design was changed somewhere else meanwhile; read it again.");
    const changed = saved.design.revision !== session.base;
    session.base = saved.design.revision;
    return { saved: changed, revision: session.base };
  }

  async #facts(connection: McpConnection): Promise<DesignFacts | undefined> {
    try {
      return designFacts(
        resultValue(await connection.call("inspect_design", { measure: true, sketches: false })),
      );
    } catch {
      return undefined;
    }
  }

  async #request(session: Session, method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "engine.batch":
        return resultValue(
          await session.connection.call("batch", { commands: params.commands, rollback: params.rollback }),
        );
      case "document.inspect":
        return resultValue(
          await session.connection.call("inspect_design", {
            measure: params.measure ?? true,
            sketches: false,
          }),
        );
      case "engine.describe":
        return resultValue(await session.connection.call("describe_command", { id: params.command }));
      case "ui.view":
        // Without a window the camera is the next picture's: screenshot takes the view.
        session.view = typeof params.view === "string" ? params.view : undefined;
        return { view: session.view };
      default:
        throw new RequestError(`${method} needs the CAD pane open in a window.`);
    }
  }

  #idle(designId: string, session: Session): void {
    if (session.timer) clearTimeout(session.timer);
    session.timer = setTimeout(
      () =>
        void this.close(designId).catch((error: unknown) =>
          console.error("Closing a CAD session failed:", error),
        ),
      this.#options.idleMs ?? HEADLESS_IDLE_MS,
    );
  }

  /** A working folder by its long name: SolidCraft refuses 8.3 short names such as `LONGNA~1`. */
  #workDir(name: string): string {
    mkdirSync(this.#options.dir, { recursive: true });
    let dir = join(realpathSync.native(this.#options.dir), name);
    removeQuietly(dir);
    // A folder an ended program still holds is left; this session takes a fresh one.
    if (existsSync(dir)) dir = `${dir}-${crypto.randomUUID().slice(0, 8)}`;
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  async #connect(dir: string, design: string | undefined): Promise<McpConnection> {
    const args = ["mcp", "--headless", "--allow-path", dir, ...(design ? ["--in", design] : [])];
    if (this.#options.connect) return this.#options.connect(args, dir);
    const cli = await this.#options.cli();
    return McpProcess.start([cli, ...args], dir);
  }
}
