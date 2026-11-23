/**
 * Consultations between this computer and the computers it is linked with (a worker, or the main service
 * this one works for). Both ends run this class: `ask` sends one bounded question and waits for its reply,
 * `receive` handles the frames that arrive, answering questions with a read-only session in one of the
 * folders the asking computer may consult.
 *
 * Every frame carries the consultation's id (the correlation id); a reply or cancel counts only on the link
 * it belongs to. Deadlines run on both ends, and a dropped link fails everything that crossed it.
 */
import { answerConsultation } from "@cockpit/harness";
import type { Llm } from "@cockpit/llm";
import {
  CONSULT_DEADLINE_MS,
  type ConsultAsk,
  type ConsultCancel,
  type ConsultReply,
  type MachineFolder,
} from "@cockpit/protocol";
import { pathKey } from "./projects.ts";

export type ConsultFrame = ConsultAsk | ConsultReply | ConsultCancel;
export type SendConsultFrame = (frame: ConsultFrame) => void;

/** Questions one linked computer may have answered here at the same time; more are refused. */
export const ANSWERING_PER_PEER = 2;
const ERROR_CHARS = 500;

interface Answering {
  peer: string;
  abort: AbortController;
}

interface Asking {
  peer: string;
  settle(error: Error | undefined, answer?: string): void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Consultations {
  readonly #llm: Llm;
  readonly #deadlineMs: number;
  readonly #answering = new Map<string, Answering>();
  readonly #asking = new Map<string, Asking>();

  /** `llm` is the metered one: answers are counted and held to budgets like any call. */
  constructor(llm: Llm, deadlineMs = CONSULT_DEADLINE_MS) {
    this.#llm = llm;
    this.#deadlineMs = deadlineMs;
  }

  /** Asks `peer` one question about `folder`; resolves with its answer, rejects with a reason for the model. */
  ask(
    peer: string,
    send: SendConsultFrame,
    request: { folder: string; question: string; model: string },
    signal: AbortSignal,
  ): Promise<string> {
    const consultId = crypto.randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const cancel = () => send({ type: "consult_cancel", consultId });
    const onAbort = () => {
      cancel();
      settle(new Error("The consultation was stopped."));
    };
    const timer = setTimeout(() => {
      cancel();
      settle(new Error(`No answer within ${Math.round(this.#deadlineMs / 1000)} seconds.`));
    }, this.#deadlineMs);
    const settle = (error: Error | undefined, answer?: string) => {
      if (!this.#asking.delete(consultId)) return;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve(answer ?? "");
    };
    this.#asking.set(consultId, { peer, settle });
    if (signal.aborted) {
      settle(new Error("The consultation was stopped."));
      return promise;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    send({ type: "consult", consultId, ...request, deadlineMs: this.#deadlineMs });
    return promise;
  }

  /** A frame from `peer`; `send` goes back to it; `folders` are the ones it may consult here. */
  receive(
    peer: string,
    frame: ConsultFrame,
    send: SendConsultFrame,
    folders: readonly MachineFolder[],
  ): void {
    switch (frame.type) {
      case "consult_reply": {
        const asking = this.#asking.get(frame.consultId);
        if (asking?.peer !== peer) return;
        asking.settle(
          frame.ok ? undefined : new Error(frame.error ?? "The other computer refused."),
          frame.answer ?? "",
        );
        return;
      }
      case "consult_cancel": {
        const answering = this.#answering.get(frame.consultId);
        if (answering?.peer === peer) answering.abort.abort();
        return;
      }
      case "consult":
        void this.#answer(peer, frame, send, folders);
        return;
    }
  }

  async #answer(
    peer: string,
    ask: ConsultAsk,
    send: SendConsultFrame,
    folders: readonly MachineFolder[],
  ): Promise<void> {
    const { consultId } = ask;
    const refuse = (error: string) =>
      send({ type: "consult_reply", consultId, ok: false, error: error.slice(0, ERROR_CHARS) });
    // A repeated id is a replay or a confused peer: the first one is the only one answered.
    if (this.#answering.has(consultId)) return;
    const folder = folders.find((f) => pathKey(f.path) === pathKey(ask.folder));
    if (!folder) return refuse("That folder is not open for consultation on this computer.");
    if ([...this.#answering.values()].filter((a) => a.peer === peer).length >= ANSWERING_PER_PEER)
      return refuse(`This computer is already answering ${ANSWERING_PER_PEER} questions; ask again later.`);
    const abort = new AbortController();
    this.#answering.set(consultId, { peer, abort });
    const timer = setTimeout(() => abort.abort(), Math.min(ask.deadlineMs, this.#deadlineMs));
    try {
      const answer = await answerConsultation(
        this.#llm,
        { sessionId: `consult:${consultId}`, cwd: folder.path, model: ask.model, question: ask.question },
        abort.signal,
      );
      send({ type: "consult_reply", consultId, ok: true, answer });
    } catch (error) {
      refuse(message(error));
    } finally {
      clearTimeout(timer);
      this.#answering.delete(consultId);
    }
  }

  /** The link to `peer` is gone: its questions here stop, and questions to it fail with `reason`. */
  drop(peer: string, reason: string): void {
    for (const answering of this.#answering.values()) if (answering.peer === peer) answering.abort.abort();
    for (const asking of [...this.#asking.values()])
      if (asking.peer === peer) asking.settle(new Error(reason));
  }

  /** The service stops: every answering session ends; questions out fail. */
  stop(): void {
    for (const answering of this.#answering.values()) answering.abort.abort();
    for (const asking of [...this.#asking.values()])
      asking.settle(new Error("This computer's service stopped."));
  }
}
