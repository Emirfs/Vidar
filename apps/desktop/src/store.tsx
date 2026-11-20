import {
  type Ack,
  type ClientRequest,
  DEFAULT_SERVICE_PORT,
  type LoginEvent,
  type ModelView,
  PROTOCOL_VERSION,
  parseFrame,
  ServiceMessage,
  type ServiceStatus,
  type StoredRunEvent,
  type WorkspaceState,
} from "@cockpit/protocol";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";

export type { Ack };

export type Connection =
  | { state: "connecting" }
  | { state: "connected"; status: ServiceStatus }
  | { state: "retrying"; retryAt: number; lastStatus?: ServiceStatus }
  /** The service speaks another protocol version; retrying cannot help until one side is updated. */
  | { state: "incompatible"; reason: string };

/** Omit distributed over the union, so each request keeps its own fields. */
type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
/** A request without its id: the store assigns one and resolves with the matching ack. */
export type Request = WithoutId<ClientRequest>;

export interface ServiceStore {
  connection: Connection;
  workspace?: WorkspaceState;
  /** Loaded runs only (see `openRun`), ordered by seq. */
  events: ReadonlyMap<string, readonly StoredRunEvent[]>;
  raw: ReadonlyMap<string, readonly string[]>;
  /** Models the cockpit engine can use, from the accounts that are set up. */
  models: readonly ModelView[];
  /** Login flows this window started, by login id. */
  logins: ReadonlyMap<string, LoginState>;
  request(request: Request): Promise<Ack>;
  /** Loads a run's history once and keeps it current from then on. */
  openRun(runId: string): void;
  reconnect(): void;
}

export interface LoginState {
  events: readonly LoginEvent[];
  done?: { ok: boolean; error?: string; accountId?: string };
}

export const SERVICE_URL: string =
  import.meta.env.VITE_COCKPIT_URL ?? `ws://127.0.0.1:${DEFAULT_SERVICE_PORT}`;

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 15_000;
/** Raw lines kept per run in the drawer. */
const RAW_LIMIT = 2_000;

const Context = createContext<ServiceStore | undefined>(undefined);

export function useStore(): ServiceStore {
  const store = useContext(Context);
  if (!store) throw new Error("useStore outside <ServiceProvider>");
  return store;
}

function mergeEvents(current: readonly StoredRunEvent[] | undefined, incoming: readonly StoredRunEvent[]) {
  const bySeq = new Map((current ?? []).map((e) => [e.seq, e]));
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Keeps one WebSocket to the service open, retrying with exponential backoff while it is down. */
export function ServiceProvider({ children }: { children: ReactNode }) {
  const [connection, setConnection] = useState<Connection>({ state: "connecting" });
  const [workspace, setWorkspace] = useState<WorkspaceState>();
  const [events, setEvents] = useState<ReadonlyMap<string, readonly StoredRunEvent[]>>(new Map());
  const [raw, setRaw] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const [models, setModels] = useState<readonly ModelView[]>([]);
  const [logins, setLogins] = useState<ReadonlyMap<string, LoginState>>(new Map());
  const [generation, setGeneration] = useState(0);

  const socket = useRef<WebSocket | undefined>(undefined);
  const lastStatus = useRef<ServiceStatus | undefined>(undefined);
  const pending = useRef(new Map<string, (ack: Ack) => void>());
  /** Runs the UI has opened; their history is re-fetched after every reconnect. */
  const opened = useRef(new Set<string>());
  const nextId = useRef(0);

  const sendFrame = useCallback((frame: object) => {
    const ws = socket.current;
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(frame));
    return true;
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `generation` is the manual reconnect trigger.
  useEffect(() => {
    let timer: number | undefined;
    let delay = RETRY_MIN_MS;
    let stopped = false;

    const failPending = (error: string) => {
      for (const [id, resolve] of pending.current) resolve({ type: "ack", id, ok: false, error });
      pending.current.clear();
    };

    const open = () => {
      setConnection({ state: "connecting" });
      const ws = new WebSocket(SERVICE_URL);
      socket.current = ws;
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: "hello", protocolVersion: PROTOCOL_VERSION, client: "desktop" }));
        for (const runId of opened.current)
          ws.send(JSON.stringify({ type: "run_open", id: `h${runId}`, runId }));
      };
      ws.onmessage = (event) => {
        const message = parseFrame(ServiceMessage, String(event.data));
        if (!message) return;
        switch (message.type) {
          case "welcome":
          case "status":
            delay = RETRY_MIN_MS;
            lastStatus.current = message.status;
            setConnection({ state: "connected", status: message.status });
            break;
          case "state":
            setWorkspace(message.state);
            break;
          case "ack":
            pending.current.get(message.id)?.(message);
            pending.current.delete(message.id);
            break;
          case "run_history":
            setEvents((map) =>
              new Map(map).set(message.runId, mergeEvents(map.get(message.runId), message.events)),
            );
            break;
          case "run_event":
            if (!opened.current.has(message.runId)) break;
            setEvents((map) =>
              new Map(map).set(message.runId, mergeEvents(map.get(message.runId), [message])),
            );
            break;
          case "run_raw":
            setRaw((map) => {
              const lines = [...(map.get(message.runId) ?? []), message.line];
              return new Map(map).set(message.runId, lines.slice(-RAW_LIMIT));
            });
            break;
          case "error":
            if (message.code === "protocol_mismatch") {
              stopped = true;
              setConnection({ state: "incompatible", reason: message.message });
            }
            break;
          case "models":
            setModels(message.models);
            break;
          case "login_event":
            // Events can arrive before the ack that tells the dialog its login id, so keep them by id.
            setLogins((map) => {
              const current = map.get(message.loginId) ?? { events: [] };
              return new Map(map).set(message.loginId, {
                ...current,
                events: [...current.events, message.event],
              });
            });
            break;
          case "login_done":
            setLogins((map) => {
              const current = map.get(message.loginId) ?? { events: [] };
              const { ok, error, accountId } = message;
              return new Map(map).set(message.loginId, { ...current, done: { ok, error, accountId } });
            });
            break;
          case "pong":
            break;
        }
      };
      ws.onclose = () => {
        failPending("Lost the connection to the service.");
        if (stopped) return;
        setConnection({ state: "retrying", retryAt: Date.now() + delay, lastStatus: lastStatus.current });
        timer = window.setTimeout(open, delay);
        delay = Math.min(delay * 2, RETRY_MAX_MS);
      };
    };
    open();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      socket.current?.close();
    };
  }, [generation]);

  const request = useCallback(
    (body: Request): Promise<Ack> => {
      const id = `r${++nextId.current}`;
      const { promise, resolve } = Promise.withResolvers<Ack>();
      if (!sendFrame({ ...body, id })) {
        resolve({ type: "ack", id, ok: false, error: "Not connected to the service." });
        return promise;
      }
      pending.current.set(id, resolve);
      return promise;
    },
    [sendFrame],
  );

  const openRun = useCallback(
    (runId: string) => {
      if (opened.current.has(runId)) return;
      opened.current.add(runId);
      void request({ type: "run_open", runId });
    },
    [request],
  );

  const reconnect = useCallback(() => setGeneration((value) => value + 1), []);

  return (
    <Context.Provider
      value={{ connection, workspace, events, raw, models, logins, request, openRun, reconnect }}
    >
      {children}
    </Context.Provider>
  );
}
