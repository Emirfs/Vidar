/**
 * The agent's way into a design's live session (ADR 0023, phase 2). A design's live session is the CAD pane
 * that holds it, in some window; that window attaches the design (`cad_attach`) once its editor has loaded
 * it. The agent's calls go to the window that attached last (`cad_call`) and wait for its `cad_result`.
 * A window that closes ends its calls with an error; nothing is retried, since a call may have run.
 */
import type { CadCall } from "@cockpit/protocol";
import { RequestError } from "./runs.ts";

/** How long a call may take: an engine command or batch may rebuild a large design. */
export const CAD_CALL_TIMEOUT_MS = 10 * 60_000;

interface Pending<Socket> {
  socket: Socket;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class CadRelay<Socket> {
  readonly #send: (socket: Socket, message: { callId: string; designId: string; call: CadCall }) => void;
  /** Each design's attached windows, the latest last. */
  readonly #holders = new Map<string, Socket[]>();
  readonly #pending = new Map<string, Pending<Socket>>();
  readonly #waiters = new Map<string, Set<Waiter>>();

  constructor(send: (socket: Socket, message: { callId: string; designId: string; call: CadCall }) => void) {
    this.#send = send;
  }

  attach(socket: Socket, designId: string): void {
    const list = (this.#holders.get(designId) ?? []).filter((s) => s !== socket);
    list.push(socket);
    this.#holders.set(designId, list);
    for (const waiter of this.#waiters.get(designId) ?? []) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
    this.#waiters.delete(designId);
  }

  detach(socket: Socket, designId: string): void {
    const list = (this.#holders.get(designId) ?? []).filter((s) => s !== socket);
    if (list.length > 0) this.#holders.set(designId, list);
    else this.#holders.delete(designId);
  }

  /** A window went away: it holds nothing, and its calls in flight fail. */
  closed(socket: Socket): void {
    for (const designId of [...this.#holders.keys()]) this.detach(socket, designId);
    for (const [callId, pending] of this.#pending) {
      if (pending.socket !== socket) continue;
      this.#pending.delete(callId);
      clearTimeout(pending.timer);
      pending.reject(
        new RequestError(
          "The window with the CAD pane closed before it answered; the call may or may not have run. Look at the design before you try again.",
        ),
      );
    }
  }

  held(designId: string): boolean {
    return (this.#holders.get(designId)?.length ?? 0) > 0;
  }

  /** Resolves once a window holds `designId`, or rejects after `ms`. */
  waitForHolder(designId: string, ms: number, signal?: AbortSignal): Promise<void> {
    if (this.held(designId)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiters = this.#waiters.get(designId) ?? new Set<Waiter>();
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          waiters.delete(waiter);
          reject(new RequestError("No CAD pane opened this design in time."));
        }, ms),
      };
      waiters.add(waiter);
      this.#waiters.set(designId, waiters);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(waiter.timer);
          waiters.delete(waiter);
          reject(new RequestError("Stopped."));
        },
        { once: true },
      );
    });
  }

  /** Runs one call in the pane that holds `designId`. */
  call(designId: string, call: CadCall, timeoutMs = CAD_CALL_TIMEOUT_MS): Promise<unknown> {
    const socket = this.#holders.get(designId)?.at(-1);
    if (socket === undefined) return Promise.reject(new RequestError("No CAD pane holds this design."));
    const callId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(callId);
        reject(new RequestError("The CAD pane did not answer in time; the call may still be running."));
      }, timeoutMs);
      this.#pending.set(callId, { socket, resolve, reject, timer });
      this.#send(socket, { callId, designId, call });
    });
  }

  /** A window's answer; one from another window than the call went to is ignored. */
  result(socket: Socket, answer: { callId: string; ok: boolean; result?: unknown; error?: string }): void {
    const pending = this.#pending.get(answer.callId);
    if (!pending || pending.socket !== socket) return;
    this.#pending.delete(answer.callId);
    clearTimeout(pending.timer);
    if (answer.ok) pending.resolve(answer.result);
    else pending.reject(new RequestError(answer.error ?? "SolidCraft refused the call."));
  }

  stop(): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new RequestError("The service is stopping."));
    }
    this.#pending.clear();
    for (const waiters of this.#waiters.values())
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(new RequestError("The service is stopping."));
      }
    this.#waiters.clear();
  }
}
