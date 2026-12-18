import { afterEach, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunHandle } from "@vidar/engines";
import type { Account, AssistantMessage, CallRequest, Llm, ToolResultMessage } from "@vidar/llm";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import type { ApprovalMode, RunEvent } from "@vidar/protocol";
import { createVidarEngine } from "./engine.ts";
import { NO_GATES } from "./gates.ts";
import {
  type McpAccess,
  type McpCallResult,
  type McpServerTools,
  mcpGroups,
  mcpOutcome,
  mcpSlug,
  mcpTier,
  mcpToolName,
} from "./mcp.ts";

const account: Account = {
  id: "acc-1",
  provider: "faux",
  label: "Key",
  kind: "api_key",
  order: 0,
  createdAt: "2026-12-18T00:00:00.000Z",
};

function fakeLlm(steps: AssistantMessage[]) {
  const requests: CallRequest[] = [];
  const unsupported = (): never => {
    throw new Error("not used");
  };
  const llm: Llm = {
    providers: () => [],
    accounts: () => [account],
    models: async () => [],
    addApiKey: unsupported,
    addLocal: unsupported,
    login: unsupported,
    remove: unsupported,
    reorder: unsupported,
    rename: unsupported,
    setRotation: unsupported,
    rotation: () => "failover",
    setFallbackModel: unsupported,
    fallbackModel: () => undefined,
    price: () => undefined,
    call(request) {
      requests.push(request);
      const step = steps.shift();
      const result = step ? Promise.resolve(step) : Promise.reject(new Error("no scripted response left"));
      return { events: (async function* () {})(), result: () => result, account: () => account };
    },
  };
  return { llm, requests };
}

const SEARCH = {
  name: "search_issues",
  description: "Search issues.",
  inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
  readOnlyHint: true,
};
const CREATE = {
  name: "create_issue",
  description: "Create an issue.",
  inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
};

function server(trust: McpServerTools["trust"]): McpServerTools {
  return {
    id: "own-1",
    name: "Tracker",
    trust,
    tools: [SEARCH, CREATE],
    instructions: "Issues of the team.",
  };
}

function fakeAccess(servers: McpServerTools[], answer: (tool: string) => Promise<McpCallResult>) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const access: McpAccess = {
    servers: () => servers,
    async call(_serverId, tool, args) {
      calls.push({ tool, args });
      return answer(tool);
    },
  };
  return { access, calls };
}

let folder: string;
const handles: RunHandle[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.stop();
  if (folder) await rm(folder, { recursive: true, force: true });
});

async function start(steps: AssistantMessage[], mcp: McpAccess, approvals: ApprovalMode = "always-ask") {
  folder = await realpath(await mkdtemp(join(tmpdir(), "vidar-mcp-")));
  const { llm, requests } = fakeLlm(steps);
  const events: RunEvent[] = [];
  const waiters: { match: (event: RunEvent) => boolean; resolve: (event: RunEvent) => void }[] = [];
  const handle = createVidarEngine(llm, () => ({
    mcp,
    gates: () => NO_GATES,
    controls: { approvals },
  })).start(
    { runId: "run-1", cwd: folder, prompt: "Look at the tracker", model: "faux/faux-1" },
    {
      emit(event) {
        events.push(event);
        for (const waiter of [...waiters])
          if (waiter.match(event)) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(event);
          }
      },
      raw() {},
    },
  );
  handles.push(handle);
  const next = (match: (event: RunEvent) => boolean) => {
    const seen = events.find(match);
    if (seen) return Promise.resolve(seen);
    const { promise, resolve } = Promise.withResolvers<RunEvent>();
    waiters.push({ match, resolve });
    return promise;
  };
  return { handle, events, requests, next };
}

const idle = (event: RunEvent) => event.kind === "status" && event.status === "idle";
const lastResult = (request: CallRequest | undefined): string => {
  const result = request?.context.messages.findLast(
    (message): message is ToolResultMessage => message.role === "toolResult",
  );
  return result?.content.map((block) => (block.type === "text" ? block.text : "")).join("") ?? "";
};

test("names fit providers' rules and stay unique", () => {
  expect(mcpSlug("GitHub (work)")).toBe("github_work");
  expect(mcpToolName("github", "create_issue")).toBe("mcp_github_create_issue");
  const long = mcpToolName("a_rather_long_server_name", "x".repeat(80));
  expect(long.length).toBeLessThanOrEqual(64);
  expect(long).toMatch(/^[A-Za-z0-9_-]+$/);
  const groups = mcpGroups(fakeAccess([], async () => ({ isError: false, content: [] })).access, [
    { ...server("ask"), id: "a" },
    { ...server("ask"), id: "b" },
  ]);
  expect(groups.map((group) => group.name)).toEqual(["mcp_tracker", "mcp_tracker_2"]);
});

test("a server's own read-only claim lowers a tier only when the owner trusts its hints", () => {
  expect(mcpTier("ask", SEARCH)).toBe("exec");
  expect(mcpTier("hints", SEARCH)).toBe("read");
  expect(mcpTier("hints", CREATE)).toBe("exec");
  expect(mcpTier("read", CREATE)).toBe("read");
});

test("results keep text, show pictures and name what cannot be shown", () => {
  const outcome = mcpOutcome({
    isError: false,
    content: [
      { type: "text", text: "two issues" },
      { type: "image", data: "aGk=", mimeType: "image/png" },
      { type: "audio", data: "x", mimeType: "audio/wav" },
    ],
  });
  expect(outcome.ok).toBe(true);
  expect(outcome.output).toBe("two issues\n[image: image/png]\n[audio (audio/wav): not shown]");
  expect(outcome.images).toEqual([{ data: "aGk=", mimeType: "image/png" }]);
  expect(mcpOutcome({ isError: false, content: [], structuredContent: { n: 2 } }).output).toContain('"n": 2');
  expect(mcpOutcome({ isError: true, content: [{ type: "text", text: "no" }] }).ok).toBe(false);
});

test("a server's tools stay out of the tool list and are reached through load_tools and call_tool", async () => {
  const { access, calls } = fakeAccess([server("read")], async () => ({
    isError: false,
    content: [{ type: "text", text: "ABC-1 Broken login" }],
  }));
  const { requests, next } = await start(
    [
      scriptedAnswer(toolCallBlock("load_tools", { group: "mcp_tracker" }, { id: "l1" })),
      scriptedAnswer(
        toolCallBlock(
          "call_tool",
          { tool: "mcp_tracker_search_issues", arguments: { q: "login" } },
          { id: "c1" },
        ),
      ),
      scriptedAnswer("Found ABC-1."),
    ],
    access,
  );
  await next(idle);
  const tools = requests[0]?.context.tools?.map((tool) => tool.name) ?? [];
  expect(tools).toContain("load_tools");
  expect(tools.some((name) => name.startsWith("mcp_"))).toBe(false);
  // The tool list is the same at every call: the prompt cache holds.
  expect(requests.map((request) => request.context.tools?.map((tool) => tool.name))).toEqual(
    requests.map(() => tools),
  );
  expect(lastResult(requests[1])).toContain("## mcp_tracker_search_issues");
  expect(lastResult(requests[1])).toContain("Issues of the team.");
  expect(calls).toEqual([{ tool: "search_issues", args: { q: "login" } }]);
  expect(lastResult(requests[2])).toBe("ABC-1 Broken login");
});

test("a tool waits for the user unless the owner trusts the server, whatever the server claims", async () => {
  const { access, calls } = fakeAccess([server("ask")], async () => ({
    isError: false,
    content: [{ type: "text", text: "ok" }],
  }));
  const { handle, events, next } = await start(
    [
      scriptedAnswer(
        toolCallBlock(
          "call_tool",
          { tool: "mcp_tracker_search_issues", arguments: { q: "x" } },
          { id: "c1" },
        ),
      ),
      scriptedAnswer("Done."),
    ],
    access,
    "write",
  );
  const approval = await next((event) => event.kind === "approval");
  expect(approval).toMatchObject({
    tool: "mcp_tracker_search_issues",
    summary: 'Tracker › search_issues {"q":"x"}',
  });
  expect(calls).toEqual([]);
  handle.answer("c1", { allow: false });
  await next(idle);
  expect(calls).toEqual([]);
  expect(events.some((event) => event.kind === "tool_result" && !event.ok)).toBe(true);
});

test("a server that fails gives a failed result and the turn goes on", async () => {
  const { access } = fakeAccess([server("read")], async () => {
    throw new Error("The server stopped (exit code 1).");
  });
  const { requests, next } = await start(
    [
      scriptedAnswer(
        toolCallBlock(
          "call_tool",
          { tool: "mcp_tracker_create_issue", arguments: { title: "t" } },
          { id: "c1" },
        ),
      ),
      scriptedAnswer("The tracker is down."),
    ],
    access,
  );
  await next(idle);
  expect(lastResult(requests[1])).toBe('The MCP server "Tracker" failed: The server stopped (exit code 1).');
});

test("servers that cannot be listed leave the session as it was", async () => {
  const access: McpAccess = {
    servers: () => {
      throw new Error("broken store");
    },
    call: async () => ({ isError: false, content: [] }),
  };
  const { requests, next } = await start([scriptedAnswer("Hello.")], access);
  await next(idle);
  expect(requests[0]?.context.tools?.some((tool) => tool.name === "load_tools")).toBe(false);
});
