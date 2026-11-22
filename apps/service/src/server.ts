import type { Engine } from "@cockpit/engines";
import type { Llm } from "@cockpit/llm";
import {
  ClientMessage,
  type ClientRequest,
  type EngineInfo,
  PROTOCOL_VERSION,
  parseFrame,
  type ServiceMessage,
  type ServiceStatus,
  type WorkspaceState,
} from "@cockpit/protocol";
import type { Server, ServerWebSocket } from "bun";
import { LoginRelay, openExternal, providerViews } from "./accounts.ts";
import { ChatManager } from "./chats.ts";
import type { ServiceDatabase } from "./db.ts";
import type { Ledger } from "./ledger.ts";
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
  /** Accounts and model access for the cockpit engine and chats; metered by `ledger`. */
  llm: Llm;
  /** Where runs start when no folder is chosen: the user's home folder (a temp folder in tests). */
  homeDir: string;
  ledger: Ledger;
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
  /** Logins this client started; cancelled when it disconnects. */
  logins: Set<string>;
}

/** How many recent run folders the state offers to the folder picker. */
const RECENT_FOLDERS = 12;
/** Topic every greeted client subscribes to: status, state and run events are published here. */
const CLIENTS_TOPIC = "clients";
/** Close code for a client that speaks another protocol version (4000-4999 is reserved for applications). */
const CLOSE_PROTOCOL_MISMATCH = 4001;

export function startService({
  port,
  db,
  version,
  engines,
  projectRoots,
  llm,
  homeDir,
  ledger,
}: ServiceOptions): RunningService {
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

  /** Kept in memory: every state frame carries it, and only `layout_set` changes it. */
  let layout = db.getLayout();
  const state = (): WorkspaceState => {
    const projects = db.listProjects();
    const taken = new Set(projects.map((p) => pathKey(p.path)));
    return {
      projects,
      runs: runs.summaries(),
      engines: engineInfo,
      suggestions: repositories.filter((path) => !taken.has(pathKey(path))),
      homeDir,
      recentFolders: db.recentFolders(RECENT_FOLDERS),
      providers: providerViews(llm),
      accounts: llm.accounts(),
      chats: chats.summaries(),
      ...(layout === undefined ? {} : { layout }),
      budgets: ledger.budgets(),
      spendToday: ledger.spendToday(),
    };
  };
  const logins = new LoginRelay(llm);

  /** The model list depends on accounts; recomputed (local servers are queried) only when accounts change. */
  let modelsCache: Promise<ServiceMessage> | undefined;
  const modelsMessage = () => {
    modelsCache ??= llm
      .models()
      .then((models): ServiceMessage => ({ type: "models", models }))
      .catch((error: unknown): ServiceMessage => {
        console.error("Listing models failed:", error);
        return { type: "models", models: [] };
      });
    return modelsCache;
  };
  const accountsChanged = () => {
    modelsCache = undefined;
    publishState();
    void modelsMessage().then(publish);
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

  const runs = new RunManager(
    db,
    engines,
    {
      event: (runId, stored) => publish({ type: "run_event", runId, ...stored }),
      raw: (runId, line) => {
        for (const ws of sockets) if (ws.data.rawRuns.has(runId)) send(ws, { type: "run_raw", runId, line });
      },
      changed: publishState,
    },
    homeDir,
  );

  const chats = new ChatManager(
    db,
    llm,
    {
      message: (chatId, message) => publish({ type: "chat_message", chatId, message }),
      delta: (chatId, text) => publish({ type: "chat_delta", chatId, text }),
      deleted: (chatId) => publish({ type: "chat_deleted", chatId }),
      changed: publishState,
    },
    homeDir,
  );

  ledger.onChange = publishState;
  ledger.start();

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
      case "project_remove":
        // A project is a saved folder: removing it ungroups its runs and leaves them, and their folder, alone.
        db.removeProject(request.projectId);
        publishState();
        return undefined;
      case "run_start":
        return runs.start(request);
      case "run_send":
        runs.send(request.runId, request.text);
        return undefined;
      case "run_answer":
        runs.answer(request.runId, request.approvalId, { allow: request.allow, message: request.message });
        return undefined;
      case "run_reply_question":
        runs.reply(request.runId, request.questionId, request.answer);
        return undefined;
      case "run_undo":
        await runs.undo(request.runId, request.checkpointId);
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
      case "account_add_key":
        await llm.addApiKey(request);
        accountsChanged();
        return undefined;
      case "account_add_local":
        await llm.addLocal(request);
        accountsChanged();
        return undefined;
      case "account_login": {
        const loginId = logins.start(
          request,
          (id, event) => send(ws, { type: "login_event", loginId: id, event }),
          (id, result) => {
            ws.data.logins.delete(id);
            send(ws, { type: "login_done", loginId: id, ...result });
            if (result.ok) accountsChanged();
          },
        );
        ws.data.logins.add(loginId);
        return loginId;
      }
      case "login_answer":
        logins.answer(request.loginId, request.promptId, request.value);
        return undefined;
      case "login_cancel":
        logins.cancel(request.loginId);
        return undefined;
      case "account_remove":
        await llm.remove(request.accountId);
        accountsChanged();
        return undefined;
      case "account_move":
        llm.reorder(request.accountId, request.position);
        publishState();
        return undefined;
      case "rotation_set":
        llm.setRotation(request.provider, request.mode);
        publishState();
        return undefined;
      case "open_external":
        openExternal(request.url);
        return undefined;
      case "chat_create":
        return chats.create(request);
      case "chat_send":
        await chats.send(request);
        return undefined;
      case "chat_stop":
        await chats.stop(request.chatId);
        return undefined;
      case "chat_open":
        send(ws, { type: "chat_history", chatId: request.chatId, ...chats.open(request.chatId) });
        return undefined;
      case "chat_rename":
        chats.rename(request.chatId, request.title);
        return undefined;
      case "chat_delete":
        await chats.delete(request.chatId);
        return undefined;
      case "chat_answer":
        chats.answer(request.chatId, request.approvalId, { allow: request.allow, message: request.message });
        return undefined;
      case "chat_reply_question":
        chats.reply(request.chatId, request.questionId, request.answer);
        return undefined;
      case "chat_undo":
        await chats.undo(request.chatId, request.checkpointId);
        return undefined;
      case "layout_set":
        db.setLayout(request.layout);
        layout = request.layout;
        publishState();
        return undefined;
      case "ledger_query":
        if (request.from > request.to) throw new RequestError("The first day comes after the last one.");
        send(ws, { type: "ledger_report", report: ledger.report(request.from, request.to) });
        return undefined;
      case "budget_set":
        ledger.setBudget(request.budget);
        return undefined;
      case "budget_remove":
        ledger.removeBudget(request.budgetId);
        return undefined;
    }
  };

  const server: Server<Connection> = Bun.serve<Connection>({
    // Loopback only: the service controls agents on this machine and has no authentication yet.
    hostname: "127.0.0.1",
    port,
    fetch(request, server) {
      if (server.upgrade(request, { data: { greeted: false, rawRuns: new Set(), logins: new Set() } }))
        return undefined;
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
          void modelsMessage().then((models) => send(ws, models));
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
        for (const loginId of ws.data.logins) logins.cancel(loginId);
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
      logins.cancelAll();
      await Promise.all([runs.stopAll(), chats.stopAll(), ledger.stop()]);
      await server.stop(true);
    },
  };
}
