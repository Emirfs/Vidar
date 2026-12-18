/**
 * Vidar's own MCP client (ADR 0051): JSON-RPC 2.0 to one MCP server over stdio (a child process, a message per
 * line) or Streamable HTTP (a POST per message, answered with JSON or a Server-Sent Events stream). It does
 * what Vidar's agent needs and nothing more: the handshake, the tool list (all its pages), tool calls with a
 * deadline and cancellation, `ping`, and the `tools/list_changed` notification. Requests the server sends
 * (sampling, elicitation, roots) are answered "method not found": Vidar offers no client capabilities.
 *
 * A server that exits, drops the connection or does not answer in time fails the request it was given; the
 * client is then closed and `McpServers` starts a new one on the next call.
 */
import type { McpCallResult, McpToolInfo } from "@vidar/harness";

/** Newest first; the first is offered, the others are accepted when the server answers with one. */
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

/**
 * How long the handshake and a tool list may take. Provisional: pi waits 60 s per request, opencode 30 s
 * for start-up and catalog, Hermes 60 s to connect. Measure with the `mcp` lines of service.log (each
 * connection logs how long its handshake took) and lower it once real servers are known.
 */
export const MCP_CONNECT_TIMEOUT_MS = 30_000;
/**
 * How long one tool call may take before it fails as unanswered. Provisional: Hermes 300 s, omp 10 min, pi
 * 60 s. The owner's Stop and a steer end a call sooner. Measure with `tool_result.ms` of MCP tools (PR #137)
 * and set it from the slowest calls seen.
 */
export const MCP_CALL_TIMEOUT_MS = 5 * 60_000;
/** How much of a server's stderr is kept to explain why it stopped. */
const STDERR_TAIL_CHARS = 4_000;

export type McpTransportConfig =
  | {
      kind: "stdio";
      command: string;
      args: readonly string[];
      /** The whole environment the process gets (`mcpEnvironment`). */
      env: Record<string, string>;
      cwd: string;
    }
  | { kind: "http"; url: string; headers: Record<string, string> };

interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}

/**
 * Environment variables a stdio server does not inherit from the service: names that hold secrets by
 * convention. Hermes passes only a short allow-list instead; that breaks `npx` on Windows, which needs
 * APPDATA, ProgramFiles and more, so Vidar removes the likely secrets and keeps the rest.
 */
const SECRET_NAME = /(^|_)(API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|PAT)(_|$)/i;

/** The service's environment without likely secrets, then the server's own variables over it. */
export function mcpEnvironment(
  own: Record<string, string>,
  inherited: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(inherited))
    if (value !== undefined && !SECRET_NAME.test(name)) env[name] = value;
  return { ...env, ...own };
}

/** One way of moving messages; `deliver` gets every message the server sends. */
interface Transport {
  /** Resolves once the message is handed over; rejects when it cannot be (the request then fails). */
  send(message: JsonRpcMessage, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

class StdioTransport implements Transport {
  readonly #child: Bun.Subprocess<"pipe", "pipe", "pipe">;
  #stderr = "";

  constructor(
    config: Extract<McpTransportConfig, { kind: "stdio" }>,
    deliver: (message: JsonRpcMessage) => void,
    closed: (reason: Error) => void,
  ) {
    const child = Bun.spawn([config.command, ...config.args], {
      cwd: config.cwd,
      env: config.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      // A server of the owner's that opens a console window on Windows would flash one at every start.
      windowsHide: true,
    });
    this.#child = child;
    void this.#read(deliver);
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of child.stderr)
        this.#stderr = (this.#stderr + decoder.decode(chunk, { stream: true })).slice(-STDERR_TAIL_CHARS);
    })().catch(() => undefined);
    void child.exited.then((code) => {
      const last = this.#stderr.trim().split("\n").at(-1)?.trim();
      closed(new Error(`The server stopped (exit code ${code})${last ? `: ${last}` : "."}`));
    });
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (this.#child.exitCode !== null || this.#child.signalCode !== null)
      throw new Error("The server is not running.");
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
    await this.#child.stdin.flush();
  }

  async close(): Promise<void> {
    try {
      this.#child.stdin.end();
    } catch {
      // Already closed.
    }
    if (this.#child.exitCode === null && this.#child.signalCode === null) this.#child.kill();
    await this.#child.exited;
  }

  async #read(deliver: (message: JsonRpcMessage) => void): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of this.#child.stdout) {
        buffer += decoder.decode(chunk, { stream: true });
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          const message = parseMessage(line);
          if (message) deliver(message);
        }
      }
    } catch {
      // The process ended; `exited` reports it.
    }
  }
}

function parseMessage(text: string): JsonRpcMessage | undefined {
  if (!text) return undefined;
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as JsonRpcMessage)
      : undefined;
  } catch {
    // A server must write only MCP messages to stdout; anything else is skipped.
    return undefined;
  }
}

/** The events of a Server-Sent Events body, as their `data` fields joined by line breaks. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end = buffer.search(/\r?\n/); end >= 0; end = buffer.search(/\r?\n/)) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + (buffer[end] === "\r" ? 2 : 1));
      if (line === "") {
        if (data.length > 0) yield data.join("\n");
        data = [];
      } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
  }
  if (data.length > 0) yield data.join("\n");
}

class HttpTransport implements Transport {
  readonly #config: Extract<McpTransportConfig, { kind: "http" }>;
  readonly #deliver: (message: JsonRpcMessage) => void;
  readonly #closed: (reason: Error) => void;
  readonly #abort = new AbortController();
  #session: string | undefined;
  /** Set once the handshake agreed on a version: every later request names it (the spec's MUST). */
  protocolVersion: string | undefined;

  constructor(
    config: Extract<McpTransportConfig, { kind: "http" }>,
    deliver: (message: JsonRpcMessage) => void,
    closed: (reason: Error) => void,
  ) {
    this.#config = config;
    this.#deliver = deliver;
    this.#closed = closed;
  }

  #headers(): Record<string, string> {
    return {
      ...this.#config.headers,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.#session ? { "mcp-session-id": this.#session } : {}),
      ...(this.protocolVersion ? { "mcp-protocol-version": this.protocolVersion } : {}),
    };
  }

  async send(message: JsonRpcMessage, signal?: AbortSignal): Promise<void> {
    const response = await fetch(this.#config.url, {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(message),
      signal: signal ? AbortSignal.any([this.#abort.signal, signal]) : this.#abort.signal,
    });
    const session = response.headers.get("mcp-session-id");
    if (session && message.method === "initialize") this.#session = session;
    if (response.status === 404 && this.#session) {
      // The server ended the session: this client is done, and the next call starts a new one.
      const error = new Error("The server ended the session.");
      this.#closed(error);
      throw error;
    }
    if (!response.ok) {
      const text = (await response.text().catch(() => "")).trim().slice(0, 300);
      throw new Error(`The server answered HTTP ${response.status}${text ? `: ${text}` : "."}`);
    }
    if (response.status === 202 || response.body === null) return;
    const type = response.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream")) {
      // Read in the background: the answer to this request arrives on it, perhaps after other messages.
      void (async () => {
        for await (const data of sseData(response.body as ReadableStream<Uint8Array>)) {
          const parsed = parseMessage(data);
          if (parsed) this.#deliver(parsed);
        }
      })().catch(() => undefined);
      return;
    }
    const text = await response.text();
    if (!text.trim()) return;
    const value = JSON.parse(text) as unknown;
    for (const item of Array.isArray(value) ? value : [value])
      if (typeof item === "object" && item !== null) this.#deliver(item as JsonRpcMessage);
  }

  async close(): Promise<void> {
    const session = this.#session;
    this.#abort.abort();
    if (!session) return;
    // Ends the server's session; a server that does not allow it answers 405, which is fine.
    await fetch(this.#config.url, {
      method: "DELETE",
      headers: { ...this.#config.headers, "mcp-session-id": session },
      signal: AbortSignal.timeout(5_000),
    }).catch(() => undefined);
  }
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export interface McpClientOptions {
  /** The server's name, for messages. */
  name: string;
  /** The client closed by itself: the process exited, the session ended. */
  onClose?: (reason: Error) => void;
  /** The server said its tools changed (`notifications/tools/list_changed`). */
  onToolsChanged?: () => void;
  connectTimeoutMs?: number;
}

/** One connection to one MCP server. */
export class McpClient {
  readonly #name: string;
  readonly #pending = new Map<number, Pending>();
  readonly #options: McpClientOptions;
  #transport!: Transport;
  #next = 1;
  #closed: Error | undefined;
  /** What the server told its clients in the handshake (`InitializeResult.instructions`). */
  instructions: string | undefined;
  protocolVersion: string = MCP_PROTOCOL_VERSIONS[0];
  /** How long the handshake took, for tuning `MCP_CONNECT_TIMEOUT_MS`. */
  connectMs = 0;

  private constructor(options: McpClientOptions) {
    this.#name = options.name;
    this.#options = options;
  }

  /** Starts the transport and goes through the handshake; closes it again when that fails. */
  static async connect(config: McpTransportConfig, options: McpClientOptions): Promise<McpClient> {
    const client = new McpClient(options);
    const deliver = (message: JsonRpcMessage) => client.#receive(message);
    const closed = (reason: Error) => client.#fail(reason);
    client.#transport =
      config.kind === "stdio"
        ? new StdioTransport(config, deliver, closed)
        : new HttpTransport(config, deliver, closed);
    const started = Date.now();
    try {
      const result = (await client.#request(
        "initialize",
        {
          protocolVersion: MCP_PROTOCOL_VERSIONS[0],
          capabilities: {},
          clientInfo: { name: "vidar", version: "1" },
        },
        options.connectTimeoutMs ?? MCP_CONNECT_TIMEOUT_MS,
      )) as { protocolVersion?: unknown; instructions?: unknown };
      const version = typeof result.protocolVersion === "string" ? result.protocolVersion : "";
      if (!(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version))
        throw new Error(`The server speaks MCP version "${version}", which Vidar does not know.`);
      client.protocolVersion = version;
      if (client.#transport instanceof HttpTransport) client.#transport.protocolVersion = version;
      client.instructions = typeof result.instructions === "string" ? result.instructions : undefined;
      await client.#notify("notifications/initialized");
      client.connectMs = Date.now() - started;
      return client;
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  get closed(): boolean {
    return this.#closed !== undefined;
  }

  /** Every tool the server offers, through all pages of `tools/list`. */
  async listTools(): Promise<McpToolInfo[]> {
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    // A server that keeps answering with a cursor cannot hold the session forever.
    for (let page = 0; page < 50; page++) {
      const result = (await this.#request(
        "tools/list",
        cursor === undefined ? {} : { cursor },
        this.#options.connectTimeoutMs ?? MCP_CONNECT_TIMEOUT_MS,
      )) as { tools?: unknown; nextCursor?: unknown };
      for (const tool of Array.isArray(result.tools) ? result.tools : []) {
        const info = toolInfo(tool);
        if (info) tools.push(info);
      }
      cursor =
        typeof result.nextCursor === "string" && result.nextCursor !== "" ? result.nextCursor : undefined;
      if (cursor === undefined) break;
    }
    return tools;
  }

  /** Calls a tool. `signal` stops waiting and tells the server to cancel. */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<McpCallResult> {
    const result = (await this.#request(
      "tools/call",
      { name, arguments: args },
      options.timeoutMs ?? MCP_CALL_TIMEOUT_MS,
      options.signal,
    )) as { isError?: unknown; content?: unknown; structuredContent?: unknown };
    return {
      isError: result.isError === true,
      content: Array.isArray(result.content) ? result.content : [],
      ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
    };
  }

  async close(): Promise<void> {
    this.#fail(new Error(`The connection to ${this.#name} was closed.`), false);
    await this.#transport?.close().catch(() => undefined);
  }

  /** Fails every waiting request; `report` tells the owner of the client (a close it did not ask for). */
  #fail(reason: Error, report = true): void {
    if (this.#closed) return;
    this.#closed = reason;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(reason);
    }
    this.#pending.clear();
    if (report) {
      this.#options.onClose?.(reason);
      void this.#transport?.close().catch(() => undefined);
    }
  }

  #notify(method: string, params?: unknown): Promise<void> {
    return this.#transport.send({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  #request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    if (this.#closed) return Promise.reject(this.#closed);
    if (signal?.aborted) return Promise.reject(new Error("Stopped."));
    const id = this.#next++;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const settle = () => {
      this.#pending.delete(id);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      const pending = this.#pending.get(id);
      if (!pending) return;
      clearTimeout(pending.timer);
      settle();
      // The server may stop the work; the answer, if it still comes, is dropped.
      void this.#notify("notifications/cancelled", { requestId: id, reason: "The user stopped it." }).catch(
        () => undefined,
      );
      reject(new Error("Stopped."));
    };
    const timer = setTimeout(() => {
      settle();
      void this.#notify("notifications/cancelled", { requestId: id, reason: "Timed out." }).catch(
        () => undefined,
      );
      reject(new Error(`${this.#name} did not answer ${method} within ${Math.round(timeoutMs / 1000)} s.`));
    }, timeoutMs);
    this.#pending.set(id, {
      resolve: (value) => {
        settle();
        resolve(value);
      },
      reject: (error) => {
        settle();
        reject(error);
      },
      timer,
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    this.#transport.send({ jsonrpc: "2.0", id, method, params }, signal).catch((error: unknown) => {
      const pending = this.#pending.get(id);
      if (!pending) return;
      clearTimeout(pending.timer);
      pending.reject(error instanceof Error ? error : new Error(String(error)));
    });
    return promise;
  }

  #receive(message: JsonRpcMessage): void {
    if (message.method !== undefined) {
      if (message.id === undefined || message.id === null) {
        if (message.method === "notifications/tools/list_changed") this.#options.onToolsChanged?.();
        return;
      }
      // A request from the server: Vidar answers `ping` and declines the rest (it declared no capabilities).
      const reply: JsonRpcMessage =
        message.method === "ping"
          ? { jsonrpc: "2.0", id: message.id, result: {} }
          : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } };
      void this.#transport.send(reply).catch(() => undefined);
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    if (message.error)
      pending.reject(new Error(message.error.message || `${this.#name} refused the request.`));
    else pending.resolve(message.result ?? {});
  }
}

/** A `tools/list` entry as Vidar keeps it; undefined when it has no usable name. */
function toolInfo(value: unknown): McpToolInfo | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const tool = value as {
    name?: unknown;
    title?: unknown;
    description?: unknown;
    inputSchema?: unknown;
    annotations?: { readOnlyHint?: unknown; title?: unknown };
  };
  if (typeof tool.name !== "string" || tool.name === "") return undefined;
  const schema =
    typeof tool.inputSchema === "object" && tool.inputSchema !== null && !Array.isArray(tool.inputSchema)
      ? (tool.inputSchema as Record<string, unknown>)
      : { type: "object" };
  const title =
    typeof tool.title === "string"
      ? tool.title
      : typeof tool.annotations?.title === "string"
        ? tool.annotations.title
        : undefined;
  return {
    name: tool.name,
    ...(title ? { title } : {}),
    ...(typeof tool.description === "string" ? { description: tool.description } : {}),
    inputSchema: schema,
    ...(tool.annotations?.readOnlyHint === true ? { readOnlyHint: true } : {}),
  };
}
