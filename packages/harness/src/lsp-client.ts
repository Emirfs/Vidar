/**
 * A minimal Language Server Protocol client: JSON-RPC 2.0 over a child process's stdin and stdout, with
 * `Content-Length` framing. It keeps the documents it opened in step with the files on disk and collects
 * the diagnostics the server publishes. Only what the `lsp` tool asks for is implemented.
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Subprocess } from "bun";

const isWindows = process.platform === "win32";
const INITIALIZE_TIMEOUT_MS = 60_000;
const SHUTDOWN_TIMEOUT_MS = 2000;
const STDERR_CHARS = 4000;
/** After a diagnostics push, how long to wait for a follow-up push (servers often send syntax first, types later). */
const DIAGNOSTICS_SETTLE_MS = 750;

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export interface Location {
  uri: string;
  range: Range;
}

export interface Diagnostic {
  range: Range;
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
}

/** A failure the language server reported, or the server going away. */
export class LspError extends Error {}

interface Pending {
  method: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

interface OpenDocument {
  path: string;
  version: number;
  text: string;
}

interface DiagnosticsEntry {
  items: Diagnostic[];
  /** False from the moment we send the server new text until it publishes for that text. */
  fresh: boolean;
}

type JsonRpcMessage = {
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
};

export function pathToUri(path: string): string {
  return pathToFileURL(path).href;
}

export function uriToPath(uri: string): string {
  return uri.startsWith("file:") ? fileURLToPath(uri) : uri;
}

/** Servers spell the same file differently (`file:///c%3A/...` vs `file:///C:/...`); compare by this key. */
function uriKey(uri: string): string {
  const path = uriToPath(uri);
  return isWindows ? path.toLowerCase() : path;
}

/** Ends the server and everything it started (npm shims on Windows run the real server as a grandchild). */
function killTree(pid: number, sync: boolean): Promise<unknown> | undefined {
  if (!isWindows) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
    return undefined;
  }
  const argv = ["taskkill", "/pid", String(pid), "/T", "/F"];
  const options = { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true } as const;
  if (sync) {
    Bun.spawnSync(argv, options);
    return undefined;
  }
  return Bun.spawn(argv, options).exited;
}

export interface StartOptions {
  /** Program and arguments, e.g. `["typescript-language-server", "--stdio"]`. */
  command: string[];
  /** The workspace folder the server works in. */
  root: string;
  initializationOptions?: unknown;
}

export class LspClient {
  /** What the server said it can do in its `initialize` answer. */
  capabilities: Record<string, unknown> = {};
  readonly exited: Promise<number>;
  private closed = false;
  private nextId = 1;
  private stderr = "";
  private readonly pending = new Map<number, Pending>();
  private readonly documents = new Map<string, OpenDocument>();
  private readonly diagnostics = new Map<string, DiagnosticsEntry>();
  private readonly diagnosticsWaiters = new Set<() => void>();

  private constructor(
    private readonly process: Subprocess<"pipe", "pipe", "pipe">,
    private readonly root: string,
  ) {
    this.exited = process.exited.then((code) => {
      this.closed = true;
      const error = new LspError(`The language server exited (code ${code}).${this.stderrNote()}`);
      for (const request of this.pending.values()) request.reject(error);
      this.pending.clear();
      for (const wake of this.diagnosticsWaiters) wake();
      return code;
    });
    void this.readStdout();
    void this.readStderr();
  }

  /** Spawns the server and completes the `initialize` handshake. */
  static async start(options: StartOptions): Promise<LspClient> {
    const process_ = Bun.spawn(options.command, {
      cwd: options.root,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const client = new LspClient(process_, options.root);
    try {
      const rootUri = pathToUri(options.root);
      const answer = (await client.request(
        "initialize",
        {
          processId: process.pid,
          clientInfo: { name: "cockpit" },
          rootUri,
          rootPath: options.root,
          workspaceFolders: [{ uri: rootUri, name: options.root.split(/[\\/]/).pop() ?? options.root }],
          initializationOptions: options.initializationOptions,
          capabilities: {
            general: { positionEncodings: ["utf-16"] },
            workspace: { configuration: true, workspaceFolders: true },
            textDocument: {
              synchronization: { dynamicRegistration: false },
              definition: { linkSupport: true },
              references: {},
              hover: { contentFormat: ["markdown", "plaintext"] },
              documentSymbol: { hierarchicalDocumentSymbolSupport: true },
              publishDiagnostics: { relatedInformation: false, versionSupport: true },
              diagnostic: { dynamicRegistration: false },
            },
          },
        },
        { timeoutMs: INITIALIZE_TIMEOUT_MS },
      )) as { capabilities?: Record<string, unknown> } | null;
      client.capabilities = answer?.capabilities ?? {};
      client.notify("initialized", {});
      return client;
    } catch (error) {
      client.kill();
      throw error;
    }
  }

  get alive(): boolean {
    return !this.closed;
  }

  get pid(): number {
    return this.process.pid;
  }

  private stderrNote(): string {
    const tail = this.stderr.trim();
    return tail === "" ? "" : ` Its last output:\n${tail}`;
  }

  private send(message: object): void {
    if (this.closed) return;
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8");
    try {
      this.process.stdin.write(`Content-Length: ${body.byteLength}\r\n\r\n`);
      this.process.stdin.write(body);
      void this.process.stdin.flush();
    } catch {
      // The pipe closed under us; `exited` rejects whatever is pending.
    }
  }

  notify(method: string, params: unknown): void {
    this.send({ method, params });
  }

  request(
    method: string,
    params: unknown,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<unknown> {
    if (this.closed)
      return Promise.reject(new LspError(`The language server is not running.${this.stderrNote()}`));
    if (options.signal?.aborted) return Promise.reject(new LspError(`${method} was stopped.`));
    const id = this.nextId++;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    let timer: Timer | undefined;
    const cleanup = (): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      this.pending.delete(id);
    };
    const cancel = (error: LspError): void => {
      cleanup();
      this.notify("$/cancelRequest", { id });
      reject(error);
    };
    const onAbort = (): void => cancel(new LspError(`${method} was stopped.`));
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.timeoutMs !== undefined) {
      const seconds = Math.round(options.timeoutMs / 1000);
      timer = setTimeout(
        () => cancel(new LspError(`The language server did not answer ${method} within ${seconds} seconds.`)),
        options.timeoutMs,
      );
    }
    this.pending.set(id, {
      method,
      resolve: (value) => {
        cleanup();
        resolve(value);
      },
      reject: (error) => {
        cleanup();
        reject(error);
      },
    });
    this.send({ id, method, params });
    return promise;
  }

  private async readStdout(): Promise<void> {
    let buffer = Buffer.alloc(0);
    try {
      for await (const chunk of this.process.stdout) {
        buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk]);
        while (true) {
          const headerEnd = buffer.indexOf("\r\n\r\n");
          if (headerEnd === -1) break;
          const header = buffer.subarray(0, headerEnd).toString("ascii");
          const length = Number(/content-length:\s*(\d+)/i.exec(header)?.[1]);
          if (!Number.isFinite(length)) {
            // Not a frame (a server printing to stdout by mistake); skip past it.
            buffer = buffer.subarray(headerEnd + 4);
            continue;
          }
          const bodyStart = headerEnd + 4;
          if (buffer.length < bodyStart + length) break;
          const body = buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
          buffer = buffer.subarray(bodyStart + length);
          let message: JsonRpcMessage;
          try {
            message = JSON.parse(body) as JsonRpcMessage;
          } catch {
            continue;
          }
          this.dispatch(message);
        }
      }
    } catch {
      // The stream ends with the process; `exited` handles the rest.
    }
  }

  private async readStderr(): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of this.process.stderr) {
        this.stderr = (this.stderr + decoder.decode(chunk, { stream: true })).slice(-STDERR_CHARS);
      }
    } catch {}
  }

  private dispatch(message: JsonRpcMessage): void {
    if (message.method === undefined) {
      const request = typeof message.id === "number" ? this.pending.get(message.id) : undefined;
      if (request === undefined) return;
      if (message.error) request.reject(new LspError(`${request.method} failed: ${message.error.message}`));
      else request.resolve(message.result ?? null);
      return;
    }
    if (message.id !== undefined && message.id !== null) {
      this.answerServer(message.id, message.method, message.params);
      return;
    }
    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params as { uri: string; diagnostics: Diagnostic[] };
      this.diagnostics.set(uriKey(params.uri), { items: params.diagnostics, fresh: true });
      for (const wake of this.diagnosticsWaiters) wake();
    }
  }

  /** Requests the server sends us. The client is read-only, so edits it proposes are declined. */
  private answerServer(id: number | string, method: string, params: unknown): void {
    switch (method) {
      case "workspace/configuration": {
        const items = params !== null && typeof params === "object" && "items" in params ? params.items : [];
        this.send({ id, result: Array.isArray(items) ? items.map(() => null) : [] });
        return;
      }
      case "workspace/workspaceFolders":
        this.send({ id, result: [{ uri: pathToUri(this.root), name: this.root }] });
        return;
      case "workspace/applyEdit":
        this.send({ id, result: { applied: false, failureReason: "cockpit's lsp tool is read-only." } });
        return;
      case "client/registerCapability":
      case "client/unregisterCapability":
      case "window/workDoneProgress/create":
      case "window/showMessageRequest":
      case "window/showDocument":
        this.send({ id, result: null });
        return;
      default:
        this.send({ id, error: { code: -32601, message: `${method} is not supported by this client.` } });
    }
  }

  /**
   * Gives the server the file's current text from disk: opens it the first time, sends the new text when
   * it changed. Also refreshes every other open document, because tools may have edited them since.
   * Returns the file's URI.
   */
  async sync(path: string, languageId: string): Promise<string> {
    const uri = pathToUri(path);
    for (const [otherUri, document] of this.documents) {
      if (otherUri === uri) continue;
      const text = await readFile(document.path, "utf8").catch(() => undefined);
      if (text === undefined) {
        this.documents.delete(otherUri);
        this.notify("textDocument/didClose", { textDocument: { uri: otherUri } });
      } else if (text !== document.text) {
        this.change(otherUri, document, text);
      }
    }
    const text = await readFile(path, "utf8");
    const open = this.documents.get(uri);
    if (open === undefined) {
      this.documents.set(uri, { path, version: 1, text });
      this.markStale(uri);
      this.notify("textDocument/didOpen", { textDocument: { uri, languageId, version: 1, text } });
    } else if (open.text !== text) {
      this.change(uri, open, text);
    }
    return uri;
  }

  /** The text the server last got for an open document. */
  text(uri: string): string | undefined {
    return this.documents.get(uri)?.text;
  }

  private change(uri: string, document: OpenDocument, text: string): void {
    document.version++;
    document.text = text;
    this.markStale(uri);
    this.notify("textDocument/didChange", {
      textDocument: { uri, version: document.version },
      contentChanges: [{ text }],
    });
  }

  private markStale(uri: string): void {
    const entry = this.diagnostics.get(uriKey(uri));
    if (entry !== undefined) entry.fresh = false;
  }

  /**
   * Diagnostics for an open document. Uses pull diagnostics when the server offers them; otherwise waits up
   * to `waitMs` for the server to publish for the current text. `undefined` means nothing arrived in time.
   */
  async diagnosticsFor(uri: string, waitMs: number, signal: AbortSignal): Promise<Diagnostic[] | undefined> {
    if (this.capabilities.diagnosticProvider !== undefined) {
      const report = (await this.request(
        "textDocument/diagnostic",
        { textDocument: { uri } },
        { signal, timeoutMs: waitMs },
      )) as { kind?: string; items?: Diagnostic[] } | null;
      if (report?.kind === "full") return report.items ?? [];
    }
    const key = uriKey(uri);
    const deadline = Date.now() + waitMs;
    let settleUntil: number | undefined;
    while (!signal.aborted && this.alive) {
      const entry = this.diagnostics.get(key);
      const now = Date.now();
      if (entry?.fresh) {
        settleUntil ??= Math.min(deadline, now + DIAGNOSTICS_SETTLE_MS);
        if (now >= settleUntil) return entry.items;
      }
      if (now >= deadline) return entry?.fresh ? entry.items : undefined;
      const before = entry;
      await this.nextPush(Math.min(deadline, settleUntil ?? deadline) - now, signal);
      // A new push restarts the settle window.
      if (this.diagnostics.get(key) !== before && settleUntil !== undefined) {
        settleUntil = Math.min(deadline, Date.now() + DIAGNOSTICS_SETTLE_MS);
      }
    }
    if (signal.aborted) throw new LspError("Waiting for diagnostics was stopped.");
    return this.diagnostics.get(key)?.items;
  }

  private nextPush(ms: number, signal: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      this.diagnosticsWaiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    signal.addEventListener("abort", done, { once: true });
    this.diagnosticsWaiters.add(done);
    return promise;
  }

  /** Asks the server to end (`shutdown`, then `exit`) and kills it if it does not. */
  async shutdown(): Promise<void> {
    if (this.closed) return;
    try {
      await this.request("shutdown", null, { timeoutMs: SHUTDOWN_TIMEOUT_MS });
      this.notify("exit", null);
    } catch {}
    try {
      this.process.stdin.end();
    } catch {}
    const exited = await Promise.race([
      this.exited.then(() => true),
      Bun.sleep(SHUTDOWN_TIMEOUT_MS).then(() => false),
    ]);
    if (!exited) await killTree(this.process.pid, false);
  }

  /** Ends the server at once; synchronous, so it can run while the service process exits. */
  kill(): void {
    if (this.closed) return;
    killTree(this.process.pid, true);
  }
}
