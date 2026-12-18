/**
 * MCP servers whose tools Vidar's agent may use (ADR 0051). The owner adds servers in Settings › Agent; a
 * project's `.mcp.json` only proposes servers, which wait for the owner's approval. Secret values (the
 * environment of a stdio server, the headers of an HTTP one) are written to the OS credential store and
 * never come back: views carry their names only.
 */
import { z } from "zod";
import { request } from "./request.ts";

/**
 * How far the owner trusts a server's tools: `ask` every call is a command that asks outside yolo; `hints`
 * the tools the server marks read-only run unasked; `read` every tool runs unasked.
 */
export const McpTrust = z.enum(["ask", "hints", "read"]);
export type McpTrust = z.infer<typeof McpTrust>;

export const McpServerView = z.object({
  id: z.string(),
  name: z.string(),
  /** `owner`: added in Settings; `project`: proposed by a folder's `.mcp.json`. */
  origin: z.enum(["owner", "project"]),
  /** The folder whose `.mcp.json` names it (project servers). */
  folder: z.string().optional(),
  transport: z.enum(["stdio", "http"]),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().optional(),
  /** Names of its environment variables (stdio) and headers (HTTP); their values stay in the credential store. */
  envKeys: z.array(z.string()),
  headerKeys: z.array(z.string()),
  trust: McpTrust,
  enabled: z.boolean(),
  /**
   * `pending`: a project's server waiting for the owner; `off`: turned off; `ready`: its tools were listed;
   * `failed`: the last connection failed (`error` says why); `unknown`: not connected yet.
   */
  state: z.enum(["pending", "off", "ready", "failed", "unknown"]),
  error: z.string().optional(),
  tools: z.array(z.object({ name: z.string(), readOnly: z.boolean().optional() })),
  checkedAt: z.iso.datetime().optional(),
});
export type McpServerView = z.infer<typeof McpServerView>;

const SecretValues = z.record(z.string().min(1).max(200), z.string().max(8_000).nullable());

/**
 * Adds a server (no `serverId`) or changes the owner's own. `env` and `headers`: a value sets that secret,
 * `null` removes it, a name left out keeps it. Owner only, from the computer's own app only.
 */
export const McpServerSet = request("mcp_server_set", {
  serverId: z.string().optional(),
  name: z.string().trim().min(1).max(60),
  transport: z.enum(["stdio", "http"]),
  command: z.string().max(1_000).optional(),
  args: z.array(z.string().max(2_000)).max(100).optional(),
  url: z.url().max(2_000).optional(),
  env: SecretValues.optional(),
  headers: SecretValues.optional(),
  trust: McpTrust,
  enabled: z.boolean(),
});

/**
 * The owner's answer to a project's server: `approve` lets it start with `trust`, as the file defines it now
 * (a change to its definition asks again); not approving turns it off. Owner only, local only.
 */
export const McpServerApprove = request("mcp_server_approve", {
  serverId: z.string(),
  approve: z.boolean(),
  trust: McpTrust,
});

/** Removes the owner's server with its secrets, or forgets a project's answer. Owner only, local only. */
export const McpServerDelete = request("mcp_server_delete", { serverId: z.string() });

/** Connects again and lists the server's tools now. Owner only. */
export const McpServerCheck = request("mcp_server_check", { serverId: z.string() });
