/**
 * Vidar as an MCP server (ADR 0067): Vidar's own tools (the boards, the other agents, the memory, Jira, a
 * bot's cards) for an agent that runs in another engine. Claude Code, omp or any MCP client reaches them over
 * Streamable HTTP on the service's loopback address:
 *
 * - `/mcp`: an agent outside Vidar. It gets the boards, the memory and Jira, and reads the other agents; it
 *   cannot write to them, since they would have nobody to answer.
 * - `/mcp/as/<name>`: the agent `<name>` names: a bot by its handle (its device as the device tools' home, its
 *   cards, lessons and goal, and it writes to other agents in its own name), or a run as `run:<id>`.
 *
 * The server keeps no session: every POST carries one JSON-RPC message and is answered by itself. A tool call
 * may take minutes (a board that answers late, an agent asked to answer), so its answer goes out as a
 * Server-Sent Events stream with a comment line now and then; a client that does not accept a stream gets
 * plain JSON. Server-to-client requests and the GET stream are not offered.
 *
 * The endpoint only speaks the protocol. What a caller may do is decided by the tools themselves
 * (`servedTools` in the harness) and by who the address names (`McpEndpointDeps.session`).
 */
import type { ServedTools } from "@vidar/harness";
import { MCP_PROTOCOL_VERSIONS } from "./mcp-client.ts";

export const MCP_PATH = "/mcp";
const AS_PREFIX = `${MCP_PATH}/as/`;
/** How often a waiting tool call's stream gets a comment line, so the caller's HTTP client keeps waiting. */
export const MCP_KEEPALIVE_MS = 15_000;

const PARSE_ERROR = -32_700;
const INVALID_REQUEST = -32_600;
const METHOD_NOT_FOUND = -32_601;
const INVALID_PARAMS = -32_602;

/** What one caller gets. */
export interface McpSession {
  served: ServedTools;
  /** The folder the caller's tools work from: a bot's own folder, a run's, else home. */
  root: string;
  /** Who the caller is and what it works on (a bot's job, its device), told at the handshake before the rules. */
  context?: string;
}

export interface McpEndpointDeps {
  /** Vidar's version, as the handshake names the server. */
  version: string;
  /**
   * The session of the agent `as` names; of an agent outside Vidar when `as` is undefined. Undefined when
   * nobody is called that.
   */
  session(as: string | undefined): McpSession | undefined;
  keepaliveMs?: number;
}

interface RpcRequest {
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

type RpcResponse =
  | { jsonrpc: "2.0"; id: unknown; result: unknown }
  | { jsonrpc: "2.0"; id: unknown; error: { code: number; message: string } };

const failure = (id: unknown, code: number, message: string): RpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export class McpEndpoint {
  readonly #deps: McpEndpointDeps;

  constructor(deps: McpEndpointDeps) {
    this.#deps = deps;
  }

  /** Whether `pathname` is one of the server's addresses. */
  handles(pathname: string): boolean {
    return pathname === MCP_PATH || pathname.startsWith(AS_PREFIX);
  }

  async handle(request: Request, pathname: string): Promise<Response> {
    if (request.method !== "POST")
      return new Response("Vidar's MCP server answers POST only.", {
        status: 405,
        headers: { allow: "POST" },
      });
    let as: string | undefined;
    if (pathname !== MCP_PATH) {
      try {
        as = decodeURIComponent(pathname.slice(AS_PREFIX.length));
      } catch {
        as = "";
      }
    }
    const session = as === "" ? undefined : this.#deps.session(as);
    if (!session)
      return json(failure(null, INVALID_REQUEST, `No agent of Vidar's is called "${as ?? ""}".`), 404);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json(failure(null, PARSE_ERROR, "The request body is not JSON."), 400);
    }
    if (Array.isArray(body)) {
      // A batch (MCP before 2025-06-18): answered together, as plain JSON.
      const answers: RpcResponse[] = [];
      for (const item of body) {
        const answer = await this.#answer(record(item), session, request.signal);
        if (answer) answers.push(answer);
      }
      return answers.length > 0 ? json(answers) : new Response(null, { status: 202 });
    }
    const message = record(body);
    const streams =
      message?.method === "tools/call" &&
      message.id !== undefined &&
      (request.headers.get("accept") ?? "").includes("text/event-stream");
    if (streams) return this.#stream(message, session, request.signal);
    const answer = await this.#answer(message, session, request.signal);
    return answer ? json(answer) : new Response(null, { status: 202 });
  }

  /** A tool call's answer as an event stream: comment lines while it works, then the one message. */
  #stream(message: RpcRequest, session: McpSession, signal: AbortSignal): Response {
    const encoder = new TextEncoder();
    const gone = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        timer = setInterval(
          () => controller.enqueue(encoder.encode(": working\n\n")),
          this.#deps.keepaliveMs ?? MCP_KEEPALIVE_MS,
        );
        void this.#answer(message, session, AbortSignal.any([signal, gone.signal])).then((answer) => {
          clearInterval(timer);
          if (gone.signal.aborted) return;
          controller.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify(answer)}\n\n`));
          controller.close();
        });
      },
      // The caller went away: the call ends early where it can.
      cancel: () => {
        clearInterval(timer);
        gone.abort();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  }

  /** The answer to one message; undefined for one that takes none (a notification, a response). */
  async #answer(
    message: RpcRequest | undefined,
    session: McpSession,
    signal: AbortSignal,
  ): Promise<RpcResponse | undefined> {
    if (!message || typeof message.method !== "string")
      return message && "id" in message && !("result" in message) && !("error" in message)
        ? failure(message.id ?? null, INVALID_REQUEST, "A request needs a method.")
        : message
          ? undefined
          : failure(null, INVALID_REQUEST, "A message is a JSON object.");
    if (message.id === undefined || message.id === null) return undefined;
    const { id, method } = message;
    const params = record(message.params) ?? {};
    const result = (value: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result: value });
    if (method === "ping") return result({});
    if (method === "initialize") {
      const asked = params.protocolVersion;
      const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked as string)
        ? asked
        : MCP_PROTOCOL_VERSIONS[0];
      const instructions = [
        "Vidar's own tools: the user's ESP boards, their other agents, the shared memory and Jira.",
        ...(session.context ? [session.context] : []),
        ...session.served.rules,
      ].join("\n");
      return result({
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "vidar", version: this.#deps.version },
        instructions,
      });
    }
    if (method === "tools/list")
      return result({
        tools: session.served.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.parameters,
        })),
      });
    if (method === "tools/call") {
      const tool = session.served.tools.find((candidate) => candidate.name === params.name);
      if (!tool) return failure(id, INVALID_PARAMS, `Unknown tool: ${String(params.name)}`);
      const args = params.arguments === undefined ? {} : record(params.arguments);
      if (!args) return failure(id, INVALID_PARAMS, "A tool's arguments are a JSON object.");
      const outcome = await tool.call(args, { root: session.root, signal });
      return result({
        content: [
          { type: "text", text: outcome.output },
          ...(outcome.images ?? []).map((image) => ({ type: "image", ...image })),
        ],
        isError: !outcome.ok,
      });
    }
    return failure(id, METHOD_NOT_FOUND, `Vidar's MCP server has no method "${method}".`);
  }
}
