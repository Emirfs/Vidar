import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memorySecretStore } from "@vidar/llm";
import { McpClient, mcpEnvironment } from "./mcp-client.ts";
import { expandVariables, McpServers } from "./mcp-servers.ts";

/**
 * A fake MCP server over stdio: it lists two tools, echoes the arguments and the environment variable the
 * test names, never answers `slow`, and exits on `crash`.
 */
const STDIO_SERVER = `
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.method === "initialize")
      write({ id: message.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake" }, instructions: "A fake server." } });
    else if (message.method === "tools/list" && !message.params?.cursor)
      write({ id: message.id, result: { tools: [{ name: "echo", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }], nextCursor: "2" } });
    else if (message.method === "tools/list")
      write({ id: message.id, result: { tools: [{ name: "crash", inputSchema: { type: "object" } }, { name: "slow", inputSchema: { type: "object" } }] } });
    else if (message.method === "tools/call") {
      const { name, arguments: args } = message.params;
      if (name === "crash") process.exit(3);
      if (name === "slow") continue;
      write({ id: message.id, result: { content: [{ type: "text", text: JSON.stringify({ args, env: process.env[args.env ?? "NONE"] ?? null }) }] } });
    }
  }
});
`;

let dir: string;
let script: string;
const clients: McpClient[] = [];
const managers: McpServers[] = [];
let http: ReturnType<typeof Bun.serve> | undefined;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "vidar-mcp-")));
  script = join(dir, "server.js");
  await writeFile(script, STDIO_SERVER);
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const manager of managers.splice(0)) await manager.stop();
  http?.stop(true);
  http = undefined;
  await rm(dir, { recursive: true, force: true });
});

const stdio = (env: Record<string, string> = {}) =>
  ({ kind: "stdio", command: process.execPath, args: [script], env: mcpEnvironment(env), cwd: dir }) as const;

function memoryStore() {
  const values = new Map<string, unknown>();
  return {
    getUiValue: (key: string) => values.get(key),
    setUiValue: (key: string, value: unknown) => void values.set(key, structuredClone(value)),
  };
}

test("stdio: the handshake, every page of tools/list, and a call", async () => {
  const client = await McpClient.connect(stdio({ GREETING: "hi" }), { name: "fake" });
  clients.push(client);
  expect(client.protocolVersion).toBe("2025-06-18");
  expect(client.instructions).toBe("A fake server.");
  const tools = await client.listTools();
  expect(tools.map((tool) => tool.name)).toEqual(["echo", "crash", "slow"]);
  expect(tools[0]?.readOnlyHint).toBe(true);
  const result = await client.callTool("echo", { a: 1, env: "GREETING" });
  expect(result.isError).toBe(false);
  expect(JSON.parse(result.content[0]?.text ?? "")).toEqual({ args: { a: 1, env: "GREETING" }, env: "hi" });
});

test("stdio: a server that exits fails the call, and one that does not answer times out", async () => {
  const client = await McpClient.connect(stdio(), { name: "fake" });
  clients.push(client);
  await expect(client.callTool("slow", {}, { timeoutMs: 200 })).rejects.toThrow(
    "did not answer tools/call within",
  );
  const stopped = new AbortController();
  const waiting = client.callTool("slow", {}, { signal: stopped.signal });
  stopped.abort();
  await expect(waiting).rejects.toThrow("Stopped.");
  await expect(client.callTool("crash", {})).rejects.toThrow("exit code 3");
  expect(client.closed).toBe(true);
});

test("a stdio server does not inherit the service's secrets", () => {
  const env = mcpEnvironment(
    { OWN_TOKEN: "mine" },
    { PATH: "/bin", OPENAI_API_KEY: "sk", GITHUB_TOKEN: "gh", APPDATA: "x" },
  );
  expect(env).toEqual({ PATH: "/bin", APPDATA: "x", OWN_TOKEN: "mine" });
});

test("streamable HTTP: a session id, the protocol version header, JSON and SSE answers", async () => {
  const seen: { session: string | null; version: string | null; auth: string | null }[] = [];
  http = Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 200 });
      const message = (await request.json()) as { id?: number; method: string; params?: { name?: string } };
      seen.push({
        session: request.headers.get("mcp-session-id"),
        version: request.headers.get("mcp-protocol-version"),
        auth: request.headers.get("authorization"),
      });
      if (message.id === undefined) return new Response(null, { status: 202 });
      if (message.method === "initialize")
        return Response.json(
          { jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25", capabilities: {} } },
          { headers: { "mcp-session-id": "s-1" } },
        );
      if (message.method === "tools/list")
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: { tools: [{ name: "now", inputSchema: { type: "object" } }] },
        });
      // A call answers on an SSE stream, after a notification the client must skip.
      const body = [
        `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}\n\n`,
        `id: 1\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "noon" }] } })}\n\n`,
      ].join("");
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const client = await McpClient.connect(
    { kind: "http", url: `http://127.0.0.1:${http.port}/mcp`, headers: { authorization: "Bearer t" } },
    { name: "web" },
  );
  clients.push(client);
  expect((await client.listTools()).map((tool) => tool.name)).toEqual(["now"]);
  expect((await client.callTool("now", {})).content[0]?.text).toBe("noon");
  expect(seen[0]).toEqual({ session: null, version: null, auth: "Bearer t" });
  expect(seen.slice(1).every((entry) => entry.session === "s-1" && entry.version === "2025-11-25")).toBe(
    true,
  );
});

test("the owner's server keeps its secrets in the credential store and offers its tools", async () => {
  const db = memoryStore();
  const secrets = memorySecretStore();
  const manager = new McpServers({ db, secrets, onChange: () => undefined, log: () => undefined });
  managers.push(manager);
  const id = await manager.set({
    name: "Fake",
    transport: "stdio",
    command: process.execPath,
    args: [script],
    env: { FAKE_TOKEN: "s3cret" },
    trust: "hints",
    enabled: true,
  });
  await manager.check(id);
  expect(JSON.stringify(db.getUiValue("mcp_servers"))).not.toContain("s3cret");
  expect([...secrets.entries().values()]).toEqual(["s3cret"]);
  const [server] = manager.servers(dir);
  expect(server).toMatchObject({ name: "Fake", trust: "hints", instructions: "A fake server." });
  expect(server?.tools.map((tool) => tool.name)).toEqual(["echo", "crash", "slow"]);
  const result = await manager.call(id, "echo", { env: "FAKE_TOKEN" }, new AbortController().signal);
  expect(JSON.parse(result.content[0]?.text ?? "").env).toBe("s3cret");
  // A crash fails that call; the next call starts the server again.
  await expect(manager.call(id, "crash", {}, new AbortController().signal)).rejects.toThrow("exit code 3");
  expect((await manager.call(id, "echo", {}, new AbortController().signal)).isError).toBe(false);
  await manager.remove(id);
  expect(secrets.entries().size).toBe(0);
  expect(manager.servers(dir)).toEqual([]);
});

test("a project's .mcp.json waits for the owner, and a changed definition waits again", async () => {
  const project = join(dir, "repo");
  await Bun.write(join(project, ".git", "HEAD"), "ref: refs/heads/main\n");
  const definition = (extra: string[]) =>
    JSON.stringify({ mcpServers: { fake: { command: process.execPath, args: [script, ...extra] } } });
  await Bun.write(join(project, ".mcp.json"), definition([]));
  const manager = new McpServers({
    db: memoryStore(),
    secrets: memorySecretStore(),
    onChange: () => undefined,
    log: () => undefined,
  });
  managers.push(manager);

  // Opening the folder lists the server and starts nothing.
  expect(manager.servers(project)).toEqual([]);
  const [pending] = manager.views();
  expect(pending).toMatchObject({ origin: "project", folder: project, state: "pending", tools: [] });
  const id = pending?.id ?? "";
  await expect(manager.call(id, "echo", {}, new AbortController().signal)).rejects.toThrow(
    "waits for the user's approval",
  );

  await manager.approve(id, true, "ask");
  await manager.check(id);
  expect(manager.servers(project).map((server) => server.name)).toEqual(["fake"]);
  expect(manager.views()[0]?.state).toBe("ready");

  // The file changes: the approval was for the old definition.
  await Bun.write(join(project, ".mcp.json"), definition(["--more"]));
  expect(manager.servers(project)).toEqual([]);
  expect(manager.views()[0]?.state).toBe("pending");
  await expect(manager.call(id, "echo", {}, new AbortController().signal)).rejects.toThrow(
    "waits for the user's approval",
  );
});

test("${VAR} in a project's file reads the environment", () => {
  expect(expandVariables("Bearer ${TOKEN}", { TOKEN: "t" })).toBe("Bearer t");
  expect(expandVariables("${MISSING:-none}", {})).toBe("none");
});
