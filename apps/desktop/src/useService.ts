import {
  DEFAULT_SERVICE_PORT,
  PROTOCOL_VERSION,
  parseFrame,
  ServiceMessage,
  type ServiceStatus,
} from "@cockpit/protocol";
import { useCallback, useEffect, useRef, useState } from "react";

export type Connection =
  | { state: "connecting" }
  | { state: "connected"; status: ServiceStatus }
  | { state: "retrying"; retryAt: number; lastStatus?: ServiceStatus }
  /** The service speaks another protocol version; retrying cannot help until one side is updated. */
  | { state: "incompatible"; reason: string };

export const SERVICE_URL: string =
  import.meta.env.VITE_COCKPIT_URL ?? `ws://127.0.0.1:${DEFAULT_SERVICE_PORT}`;

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 15_000;

/** Keeps one WebSocket to the service open, retrying with exponential backoff while it is down. */
export function useService(): { connection: Connection; reconnect: () => void } {
  const [connection, setConnection] = useState<Connection>({ state: "connecting" });
  const [generation, setGeneration] = useState(0);
  const lastStatus = useRef<ServiceStatus | undefined>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `generation` is the manual reconnect trigger.
  useEffect(() => {
    let socket: WebSocket | undefined;
    let timer: number | undefined;
    let delay = RETRY_MIN_MS;
    let stopped = false;

    const open = () => {
      setConnection({ state: "connecting" });
      socket = new WebSocket(SERVICE_URL);
      socket.onopen = () =>
        socket?.send(JSON.stringify({ type: "hello", protocolVersion: PROTOCOL_VERSION, client: "desktop" }));
      socket.onmessage = (event) => {
        const message = parseFrame(ServiceMessage, String(event.data));
        if (!message) return;
        if (message.type === "welcome" || message.type === "status") {
          delay = RETRY_MIN_MS;
          lastStatus.current = message.status;
          setConnection({ state: "connected", status: message.status });
        } else if (message.type === "error" && message.code === "protocol_mismatch") {
          stopped = true;
          setConnection({ state: "incompatible", reason: message.message });
        }
      };
      socket.onclose = () => {
        if (stopped) return;
        setConnection({ state: "retrying", retryAt: Date.now() + delay, lastStatus: lastStatus.current });
        timer = window.setTimeout(open, delay);
        delay = Math.min(delay * 2, RETRY_MAX_MS);
      };
    };
    open();

    return () => {
      stopped = true;
      clearTimeout(timer);
      socket?.close();
    };
  }, [generation]);

  const reconnect = useCallback(() => setGeneration((value) => value + 1), []);
  return { connection, reconnect };
}
