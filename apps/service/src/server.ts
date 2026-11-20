import {
  ClientMessage,
  PROTOCOL_VERSION,
  parseFrame,
  type ServiceMessage,
  type ServiceStatus,
} from "@cockpit/protocol";
import type { ServerWebSocket } from "bun";
import type { ServiceDatabase } from "./db.ts";

export interface ServiceOptions {
  /** 0 picks a free port (tests). */
  port: number;
  db: ServiceDatabase;
  version: string;
}

export interface RunningService {
  readonly port: number;
  stop(): Promise<void>;
}

interface Connection {
  greeted: boolean;
}

/** Topic every greeted client subscribes to; status changes are published here. */
const STATUS_TOPIC = "status";
/** Close code for a client that speaks another protocol version (4000-4999 is reserved for applications). */
const CLOSE_PROTOCOL_MISMATCH = 4001;

export function startService({ port, db, version }: ServiceOptions): RunningService {
  const startedAt = new Date();
  let greetedClients = 0;

  const status = (): ServiceStatus => ({
    serviceVersion: version,
    startedAt: startedAt.toISOString(),
    uptimeMs: Date.now() - startedAt.getTime(),
    database: { schemaVersion: db.schemaVersion, workspaces: db.countWorkspaces() },
    clients: greetedClients,
    gateways: [],
  });
  const send = (ws: ServerWebSocket<Connection>, message: ServiceMessage) => ws.send(JSON.stringify(message));

  const server = Bun.serve<Connection>({
    // Loopback only: the service controls agents on this machine and has no authentication yet.
    hostname: "127.0.0.1",
    port,
    fetch(request, server) {
      if (server.upgrade(request, { data: { greeted: false } })) return undefined;
      return new Response("cockpit service: connect over WebSocket", { status: 426 });
    },
    websocket: {
      message(ws, raw) {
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
          send(ws, { type: "welcome", protocolVersion: PROTOCOL_VERSION, status: status() });
          ws.subscribe(STATUS_TOPIC);
          server.publish(STATUS_TOPIC, JSON.stringify({ type: "status", status: status() }));
          return;
        }
        if (!ws.data.greeted) {
          send(ws, { type: "error", code: "not_greeted", message: "Send hello first." });
          return;
        }
        send(ws, { type: "pong", id: message.id });
      },
      close(ws) {
        if (!ws.data.greeted) return;
        greetedClients--;
        ws.unsubscribe(STATUS_TOPIC);
        server.publish(STATUS_TOPIC, JSON.stringify({ type: "status", status: status() }));
      },
    },
  });

  return {
    port: server.port ?? port,
    stop: () => server.stop(true),
  };
}
