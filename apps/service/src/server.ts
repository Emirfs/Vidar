import type { Engine } from "@cockpit/engines";
import {
  ClientMessage,
  type ClientRequest,
  type EngineInfo,
  FINAL_STATUSES,
  PROTOCOL_VERSION,
  parseFrame,
  type ServiceMessage,
  type ServiceStatus,
  type WorkspaceState,
} from "@cockpit/protocol";
import type { Server, ServerWebSocket } from "bun";
import type { ServiceDatabase } from "./db.ts";
import { findRepositories, newProject, pathKey } from "./projects.ts";
import { RequestError, RunManager } from "./runs.ts";

export interface ServiceOptions {
  /** 0 picks a free port (tests). */
  port: number;
  db: ServiceDatabase;
  version: string;
  engines: readonly Engine[];
  /** Folders scanned for git repositories to suggest as projects. */
  projectRoots: readonly string[];
}

export interface RunningService {
  readonly port: number;
  /** Stops every live run, then the server. */
  stop(): Promise<void>;
}

interface Connection {
  greeted: boolean;
  /** Runs whose raw frames this client asked for. */
  rawRuns: Set<string>;
}

/** Topic every greeted client subscribes to: status, state and run events are published here. */
const CLIENTS_TOPIC = "clients";
/** Close code for a client that speaks another protocol version (4000-4999 is reserved for applications). */
const CLOSE_PROTOCOL_MISMATCH = 4001;

export function startService({ port, db, version, engines, projectRoots }: ServiceOptions): RunningService {
  const startedAt = new Date();
  let greetedClients = 0;
  const sockets = new Set<ServerWebSocket<Connection>>();
  let engineInfo: EngineInfo[] = engines.map((e) => ({
    id: e.id,
    label: e.label,
    ok: false,
    reason: "Checking…",
  }));
  let repositories = findRepositories(projectRoots);

  const status = (): ServiceStatus => ({
    serviceVersion: version,
    startedAt: startedAt.toISOString(),
    uptimeMs: Date.now() - startedAt.getTime(),
    database: { schemaVersion: db.schemaVersion, workspaces: db.countWorkspaces() },
    clients: greetedClients,
    gateways: [],
  });

  const state = (): WorkspaceState => {
    const projects = db.listProjects();
    const taken = new Set(projects.map((p) => pathKey(p.path)));
    return {
      projects,
      runs: runs.summaries(),
      engines: engineInfo,
      suggestions: repositories.filter((path) => !taken.has(pathKey(path))),
    };
  };

  const send = (ws: ServerWebSocket<Connection>, message: ServiceMessage) => ws.send(JSON.stringify(message));
  const publish = (message: ServiceMessage) => server.publish(CLIENTS_TOPIC, JSON.stringify(message));

  // Coalesces bursts (a usage event right after a status change) into one state frame.
  let stateQueued = false;
  const publishState = () => {
    if (stateQueued) return;
    stateQueued = true;
    queueMicrotask(() => {
      stateQueued = false;
      publish({ type: "state", state: state() });
    });
  };

  const runs = new RunManager(db, engines, {
    event: (runId, stored) => publish({ type: "run_event", runId, ...stored }),
    raw: (runId, line) => {
      for (const ws of sockets) if (ws.data.rawRuns.has(runId)) send(ws, { type: "run_raw", runId, line });
    },
    changed: publishState,
  });

  const interrupted = db.interruptLiveRuns(startedAt.toISOString());
  if (interrupted.length > 0)
    console.log(`Marked ${interrupted.length} run(s) from the last session as interrupted.`);

  void Promise.all(
    engines.map(async (engine): Promise<EngineInfo> => {
      try {
        return { id: engine.id, label: engine.label, ...(await engine.available()) };
      } catch (error) {
        return { id: engine.id, label: engine.label, ok: false, reason: String(error) };
      }
    }),
  ).then((info) => {
    engineInfo = info;
    publishState();
  });

  /** Runs one request; returns the id of what it created, if anything. */
  const handle = async (
    ws: ServerWebSocket<Connection>,
    request: ClientRequest,
  ): Promise<string | undefined> => {
    switch (request.type) {
      case "project_add": {
        const project = newProject(request.path, db.listProjects());
        db.addProject(project);
        repositories = findRepositories(projectRoots);
        publishState();
        return project.id;
      }
      case "project_remove": {
        if (
          runs
            .summaries()
            .some((r) => r.projectId === request.projectId && !FINAL_STATUSES.includes(r.status))
        )
          throw new RequestError("Stop this project's live runs first.");
        db.removeProject(request.projectId);
        publishState();
        return undefined;
      }
      case "run_start":
        return runs.start(request);
      case "run_send":
        runs.send(request.runId, request.text);
        return undefined;
      case "run_answer":
        runs.answer(request.runId, request.approvalId, { allow: request.allow, message: request.message });
        return undefined;
      case "run_stop":
        await runs.stop(request.runId);
        return undefined;
      case "run_open":
        send(ws, { type: "run_history", runId: request.runId, events: db.listEvents(request.runId) });
        return undefined;
      case "raw_watch":
        if (request.on) ws.data.rawRuns.add(request.runId);
        else ws.data.rawRuns.delete(request.runId);
        return undefined;
    }
  };

  const server: Server<Connection> = Bun.serve<Connection>({
    // Loopback only: the service controls agents on this machine and has no authentication yet.
    hostname: "127.0.0.1",
    port,
    fetch(request, server) {
      if (server.upgrade(request, { data: { greeted: false, rawRuns: new Set() } })) return undefined;
      return new Response("cockpit service: connect over WebSocket", { status: 426 });
    },
    websocket: {
      async message(ws, raw) {
        const message = typeof raw === "string" ? parseFrame(ClientMessage, raw) : undefined;
        if (!message) {
          send(ws, { type: "error", code: "bad_frame", message: "Frame is not a valid client message." });
          return;
        }
        if (message.type === "hello") {
          if (message.protocolVersion !== PROTOCOL_VERSION) {
            send(ws, {
              type: "error",
              code: "protocol_mismatch",
              message: `Service speaks protocol v${PROTOCOL_VERSION}, client sent v${message.protocolVersion}.`,
            });
            ws.close(CLOSE_PROTOCOL_MISMATCH, "protocol mismatch");
            return;
          }
          if (ws.data.greeted) return;
          ws.data.greeted = true;
          greetedClients++;
          sockets.add(ws);
          send(ws, { type: "welcome", protocolVersion: PROTOCOL_VERSION, status: status() });
          send(ws, { type: "state", state: state() });
          ws.subscribe(CLIENTS_TOPIC);
          publish({ type: "status", status: status() });
          return;
        }
        if (!ws.data.greeted) {
          send(ws, { type: "error", code: "not_greeted", message: "Send hello first." });
          return;
        }
        if (message.type === "ping") {
          send(ws, { type: "pong", id: message.id });
          return;
        }
        try {
          const createdId = await handle(ws, message);
          send(ws, { type: "ack", id: message.id, ok: true, createdId });
        } catch (error) {
          if (!(error instanceof RequestError)) console.error(`Request ${message.type} failed:`, error);
          const text = error instanceof RequestError ? error.message : "The service hit an unexpected error.";
          send(ws, { type: "ack", id: message.id, ok: false, error: text });
        }
      },
      close(ws) {
        if (!ws.data.greeted) return;
        greetedClients--;
        sockets.delete(ws);
        ws.unsubscribe(CLIENTS_TOPIC);
        publish({ type: "status", status: status() });
      },
    },
  });

  return {
    port: server.port ?? port,
    stop: async () => {
      await runs.stopAll();
      await server.stop(true);
    },
  };
}
