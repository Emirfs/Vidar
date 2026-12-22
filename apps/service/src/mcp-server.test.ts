import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServedTool } from "@vidar/harness";
import type { AssistantMessage, CallRequest } from "@vidar/llm";
import { OWNER_USER_ID } from "@vidar/protocol";
import { openDatabase } from "./db.ts";
import { McpClient } from "./mcp-client.ts";
import { McpEndpoint, type McpSession } from "./mcp-server.ts";
import { connect, hello, startTestService } from "./testing.ts";

const closing: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

const http = (url: string) => ({ kind: "http" as const, url, headers: {} });

/** An endpoint over `sessions` (by the name the address gives, "" for an outside agent) on a port of its own. */
function serve(sessions: Record<string, McpSession>, keepaliveMs?: number): string {
  const endpoint = new McpEndpoint({
    version: "1.2.3",
    session: (as) => sessions[as ?? ""],
    ...(keepaliveMs === undefined ? {} : { keepaliveMs }),
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => endpoint.handle(request, new URL(request.url).pathname),
  });
  closing.push(() => server.stop(true));
  return `http://127.0.0.1:${server.port}`;
}

const tool = (name: string, call: ServedTool["call"]): ServedTool => ({
  name,
  description: `The ${name} tool.`,
  parameters: { type: "object", properties: { text: { type: "string" } } },
  call,
});

test("a client shakes hands, lists the caller's tools and calls them; a failed call is an error result", async () => {
  const calls: unknown[] = [];
  const base = serve({
    "": {
      root: "/home/me",
      served: {
        rules: ["- device_status reads a board."],
        tools: [
          tool("echo", async (args, context) => {
            calls.push({ args, root: context.root });
            return { ok: true, output: `said ${String(args.text)}` };
          }),
          tool("broken", async () => ({ ok: false, output: "The board is offline." })),
          tool("photo", async () => ({
            ok: true,
            output: "Saved.",
            images: [{ data: "aGk=", mimeType: "image/jpeg" }],
          })),
        ],
      },
    },
    reviewer: {
      root: "/bots/reviewer",
      context: "You are @reviewer.",
      served: { rules: [], tools: [tool("card", async () => ({ ok: true, output: "Moved." }))] },
    },
  });
  const client = await McpClient.connect(http(`${base}/mcp`), { name: "vidar" });
  closing.push(() => client.close());
  expect(client.instructions).toContain("Vidar's own tools");
  expect(client.instructions).toContain("- device_status reads a board.");
  expect((await client.listTools()).map((t) => t.name)).toEqual(["echo", "broken", "photo"]);

  expect(await client.callTool("echo", { text: "hi" })).toEqual({
    isError: false,
    content: [{ type: "text", text: "said hi" }],
  });
  expect(calls).toEqual([{ args: { text: "hi" }, root: "/home/me" }]);
  expect(await client.callTool("broken", {})).toEqual({
    isError: true,
    content: [{ type: "text", text: "The board is offline." }],
  });
  expect((await client.callTool("photo", {})).content).toEqual([
    { type: "text", text: "Saved." },
    { type: "image", data: "aGk=", mimeType: "image/jpeg" },
  ]);
  await expect(client.callTool("card", {})).rejects.toThrow("Unknown tool: card");

  // The address names the caller: a bot gets its own tools and is told who it is.
  const bot = await McpClient.connect(http(`${base}/mcp/as/reviewer`), { name: "vidar" });
  closing.push(() => bot.close());
  expect(bot.instructions).toContain("You are @reviewer.");
  expect((await bot.listTools()).map((t) => t.name)).toEqual(["card"]);
  await expect(McpClient.connect(http(`${base}/mcp/as/nobody`), { name: "vidar" })).rejects.toThrow(
    "HTTP 404",
  );
});

test("a call that takes long keeps its stream alive until the answer; a client without streams gets JSON", async () => {
  const slow = Promise.withResolvers<void>();
  const base = serve(
    {
      "": {
        root: "/",
        served: {
          rules: [],
          tools: [
            tool("wait", async () => {
              await slow.promise;
              return { ok: true, output: "The agent answered." };
            }),
          ],
        },
      },
    },
    5,
  );
  const call = { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "wait" } };
  const post = (accept: string) =>
    fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept },
      body: JSON.stringify(call),
    });

  const streamed = await post("application/json, text/event-stream");
  expect(streamed.headers.get("content-type")).toBe("text/event-stream");
  const reader = (streamed.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  // The headers and a first comment line arrive while the tool still works.
  let text = decoder.decode((await reader.read()).value);
  expect(text).toStartWith(": working\n\n");
  slow.resolve();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
    text += decoder.decode(chunk.value);
  const data = text.split("\n").find((line) => line.startsWith("data: "));
  expect(JSON.parse((data as string).slice("data: ".length))).toEqual({
    jsonrpc: "2.0",
    id: 7,
    result: { content: [{ type: "text", text: "The agent answered." }], isError: false },
  });

  const plain = await post("application/json");
  expect(plain.headers.get("content-type")).toBe("application/json");
  expect(await plain.json()).toMatchObject({ id: 7, result: { isError: false } });
});

test("what is not a request is answered as the protocol says", async () => {
  const base = serve({ "": { root: "/", served: { rules: [], tools: [] } } });
  const post = (body: string) =>
    fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body });
  expect((await fetch(`${base}/mcp`)).status).toBe(405);
  expect((await post("{not json")).status).toBe(400);
  // A notification takes no answer.
  expect((await post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).status).toBe(
    202,
  );
  expect(
    await (await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/list" }))).json(),
  ).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32601, message: 'Vidar\'s MCP server has no method "resources/list".' },
  });
  // A version the server does not know is answered with its newest.
  const hand = await post(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    }),
  );
  expect(await hand.json()).toMatchObject({
    result: { protocolVersion: "2025-11-25", serverInfo: { name: "vidar", version: "1.2.3" } },
  });
});

test("the service serves Vidar's own tools: an outside agent shares the memory and reads the agents, a bot writes as itself, a web page is refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vidar-mcp-server-"));
  const db = openDatabase(":memory:");
  const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };
  const { service } = startTestService(db, dir, model);
  closing.push(async () => {
    await service.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${service.port}`;

  const outside = await McpClient.connect(http(`${base}/mcp`), { name: "vidar" });
  closing.push(() => outside.close());
  const names = (await outside.listTools()).map((t) => t.name);
  expect(names).toEqual(
    expect.arrayContaining([
      "device_list",
      "device_command",
      "protocol_card",
      "agent_list",
      "agent_read",
      "memory",
    ]),
  );
  // Nobody could answer an agent outside Vidar, and it is no bot.
  expect(names).not.toContain("agent_send");
  expect(names).not.toContain("card");

  // The memory is the one Vidar's own agents use.
  const kept = await outside.callTool("memory", {
    action: "retain",
    text: "The Daikin P1/P2 bus idles at 16 V.",
    title: "Daikin bus idle level",
  });
  expect(kept.isError).toBe(false);
  expect(db.listMemory(OWNER_USER_ID, "").map((card) => card.text)).toEqual([
    "The Daikin P1/P2 bus idles at 16 V.",
  ]);
  const recalled = await outside.callTool("memory", { action: "recall", query: "Daikin bus" });
  expect(JSON.stringify(recalled.content)).toContain("Daikin bus idle level");
  // A call with arguments the tool refuses comes back as an error result the model can read.
  expect(await outside.callTool("memory", { action: "retain" })).toMatchObject({ isError: true });

  const ui = await connect(service.port);
  ui.send(hello);
  await ui.request({
    type: "bot_create",
    bot: {
      name: "Reviewer",
      handle: "reviewer",
      role: "custom",
      job: "Review the firmware pull requests.",
      instructions: "",
      model: "fake/echo-1",
    },
  });
  ui.close();
  const bot = await McpClient.connect(http(`${base}/mcp/as/reviewer`), { name: "vidar" });
  closing.push(() => bot.close());
  expect(bot.instructions).toContain("Review the firmware pull requests.");
  expect((await bot.listTools()).map((t) => t.name)).toEqual(
    expect.arrayContaining(["agent_send", "card", "lesson", "bot_goal", "device_list", "memory"]),
  );
  // The bot is listed to the outside agent, and not to itself.
  expect(JSON.stringify((await outside.callTool("agent_list", {})).content)).toContain("reviewer");
  expect(JSON.stringify((await bot.callTool("agent_list", {})).content)).not.toContain("reviewer");

  const page = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://example.com" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  expect(page.status).toBe(403);
});
