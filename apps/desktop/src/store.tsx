import {
  type Ack,
  type ChatMessage,
  type ChatSummary,
  type ClientRequest,
  type DeviceEvent,
  type FreshStartProgress,
  type LedgerReport,
  type LoginEvent,
  type ModelView,
  PROTOCOL_VERSION,
  parseFrame,
  type RunEvent,
  type SerialLine,
  ServiceMessage,
  type ServiceStatus,
  type StoredRunEvent,
  type TodayView,
  type WorkspaceState,
} from "@vidar/protocol";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { t } from "./i18n.tsx";
import { pairAgainIfUnpaired, reloadOnNewBuild, SERVICE_URL } from "./pwa.ts";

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

/** A call's event, delivered only to the window that started the call. */
export type CallEventMessage = Extract<ServiceMessage, { type: "call_event" }>;
/** One of the agent's calls into a CAD pane this window holds (ADR 0023). */
export type CadCallMessage = Extract<ServiceMessage, { type: "cad_call" }>;
/** The agent's calls into this window's preview panes, and pins that changed (ADR 0026). */
export type UiMessage = Extract<ServiceMessage, { type: "ui_call" | "ui_pins" | "ui_flows" }>;
/** The agent profiles of one folder (`agent_profiles`), the folder canonical. */
export type AgentProfiles = Omit<Extract<ServiceMessage, { type: "agent_profiles" }>, "type">;

export interface ServiceStore {
  connection: Connection;
  workspace?: WorkspaceState;
  /** Loaded runs only (see `openRun`), ordered by seq. */
  events: ReadonlyMap<string, readonly StoredRunEvent[]>;
  /** Opened chats only (see `openChat`), ordered by seq. */
  chatMessages: ReadonlyMap<string, readonly ChatMessage[]>;
  /** Opened chats as `chat_open` answered: one older than `workspace.chats` lists still shows (ADR 0025). */
  openedChats: ReadonlyMap<string, ChatSummary>;
  raw: ReadonlyMap<string, readonly string[]>;
  /** Models the Vidar engine can use, from the accounts that are set up. */
  models: readonly ModelView[];
  /** Login flows this window started, by login id. */
  logins: ReadonlyMap<string, LoginState>;
  /** The last ledger report this window asked for (`ledger_query`). */
  ledger?: LedgerReport;
  /** Each day's Today page this window asked for (`today_get`) or the service pushed while making it. */
  today: ReadonlyMap<string, TodayView>;
  /** Recent events of each ESP device since this window connected, newest last (heartbeats included). */
  deviceEvents: ReadonlyMap<string, readonly DeviceEvent[]>;
  /** What each device printed on its USB serial port since this window opened. */
  deviceSerial: ReadonlyMap<string, readonly SerialLine[]>;
  /** The latest `agent_profiles` answer for each folder this window asked about, by canonical folder. */
  agentProfiles: ReadonlyMap<string, AgentProfiles>;
  /**
   * Asks for the profiles of `cwd` (home when absent); resolves with the canonical folder its answer is
   * kept under in `agentProfiles`, or the reason it could not be read.
   */
  listProfiles(cwd?: string): Promise<{ cwd: string } | { error: string }>;
  request(request: Request): Promise<Ack>;
  /** Loads a run's history once and keeps it current from then on. */
  openRun(runId: string): void;
  /** Loads a chat's messages once and keeps them current from then on. */
  openChat(chatId: string): void;
  reconnect(): void;
  /** Hears this window's call events (audio, transcripts) as they arrive; they are not kept. Returns the unsubscribe. */
  onCallEvent(listener: (message: CallEventMessage) => void): () => void;
  /** Hears the agent's calls into this window's CAD panes; each pane answers those for its design. */
  onCadCall(listener: (message: CadCallMessage) => void): () => void;
  /** Hears the agent's calls into this window's preview panes and changed UI pins; each pane takes its own. */
  onUi(listener: (message: UiMessage) => void): () => void;
}

/** An agent's live text in its current model call. */
export interface AgentStreamText {
  thinking: string;
  text: string;
  /** When the last piece arrived (ms). */
  at?: number;
}

/** How much of a live stream is kept: enough to read along, not a transcript. */
const STREAM_LIMIT = 6_000;

/**
 * Text that grows piece by piece while a model writes, by key. It lives outside the store's context: a
 * piece arrives many times a second, and each would redraw every component that reads the store. Only
 * the components showing that key hear it (`useDraft`, `useStream`).
 */
class LiveTexts<T> {
  #values = new Map<string, T>();
  #listeners = new Map<string, Set<() => void>>();

  get = (key: string): T | undefined => this.#values.get(key);

  /** Replaces the key's value; undefined ends it. */
  set(key: string, value: T | undefined): void {
    if (value === undefined ? !this.#values.has(key) : this.#values.get(key) === value) return;
    if (value === undefined) this.#values.delete(key);
    else this.#values.set(key, value);
    for (const listener of this.#listeners.get(key) ?? []) listener();
  }

  subscribe = (key: string, listener: () => void): (() => void) => {
    const listeners = this.#listeners.get(key) ?? new Set();
    this.#listeners.set(key, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.#listeners.delete(key);
    };
  };
}

interface Live {
  /** The answer each opened chat is writing right now, by chat id. */
  drafts: LiveTexts<string>;
  /**
   * What each agent is writing and thinking right now (`agent_stream`), by `chat:<id>` or `run:<id>`: the
   * current model call's text so far, kept until a stored message or thinking event replaces it.
   */
  streams: LiveTexts<AgentStreamText>;
  /** Distilling everything as the service last said (`fresh_start`, ADR 0049), under `FRESH_START_KEY`. */
  freshStart: LiveTexts<FreshStartProgress>;
}

const FRESH_START_KEY = "progress";
/** How often the bar may redraw while distilling everything runs. */
const FRESH_START_REDRAW_MS = 300;

/** A stored answer or thinking ends the live text it was streamed from. */
const endsStream = (event: RunEvent | undefined): boolean =>
  event?.kind === "thinking" || event?.kind === "message" || event?.kind === "status";

export interface LoginState {
  events: readonly LoginEvent[];
  done?: { ok: boolean; error?: string; accountId?: string };
}

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 15_000;
/** Raw lines kept per run in the drawer. */
const RAW_LIMIT = 2_000;
/** Events kept per device (the device pane charts its heartbeats). */
const DEVICE_EVENT_LIMIT = 300;
/** Serial lines kept per device for its pane (ADR 0035 phase 3). */
const SERIAL_LIMIT = 1_000;

const Context = createContext<ServiceStore | undefined>(undefined);
const LiveContext = createContext<Live | undefined>(undefined);

export function useStore(): ServiceStore {
  const store = useContext(Context);
  if (!store) throw new Error("useStore outside <ServiceProvider>");
  return store;
}

const noSubscription = () => () => {};

function useLive<T>(pick: (live: Live) => LiveTexts<T>, key: string | undefined): T | undefined {
  const live = useContext(LiveContext);
  if (!live) throw new Error("useLive outside <ServiceProvider>");
  const texts = pick(live);
  const subscribe = useCallback(
    (listener: () => void) => (key === undefined ? noSubscription() : texts.subscribe(key, listener)),
    [texts, key],
  );
  return useSyncExternalStore(subscribe, () => (key === undefined ? undefined : texts.get(key)));
}

/** The answer an opened chat is writing right now; redraws its caller on every piece, nothing else. */
export function useDraft(chatId: string | undefined): string | undefined {
  return useLive((live) => live.drafts, chatId);
}

/**
 * Distilling everything as the service last said (ADR 0049): like a draft it stays out of the store's
 * context, so its events redraw only the panel that shows it.
 */
export function useFreshStart(): FreshStartProgress | undefined {
  return useLive((live) => live.freshStart, FRESH_START_KEY);
}

/** What an agent (`chat:<id>` or `run:<id>`) is writing and thinking right now, as it streams. */
export function useStream(key: string | undefined): AgentStreamText | undefined {
  return useLive((live) => live.streams, key);
}

/** Merges by seq: history and live frames can overlap after a reconnect. */
function mergeBySeq<T extends { seq: number }>(current: readonly T[] | undefined, incoming: readonly T[]) {
  const bySeq = new Map((current ?? []).map((e) => [e.seq, e]));
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Saves `value` as a JSON file through the web view's own download, like a link with `download`. */
function downloadJson(fileName: string, value: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  // Characters Windows refuses in file names.
  link.download = fileName.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_");
  link.click();
  // Revoked once the download surely has the bytes; revoking at once can cancel it in some engines.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Keeps one WebSocket to the service open, retrying with exponential backoff while it is down. */
export function ServiceProvider({ children }: { children: ReactNode }) {
  const [connection, setConnection] = useState<Connection>({ state: "connecting" });
  const [workspace, setWorkspace] = useState<WorkspaceState>();
  const [events, setEvents] = useState<ReadonlyMap<string, readonly StoredRunEvent[]>>(new Map());
  const [chatMessages, setChatMessages] = useState<ReadonlyMap<string, readonly ChatMessage[]>>(new Map());
  const [live] = useState<Live>(() => ({
    drafts: new LiveTexts(),
    streams: new LiveTexts(),
    freshStart: new LiveTexts(),
  }));
  const [openedChatSummaries, setOpenedChats] = useState<ReadonlyMap<string, ChatSummary>>(new Map());
  const [raw, setRaw] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const [models, setModels] = useState<readonly ModelView[]>([]);
  const [logins, setLogins] = useState<ReadonlyMap<string, LoginState>>(new Map());
  const [ledger, setLedger] = useState<LedgerReport>();
  const [today, setToday] = useState<ReadonlyMap<string, TodayView>>(new Map());
  const [deviceEvents, setDeviceEvents] = useState<ReadonlyMap<string, readonly DeviceEvent[]>>(new Map());
  const [deviceSerial, setDeviceSerial] = useState<ReadonlyMap<string, readonly SerialLine[]>>(new Map());
  const [agentProfiles, setAgentProfiles] = useState<ReadonlyMap<string, AgentProfiles>>(new Map());
  const [generation, setGeneration] = useState(0);

  const socket = useRef<WebSocket | undefined>(undefined);
  const lastStatus = useRef<ServiceStatus | undefined>(undefined);
  /** The folder of the last `agent_profiles` answer: it arrives just before the ack of its request. */
  const lastProfiles = useRef<string | undefined>(undefined);
  const pending = useRef(new Map<string, (ack: Ack) => void>());
  /** Runs the UI has opened; their history is re-fetched after every reconnect. */
  const opened = useRef(new Set<string>());
  /** Chats the UI has opened; re-fetched after every reconnect, like runs. */
  const openedChats = useRef(new Set<string>());
  const nextId = useRef(0);
  const callListeners = useRef(new Set<(message: CallEventMessage) => void>());
  const cadListeners = useRef(new Set<(message: CadCallMessage) => void>());
  const uiListeners = useRef(new Set<(message: UiMessage) => void>());

  const sendFrame = useCallback((frame: object) => {
    const ws = socket.current;
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(frame));
    return true;
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `generation` is the manual reconnect trigger; `live` never changes.
  useEffect(() => {
    let timer: number | undefined;
    let delay = RETRY_MIN_MS;
    let stopped = false;
    /** Whether the service ever answered on this socket; a remote one refused at once may need pairing. */
    let welcomed = false;
    /** The latest `fresh_start` progress not drawn yet, and the wait before it is. */
    let freshStartNext: FreshStartProgress | undefined;
    let freshStartTimer: number | undefined;
    /** Stops waiting for a newer web app after the service refused this one's protocol. */
    let stopReloadWatch: (() => void) | undefined;
    const showFreshStart = () => {
      window.clearTimeout(freshStartTimer);
      freshStartTimer = undefined;
      live.freshStart.set(FRESH_START_KEY, freshStartNext);
    };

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
        for (const chatId of openedChats.current)
          ws.send(JSON.stringify({ type: "chat_open", id: `c${chatId}`, chatId }));
      };
      ws.onmessage = (event) => {
        const message = parseFrame(ServiceMessage, String(event.data));
        if (!message) return;
        switch (message.type) {
          case "welcome":
          case "status":
            welcomed = true;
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
              new Map(map).set(message.runId, mergeBySeq(map.get(message.runId), message.events)),
            );
            break;
          case "run_event":
            if (!opened.current.has(message.runId)) break;
            setEvents((map) =>
              new Map(map).set(message.runId, mergeBySeq<StoredRunEvent>(map.get(message.runId), [message])),
            );
            if (endsStream(message.event) && message.event.kind !== "status")
              live.streams.set(`run:${message.runId}`, undefined);
            else if (message.event.kind === "status" && message.event.status !== "working")
              live.streams.set(`run:${message.runId}`, undefined);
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
              stopReloadWatch ??= reloadOnNewBuild();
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
          case "chat_history": {
            const { chatId, draft, chat } = message;
            if (chat) setOpenedChats((map) => new Map(map).set(chatId, chat));
            setChatMessages((map) => new Map(map).set(chatId, mergeBySeq(map.get(chatId), message.messages)));
            live.drafts.set(chatId, draft);
            break;
          }
          case "chat_message": {
            const { chatId } = message;
            if (!openedChats.current.has(chatId)) break;
            setChatMessages((map) =>
              new Map(map).set(chatId, mergeBySeq(map.get(chatId), [message.message])),
            );
            // A stored message ends (or starts) an answer: the draft it was built from is over.
            live.drafts.set(chatId, undefined);
            if (message.message.role === "assistant" || endsStream(message.message.event))
              live.streams.set(`chat:${chatId}`, undefined);
            break;
          }
          case "chat_delta":
            if (!openedChats.current.has(message.chatId)) break;
            live.drafts.set(message.chatId, (live.drafts.get(message.chatId) ?? "") + message.text);
            break;
          case "chat_deleted":
            openedChats.current.delete(message.chatId);
            setOpenedChats((map) => {
              if (!map.has(message.chatId)) return map;
              const next = new Map(map);
              next.delete(message.chatId);
              return next;
            });
            setChatMessages((map) => {
              const next = new Map(map);
              next.delete(message.chatId);
              return next;
            });
            break;
          case "ledger_report":
            setLedger(message.report);
            break;
          case "today":
            setToday((map) => new Map(map).set(message.view.day, message.view));
            break;
          case "fresh_start":
            // At most a few redraws a second while it runs; the end at once.
            freshStartNext = message.progress;
            if (message.progress.state !== "running") showFreshStart();
            else freshStartTimer ??= window.setTimeout(showFreshStart, FRESH_START_REDRAW_MS);
            break;
          case "pong":
            break;
          case "call_event":
            for (const listener of callListeners.current) listener(message);
            break;
          case "cad_call":
            for (const listener of cadListeners.current) listener(message);
            break;
          case "ui_call":
          case "ui_pins":
          case "ui_flows":
            for (const listener of uiListeners.current) listener(message);
            break;
          case "agent_stream": {
            const streamKey = `${message.target.kind}:${message.target.id}`;
            const { stream, text } = message;
            const current = live.streams.get(streamKey) ?? { thinking: "", text: "" };
            live.streams.set(streamKey, {
              ...current,
              [stream]: (current[stream] + text).slice(-STREAM_LIMIT),
              at: Date.now(),
            });
            break;
          }
          case "device_event":
            setDeviceEvents((map) =>
              new Map(map).set(message.deviceId, [
                ...(map.get(message.deviceId) ?? []).slice(-(DEVICE_EVENT_LIMIT - 1)),
                message.event,
              ]),
            );
            break;
          case "device_serial":
            setDeviceSerial((map) =>
              new Map(map).set(
                message.deviceId,
                [...(map.get(message.deviceId) ?? []), ...message.lines].slice(-SERIAL_LIMIT),
              ),
            );
            break;
          case "agent_profiles": {
            const { type: _type, ...answer } = message;
            lastProfiles.current = answer.cwd;
            setAgentProfiles((map) => new Map(map).set(answer.cwd, answer));
            break;
          }
          case "layout_template":
            downloadJson(`${message.name}.vidar-layout.json`, {
              name: message.name,
              layout: message.layout,
            });
            break;
        }
      };
      ws.onclose = () => {
        failPending(t("Lost the connection to the service."));
        if (stopped) return;
        setConnection({ state: "retrying", retryAt: Date.now() + delay, lastStatus: lastStatus.current });
        timer = window.setTimeout(open, delay);
        delay = Math.min(delay * 2, RETRY_MAX_MS);
        // A device whose token was revoked (or never set) is sent to the pairing page instead.
        if (!welcomed)
          void pairAgainIfUnpaired().then((leaving) => {
            if (!leaving) return;
            stopped = true;
            window.clearTimeout(timer);
          });
        welcomed = false;
      };
    };
    open();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.clearTimeout(freshStartTimer);
      stopReloadWatch?.();
      socket.current?.close();
    };
  }, [generation]);

  const request = useCallback(
    (body: Request): Promise<Ack> => {
      const id = `r${++nextId.current}`;
      const { promise, resolve } = Promise.withResolvers<Ack>();
      if (!sendFrame({ ...body, id })) {
        resolve({ type: "ack", id, ok: false, error: t("Not connected to the service.") });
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

  const openChat = useCallback(
    (chatId: string) => {
      if (openedChats.current.has(chatId)) return;
      openedChats.current.add(chatId);
      void request({ type: "chat_open", chatId });
    },
    [request],
  );

  const listProfiles = useCallback(
    async (cwd?: string) => {
      const ack = await request({ type: "agent_profiles_list", ...(cwd ? { cwd } : {}) });
      const answered = lastProfiles.current;
      if (!ack.ok || answered === undefined)
        return { error: ack.error ?? t("The profiles could not be listed.") };
      return { cwd: answered };
    },
    [request],
  );

  const reconnect = useCallback(() => setGeneration((value) => value + 1), []);

  const onCallEvent = useCallback((listener: (message: CallEventMessage) => void) => {
    callListeners.current.add(listener);
    return () => {
      callListeners.current.delete(listener);
    };
  }, []);

  const onCadCall = useCallback((listener: (message: CadCallMessage) => void) => {
    cadListeners.current.add(listener);
    return () => {
      cadListeners.current.delete(listener);
    };
  }, []);

  const onUi = useCallback((listener: (message: UiMessage) => void) => {
    uiListeners.current.add(listener);
    return () => {
      uiListeners.current.delete(listener);
    };
  }, []);

  return (
    <LiveContext.Provider value={live}>
      <Context.Provider
        value={{
          connection,
          workspace,
          events,
          chatMessages,
          openedChats: openedChatSummaries,
          raw,
          models,
          logins,
          ledger,
          today,
          deviceEvents,
          deviceSerial,
          agentProfiles,
          listProfiles,
          request,
          openRun,
          openChat,
          reconnect,
          onCallEvent,
          onCadCall,
          onUi,
        }}
      >
        {children}
      </Context.Provider>
    </LiveContext.Provider>
  );
}
