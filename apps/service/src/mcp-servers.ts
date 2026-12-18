/**
 * The MCP servers Vidar's agent may use (ADR 0051): the owner's own, added in Settings › Agent, and those a
 * project's `.mcp.json` proposes. A project's server never starts by itself because a conversation opened
 * that folder: it is listed as pending, and starts only after the owner approved it as the file defines it
 * now (a changed definition is pending again). Secret values (a stdio server's environment, an HTTP
 * server's headers) live in the OS credential store; the database keeps their names only.
 *
 * Servers start when first needed and stop after a while unused. Each successful connection lists the
 * server's tools and keeps the list (`mcp_catalog`), which a new session takes as its tool group: sessions
 * never wait for a server to start, and a running conversation's tools never change under it.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { McpAccess, McpCallResult, McpServerTools, McpToolInfo } from "@vidar/harness";
import type { SecretStore } from "@vidar/llm";
import type { McpServerView, McpTrust } from "@vidar/protocol";
import { McpClient, type McpTransportConfig, mcpEnvironment } from "./mcp-client.ts";
import { RequestError } from "./runs.ts";

/**
 * A server unused this long is stopped; the next call starts it again. Provisional, after pi-mcp-adapter's
 * 10 minutes: measure how often a stopped server is started again within the hour from the `mcp` lines of
 * service.log, and lengthen it when that happens often.
 */
export const MCP_IDLE_MS = 10 * 60_000;
/** How many folders up from a conversation's folder `.mcp.json` files are looked for, at most. */
const PROJECT_DEPTH = 8;
const FILE = ".mcp.json";

const SERVERS_KEY = "mcp_servers";
const ANSWERS_KEY = "mcp_project_answers";
const SEEN_KEY = "mcp_project_seen";
const CATALOG_KEY = "mcp_catalog";

interface OwnerServer {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  trust: McpTrust;
  enabled: boolean;
}

/** A server as a project's `.mcp.json` defines it. */
interface ProjectServer {
  id: string;
  name: string;
  folder: string;
  type: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  fingerprint: string;
}

interface ProjectAnswer {
  approved: boolean;
  trust: McpTrust;
  /** The definition approved; another one waits for the owner again. */
  fingerprint: string;
}

interface Catalog {
  tools: McpToolInfo[];
  instructions?: string;
  at: string;
  error?: string;
}

export interface McpStore {
  getUiValue(key: string): unknown;
  setUiValue(key: string, value: unknown): void;
}

export interface McpServersOptions {
  db: McpStore;
  secrets: SecretStore;
  /** The servers' views changed. */
  onChange: () => void;
  /** Tests start fake servers; the service uses `McpClient.connect`. */
  connect?: typeof McpClient.connect;
  idleMs?: number;
  /** The environment `${VAR}` in a project's file reads; `process.env` in the service. */
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;

const stringMap = (value: unknown): Record<string, string> | undefined => {
  const entries = Object.entries(record(value)).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

const hash = (text: string): string => createHash("sha256").update(text).digest("hex");

/** `${VAR}` and `${VAR:-default}` from `env`, as Claude Code's `.mcp.json` allows. */
export function expandVariables(text: string, env: Record<string, string | undefined>): string {
  return text.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_, name: string, fallback?: string) => {
      return env[name] ?? fallback ?? "";
    },
  );
}

/** The servers a folder's `.mcp.json` defines; none when it is missing or unreadable. */
export function readProjectFile(folder: string): ProjectServer[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(folder, FILE), "utf8"));
  } catch {
    return [];
  }
  const servers: ProjectServer[] = [];
  for (const [name, raw] of Object.entries(record(record(parsed).mcpServers))) {
    const entry = record(raw);
    const kind =
      typeof entry.type === "string" ? entry.type : typeof entry.url === "string" ? "http" : "stdio";
    const type = kind === "sse" ? "sse" : kind === "http" || kind === "streamable-http" ? "http" : "stdio";
    const definition = {
      type,
      command: typeof entry.command === "string" ? entry.command : undefined,
      args: strings(entry.args),
      env: stringMap(entry.env),
      url: typeof entry.url === "string" ? entry.url : undefined,
      headers: stringMap(entry.headers),
    };
    if (type === "stdio" ? !definition.command : !definition.url) continue;
    servers.push({
      id: `project-${hash(`${folder}\0${name}`).slice(0, 16)}`,
      name: name.slice(0, 60),
      folder,
      ...Object.fromEntries(Object.entries(definition).filter(([, value]) => value !== undefined)),
      type,
      fingerprint: hash(JSON.stringify(definition)),
    });
  }
  return servers;
}

/** The folders from `cwd` up to its repository's root (the first with `.git`), nearest first. */
function projectFolders(cwd: string): string[] {
  const folders: string[] = [];
  let folder = cwd;
  for (let depth = 0; depth < PROJECT_DEPTH; depth++) {
    folders.push(folder);
    if (existsSync(join(folder, ".git"))) break;
    const parent = dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  return folders;
}

const secretName = (id: string, kind: "env" | "header", key: string) => `mcp:${id}:${kind}:${key}`;

interface Running {
  client: Promise<McpClient>;
  timer?: ReturnType<typeof setTimeout>;
  busy: number;
}

export class McpServers implements McpAccess {
  readonly #options: McpServersOptions;
  readonly #running = new Map<string, Running>();
  /** Project servers seen in conversations' folders, by id; kept so Settings lists those still pending. */
  #seen: Map<string, ProjectServer>;

  constructor(options: McpServersOptions) {
    this.#options = options;
    const seen = options.db.getUiValue(SEEN_KEY);
    this.#seen = new Map(
      (Array.isArray(seen) ? (seen as ProjectServer[]) : []).map((server) => [server.id, server] as const),
    );
  }

  #owners(): OwnerServer[] {
    const value = this.#options.db.getUiValue(SERVERS_KEY);
    return Array.isArray(value) ? (value as OwnerServer[]) : [];
  }

  #answers(): Record<string, ProjectAnswer> {
    return record(this.#options.db.getUiValue(ANSWERS_KEY)) as Record<string, ProjectAnswer>;
  }

  #catalogs(): Record<string, Catalog> {
    return record(this.#options.db.getUiValue(CATALOG_KEY)) as Record<string, Catalog>;
  }

  #setCatalog(id: string, catalog: Catalog | undefined): void {
    const catalogs = this.#catalogs();
    if (catalog === undefined) delete catalogs[id];
    else catalogs[id] = catalog;
    this.#options.db.setUiValue(CATALOG_KEY, catalogs);
  }

  #log(line: string): void {
    (this.#options.log ?? console.log)(`mcp: ${line}`);
  }

  /** The project's server may start: approved, as it is defined now. */
  #approved(server: ProjectServer): ProjectAnswer | undefined {
    const answer = this.#answers()[server.id];
    return answer?.approved && answer.fingerprint === server.fingerprint ? answer : undefined;
  }

  /** Reads the `.mcp.json` files around `cwd`; a server not seen before (or changed) is listed for the owner. */
  #discover(cwd: string): ProjectServer[] {
    const found = new Map<string, ProjectServer>();
    for (const folder of projectFolders(cwd))
      for (const server of readProjectFile(folder))
        if (!found.has(server.name)) found.set(server.name, server);
    let changed = false;
    for (const server of found.values()) {
      if (this.#seen.get(server.id)?.fingerprint === server.fingerprint) continue;
      this.#seen.set(server.id, server);
      changed = true;
    }
    if (changed) {
      this.#options.db.setUiValue(SEEN_KEY, [...this.#seen.values()]);
      this.#options.onChange();
    }
    return [...found.values()];
  }

  servers(cwd: string): readonly McpServerTools[] {
    const catalogs = this.#catalogs();
    const listed = (id: string) => catalogs[id]?.tools ?? [];
    const own = this.#owners()
      .filter((server) => server.enabled)
      .map((server) => ({
        id: server.id,
        name: server.name,
        trust: server.trust,
        tools: listed(server.id),
        ...(catalogs[server.id]?.instructions ? { instructions: catalogs[server.id]?.instructions } : {}),
      }));
    const projects = this.#discover(cwd).flatMap((server) => {
      const answer = this.#approved(server);
      if (!answer) return [];
      return [
        {
          id: server.id,
          name: server.name,
          trust: answer.trust,
          tools: listed(server.id),
          folder: server.folder,
          ...(catalogs[server.id]?.instructions ? { instructions: catalogs[server.id]?.instructions } : {}),
        },
      ];
    });
    return [...own, ...projects].filter((server) => server.tools.length > 0);
  }

  /** How to reach a server now; throws when it may not be used. */
  async #transport(id: string): Promise<{ name: string; config: McpTransportConfig }> {
    const own = this.#owners().find((server) => server.id === id);
    if (own) {
      if (!own.enabled) throw new Error(`The user turned the server "${own.name}" off.`);
      const values = async (kind: "env" | "header", keys: readonly string[]) => {
        const entries: [string, string][] = [];
        for (const key of keys) {
          const value = await this.#options.secrets.get(secretName(id, kind, key));
          if (value !== null) entries.push([key, value]);
        }
        return Object.fromEntries(entries);
      };
      if (own.transport === "stdio")
        return {
          name: own.name,
          config: {
            kind: "stdio",
            command: own.command ?? "",
            args: own.args ?? [],
            env: mcpEnvironment(await values("env", own.envKeys)),
            cwd: homedir(),
          },
        };
      return {
        name: own.name,
        config: { kind: "http", url: own.url ?? "", headers: await values("header", own.headerKeys) },
      };
    }
    const project = this.#seen.get(id);
    if (!project) throw new Error("There is no such MCP server.");
    // The file is read again: what runs is what the owner approved, never an edit made since.
    const current = readProjectFile(project.folder).find((server) => server.id === id);
    if (!current || !this.#approved(current))
      throw new Error(
        `The server "${project.name}" from ${project.folder} waits for the user's approval in Settings.`,
      );
    const env = this.#options.env ?? process.env;
    const expand = (map: Record<string, string> | undefined) =>
      Object.fromEntries(Object.entries(map ?? {}).map(([key, value]) => [key, expandVariables(value, env)]));
    if (current.type === "sse")
      throw new Error(
        `"${current.name}" uses the old SSE transport, which Vidar does not speak; use streamable HTTP.`,
      );
    if (current.type === "stdio")
      return {
        name: current.name,
        config: {
          kind: "stdio",
          command: expandVariables(current.command ?? "", env),
          args: (current.args ?? []).map((arg) => expandVariables(arg, env)),
          env: mcpEnvironment(expand(current.env)),
          cwd: current.folder,
        },
      };
    return {
      name: current.name,
      config: {
        kind: "http",
        url: expandVariables(current.url ?? "", env),
        headers: expand(current.headers),
      },
    };
  }

  /** A started server, starting it (and listing its tools) when it is not running. */
  #client(id: string): Running {
    const running = this.#running.get(id);
    if (running) return running;
    const connect = this.#options.connect ?? McpClient.connect;
    const entry: Running = { busy: 0, client: Promise.resolve(undefined as unknown as McpClient) };
    entry.client = (async () => {
      const { name, config } = await this.#transport(id);
      let started: McpClient | undefined;
      const client = await connect(config, {
        name,
        onClose: (reason) => {
          if (this.#running.get(id) === entry) this.#running.delete(id);
          clearTimeout(entry.timer);
          this.#log(`${name} stopped: ${reason.message}`);
        },
        // Sessions started from now on get the new list; running ones keep theirs.
        onToolsChanged: () => {
          if (started) void this.#list(id, started, name).catch(() => undefined);
        },
      });
      started = client;
      try {
        await this.#list(id, client, name);
      } catch (error) {
        await client.close();
        throw error;
      }
      this.#log(`${name} started in ${client.connectMs} ms (MCP ${client.protocolVersion})`);
      return client;
    })();
    entry.client.catch((error: unknown) => {
      if (this.#running.get(id) === entry) this.#running.delete(id);
      const previous = this.#catalogs()[id];
      this.#setCatalog(id, {
        tools: previous?.tools ?? [],
        ...(previous?.instructions ? { instructions: previous.instructions } : {}),
        at: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
      });
      this.#options.onChange();
    });
    this.#running.set(id, entry);
    this.#idle(id, entry);
    return entry;
  }

  async #list(id: string, client: McpClient, name: string): Promise<void> {
    const tools = await client.listTools();
    this.#setCatalog(id, {
      tools,
      ...(client.instructions ? { instructions: client.instructions } : {}),
      at: new Date().toISOString(),
    });
    this.#log(`${name} lists ${tools.length} tools`);
    this.#options.onChange();
  }

  /** Stops the server once it has been unused for `idleMs`. */
  #idle(id: string, entry: Running): void {
    clearTimeout(entry.timer);
    if (entry.busy > 0) return;
    entry.timer = setTimeout(() => {
      if (this.#running.get(id) !== entry || entry.busy > 0) return;
      this.#running.delete(id);
      void entry.client.then((client) => client.close()).catch(() => undefined);
    }, this.#options.idleMs ?? MCP_IDLE_MS);
    entry.timer.unref?.();
  }

  /** Why the server may not be called now (turned off, removed, its file changed since the approval). */
  #refusal(id: string): string | undefined {
    const own = this.#owners().find((server) => server.id === id);
    if (own) return own.enabled ? undefined : `The user turned the server "${own.name}" off.`;
    const seen = this.#seen.get(id);
    if (!seen) return "There is no such MCP server.";
    const current = readProjectFile(seen.folder).find((server) => server.id === id);
    return current && this.#approved(current)
      ? undefined
      : `The server "${seen.name}" from ${seen.folder} waits for the user's approval in Settings.`;
  }

  async call(
    serverId: string,
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpCallResult> {
    // Asked at every call: a server already running stops when the owner's answer no longer holds.
    const refused = this.#refusal(serverId);
    if (refused !== undefined) {
      await this.#stop(serverId);
      // A changed file shows as waiting in Settings again.
      const seen = this.#seen.get(serverId);
      if (seen) this.#discover(seen.folder);
      throw new Error(refused);
    }
    const entry = this.#client(serverId);
    entry.busy++;
    clearTimeout(entry.timer);
    try {
      const client = await entry.client;
      return await client.callTool(tool, args, { signal });
    } finally {
      entry.busy--;
      this.#idle(serverId, entry);
    }
  }

  /** Stops a running server (its definition changed or it was removed). */
  async #stop(id: string): Promise<void> {
    const entry = this.#running.get(id);
    if (!entry) return;
    this.#running.delete(id);
    clearTimeout(entry.timer);
    await entry.client.then((client) => client.close()).catch(() => undefined);
  }

  /** Connects again and lists the tools; the outcome is in the server's view. */
  async check(id: string): Promise<void> {
    await this.#stop(id);
    await this.#client(id).client.catch(() => undefined);
  }

  /** Lists the tools of every allowed server whose tools were never listed (the service's start). */
  start(): void {
    const catalogs = this.#catalogs();
    for (const server of this.#owners())
      if (server.enabled && catalogs[server.id] === undefined) void this.check(server.id);
  }

  async set(input: {
    serverId?: string;
    name: string;
    transport: "stdio" | "http";
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string | null>;
    headers?: Record<string, string | null>;
    trust: McpTrust;
    enabled: boolean;
  }): Promise<string> {
    const servers = this.#owners();
    const existing =
      input.serverId === undefined ? undefined : servers.find((server) => server.id === input.serverId);
    if (input.serverId !== undefined && !existing)
      throw new RequestError("There is no such MCP server of yours.");
    if (input.transport === "stdio" && !input.command?.trim())
      throw new RequestError("A stdio server needs a command.");
    if (input.transport === "http" && !/^https?:\/\//i.test(input.url ?? ""))
      throw new RequestError("An HTTP server needs an http:// or https:// address.");
    const id = existing?.id ?? `own-${randomUUID().slice(0, 8)}`;
    const keys = async (
      kind: "env" | "header",
      current: readonly string[],
      changes: Record<string, string | null> = {},
    ) => {
      const next = new Set(current);
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) {
          await this.#options.secrets.delete(secretName(id, kind, key));
          next.delete(key);
        } else {
          await this.#options.secrets.set(secretName(id, kind, key), value);
          next.add(key);
        }
      }
      return [...next].sort();
    };
    const server: OwnerServer = {
      id,
      name: input.name.trim(),
      transport: input.transport,
      ...(input.transport === "stdio"
        ? { command: input.command?.trim() ?? "", args: input.args ?? [] }
        : { url: input.url ?? "" }),
      envKeys: await keys("env", existing?.envKeys ?? [], input.env),
      headerKeys: await keys("header", existing?.headerKeys ?? [], input.headers),
      trust: input.trust,
      enabled: input.enabled,
    };
    this.#options.db.setUiValue(SERVERS_KEY, [...servers.filter((entry) => entry.id !== id), server]);
    await this.#stop(id);
    this.#options.onChange();
    if (server.enabled) void this.check(id);
    return id;
  }

  async approve(id: string, approve: boolean, trust: McpTrust): Promise<void> {
    const seen = this.#seen.get(id);
    if (!seen) throw new RequestError("There is no such project MCP server.");
    // The answer is for the definition in the file now, read again, not the one seen earlier.
    const current = readProjectFile(seen.folder).find((server) => server.id === id);
    if (!current) throw new RequestError(`${join(seen.folder, FILE)} no longer defines "${seen.name}".`);
    this.#seen.set(id, current);
    this.#options.db.setUiValue(SEEN_KEY, [...this.#seen.values()]);
    this.#options.db.setUiValue(ANSWERS_KEY, {
      ...this.#answers(),
      [id]: { approved: approve, trust, fingerprint: current.fingerprint },
    });
    await this.#stop(id);
    this.#options.onChange();
    if (approve) void this.check(id);
  }

  async remove(id: string): Promise<void> {
    const servers = this.#owners();
    const own = servers.find((server) => server.id === id);
    await this.#stop(id);
    if (own) {
      for (const key of own.envKeys) await this.#options.secrets.delete(secretName(id, "env", key));
      for (const key of own.headerKeys) await this.#options.secrets.delete(secretName(id, "header", key));
      this.#options.db.setUiValue(
        SERVERS_KEY,
        servers.filter((server) => server.id !== id),
      );
    } else {
      const { [id]: _forgotten, ...answers } = this.#answers();
      this.#options.db.setUiValue(ANSWERS_KEY, answers);
    }
    this.#setCatalog(id, undefined);
    this.#options.onChange();
  }

  views(): McpServerView[] {
    const catalogs = this.#catalogs();
    const answers = this.#answers();
    const view = (id: string, enabled: boolean, pending: boolean) => {
      const catalog = catalogs[id];
      const state: McpServerView["state"] = pending
        ? "pending"
        : !enabled
          ? "off"
          : catalog?.error
            ? "failed"
            : catalog
              ? "ready"
              : "unknown";
      return {
        state,
        ...(catalog?.error && !pending ? { error: catalog.error } : {}),
        tools: (catalog?.tools ?? []).map((tool) => ({
          name: tool.name,
          ...(tool.readOnlyHint ? { readOnly: true } : {}),
        })),
        ...(catalog?.at ? { checkedAt: catalog.at } : {}),
      };
    };
    const own = this.#owners().map(
      (server): McpServerView => ({
        id: server.id,
        name: server.name,
        origin: "owner",
        transport: server.transport,
        ...(server.command === undefined ? {} : { command: server.command }),
        ...(server.args === undefined ? {} : { args: server.args }),
        ...(server.url === undefined ? {} : { url: server.url }),
        envKeys: server.envKeys,
        headerKeys: server.headerKeys,
        trust: server.trust,
        enabled: server.enabled,
        ...view(server.id, server.enabled, false),
      }),
    );
    const projects = [...this.#seen.values()].map((server): McpServerView => {
      const answer = answers[server.id];
      const current = answer?.fingerprint === server.fingerprint ? answer : undefined;
      const enabled = current?.approved === true;
      return {
        id: server.id,
        name: server.name,
        origin: "project",
        folder: server.folder,
        transport: server.type === "stdio" ? "stdio" : "http",
        ...(server.command === undefined ? {} : { command: server.command }),
        ...(server.args === undefined ? {} : { args: server.args }),
        ...(server.url === undefined ? {} : { url: server.url }),
        envKeys: Object.keys(server.env ?? {}),
        headerKeys: Object.keys(server.headers ?? {}),
        trust: current?.trust ?? "ask",
        enabled,
        ...view(server.id, enabled, current === undefined),
      };
    });
    return [...own, ...projects];
  }

  async stop(): Promise<void> {
    await Promise.all([...this.#running.keys()].map((id) => this.#stop(id)));
  }
}
