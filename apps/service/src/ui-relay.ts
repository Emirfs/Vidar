/**
 * The agent's way into a conversation's preview pane (ADR 0026, phase 2), as `CadRelay` is for designs.
 * The pane that shows a conversation's preview attaches it (`ui_attach`); the agent's calls go to the window
 * that attached last (`ui_call`) and wait for its `ui_result`. A window that closes ends its calls with an
 * error; nothing is retried, since a click may have happened.
 */
import type { UiCall } from "@cockpit/protocol";
import { RequestError } from "./runs.ts";

/** How long one call may take: `wait` takes up to a minute, the rest far less. */
export const UI_CALL_TIMEOUT_MS = 90_000;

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

export type UiCallSend<Socket> = (
  socket: Socket,
  message: { callId: string; conversation: string; call: UiCall },
) => void;

export class UiRelay<Socket> {
  readonly #send: UiCallSend<Socket>;
  /** Each conversation's attached windows, the latest last. */
  readonly #holders = new Map<string, Socket[]>();
  readonly #pending = new Map<string, Pending<Socket>>();
  readonly #waiters = new Map<string, Set<Waiter>>();

  constructor(send: UiCallSend<Socket>) {
    this.#send = send;
  }

  attach(socket: Socket, conversation: string): void {
    const list = (this.#holders.get(conversation) ?? []).filter((s) => s !== socket);
    list.push(socket);
    this.#holders.set(conversation, list);
    for (const waiter of this.#waiters.get(conversation) ?? []) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
    this.#waiters.delete(conversation);
  }

  detach(socket: Socket, conversation: string): void {
    const list = (this.#holders.get(conversation) ?? []).filter((s) => s !== socket);
    if (list.length > 0) this.#holders.set(conversation, list);
    else this.#holders.delete(conversation);
  }

  /** A window went away: it holds nothing, and its calls in flight fail. */
  closed(socket: Socket): void {
    for (const conversation of [...this.#holders.keys()]) this.detach(socket, conversation);
    for (const [callId, pending] of this.#pending) {
      if (pending.socket !== socket) continue;
      this.#pending.delete(callId);
      clearTimeout(pending.timer);
      pending.reject(
        new RequestError(
          "The window with the preview closed before it answered; the step may or may not have happened. Look at the page again before you go on.",
        ),
      );
    }
  }

  held(conversation: string): boolean {
    return (this.#holders.get(conversation)?.length ?? 0) > 0;
  }

  /** Resolves once a window's pane holds `conversation`'s preview, or rejects after `ms`. */
  waitForHolder(conversation: string, ms: number, signal?: AbortSignal): Promise<void> {
    if (this.held(conversation)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiters = this.#waiters.get(conversation) ?? new Set<Waiter>();
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          waiters.delete(waiter);
          reject(new RequestError("No preview pane opened in time."));
        }, ms),
      };
      waiters.add(waiter);
      this.#waiters.set(conversation, waiters);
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

  /** Runs one call in the pane that holds `conversation`'s preview. */
  call(conversation: string, call: UiCall, timeoutMs = UI_CALL_TIMEOUT_MS): Promise<unknown> {
    const socket = this.#holders.get(conversation)?.at(-1);
    if (socket === undefined)
      return Promise.reject(new RequestError("No preview pane is open for this conversation."));
    const callId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(callId);
        reject(new RequestError("The preview pane did not answer in time; the step may still be running."));
      }, timeoutMs);
      this.#pending.set(callId, { socket, resolve, reject, timer });
      this.#send(socket, { callId, conversation, call });
    });
  }

  /** A window's answer; one from another window than the call went to is ignored. */
  result(socket: Socket, answer: { callId: string; ok: boolean; result?: unknown; error?: string }): void {
    const pending = this.#pending.get(answer.callId);
    if (!pending || pending.socket !== socket) return;
    this.#pending.delete(answer.callId);
    clearTimeout(pending.timer);
    if (answer.ok) pending.resolve(answer.result);
    else pending.reject(new RequestError(answer.error ?? "The page refused the step."));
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
