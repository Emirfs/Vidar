/**
 * The app's side of the CAD pane's bridge (ADR 0023). The pane frames the service's `/cad/host`, which
 * frames SolidCraft's editor and relays calls to its `window.solidcraft` API over `postMessage`. Every
 * message carries `cockpitCad: 1`; only messages from that frame's window and the service's origin count.
 */
import type { DesignAnchor, Point3 } from "@cockpit/protocol";
import { t } from "./i18n.tsx";

/** A call to the host page; `op` names what to do (see `apps/service/src/cad-host.ts`). */
export type CadOp =
  | { op: "request"; method: string; params?: unknown }
  | { op: "execute"; command: string; params?: unknown }
  | { op: "commands" }
  | { op: "capture"; maxWidth?: number }
  /** Model geometry under points of the pane, in CSS pixels from its top left. */
  | { op: "pick"; points: [number, number][] }
  /** Where model points are on the pane, in CSS pixels; null for one off screen. */
  | { op: "at"; points: [number, number, number][] };

export type CadHostState = "loading" | "ready";

interface HostReply {
  cockpitCad: 1;
  id?: number;
  ok?: boolean;
  result?: unknown;
  error?: string;
  event?: CadHostState;
}

/** A message from the host page, or undefined for anything else posted to this window. */
export function hostReply(data: unknown): HostReply | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const message = data as Record<string, unknown>;
  if (message.cockpitCad !== 1) return undefined;
  if (message.event !== undefined && message.event !== "loading" && message.event !== "ready")
    return undefined;
  if (message.id !== undefined && typeof message.id !== "number") return undefined;
  return message as unknown as HostReply;
}

/** How long a call may take before it is given up; a batch of the agent's may run for minutes. */
export const CAD_CALL_TIMEOUT_MS = 10 * 60_000;

export class CadBridge {
  readonly #frame: HTMLIFrameElement;
  readonly #origin: string;
  readonly #onState: (state: CadHostState) => void;
  readonly #pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number }
  >();
  #next = 1;
  #state: CadHostState | undefined;
  #hello: number | undefined;
  readonly #listener = (event: MessageEvent) => this.#receive(event);

  constructor(frame: HTMLIFrameElement, origin: string, onState: (state: CadHostState) => void) {
    this.#frame = frame;
    this.#origin = origin;
    this.#onState = onState;
    window.addEventListener("message", this.#listener);
    // The host may not have loaded yet: greet it until it answers.
    this.#hello = window.setInterval(() => this.#post({ op: "hello" }), 300);
    this.#post({ op: "hello" });
  }

  get ready(): boolean {
    return this.#state === "ready";
  }

  /** Runs one call in the editor; rejects with the editor's own error text. */
  call<T = unknown>(op: CadOp, timeoutMs = CAD_CALL_TIMEOUT_MS): Promise<T> {
    if (!this.ready) return Promise.reject(new Error(t("SolidCraft is still starting.")));
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(t("SolidCraft did not answer in time.")));
      }, timeoutMs);
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.#post({ ...op, id });
    });
  }

  /** `request` of a control method, the usual call. */
  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    return this.call<T>({ op: "request", method, ...(params === undefined ? {} : { params }) });
  }

  dispose(): void {
    window.removeEventListener("message", this.#listener);
    if (this.#hello !== undefined) window.clearInterval(this.#hello);
    for (const { reject, timer } of this.#pending.values()) {
      window.clearTimeout(timer);
      reject(new Error(t("The CAD pane closed.")));
    }
    this.#pending.clear();
  }

  #post(message: Record<string, unknown>): void {
    this.#frame.contentWindow?.postMessage({ cockpitCad: 1, ...message }, this.#origin);
  }

  #receive(event: MessageEvent): void {
    if (event.source !== this.#frame.contentWindow || event.origin !== this.#origin) return;
    const reply = hostReply(event.data);
    if (!reply) return;
    if (reply.event) {
      if (this.#hello !== undefined) {
        window.clearInterval(this.#hello);
        this.#hello = undefined;
      }
      if (reply.event !== this.#state) {
        this.#state = reply.event;
        this.#onState(reply.event);
      }
      return;
    }
    if (reply.id === undefined) return;
    const pending = this.#pending.get(reply.id);
    if (!pending) return;
    this.#pending.delete(reply.id);
    window.clearTimeout(pending.timer);
    if (reply.ok) pending.resolve(reply.result);
    else pending.reject(new Error(reply.error ?? t("SolidCraft refused the call.")));
  }
}

interface PickHit {
  body?: string;
  face?: number;
  edge?: number;
  point?: number[];
  normal?: number[];
}

const point3 = (value: unknown): Point3 | undefined =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every((n) => typeof n === "number" && Number.isFinite(n))
    ? [value[0], value[1], value[2]]
    : undefined;

/** The anchor of a pick's first hit, or undefined where the click met nothing. */
export function anchorOf(pick: unknown): DesignAnchor | undefined {
  const hits = (pick as { hits?: unknown[] } | undefined)?.hits;
  const hit = (Array.isArray(hits) ? hits[0] : undefined) as PickHit | null | undefined;
  const at = point3(hit?.point);
  if (!hit || !at) return undefined;
  const normal = point3(hit.normal);
  return {
    point: at,
    ...(normal ? { normal } : {}),
    ...(typeof hit.body === "string" ? { body: hit.body } : {}),
    ...(typeof hit.face === "number" ? { face: hit.face } : {}),
    ...(typeof hit.edge === "number" ? { edge: hit.edge } : {}),
  };
}
