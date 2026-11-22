/**
 * A one-reader event channel for a model call: the producer pushes events as they arrive, the caller iterates
 * them, and `result()` resolves with the final message once the producer ends.
 */
import type { AssistantMessage, AssistantMessageEvent } from "./messages.ts";

export class EventChannel implements AsyncIterable<AssistantMessageEvent> {
  readonly #queue: AssistantMessageEvent[] = [];
  #wake: (() => void) | undefined;
  #ended = false;
  readonly #final = Promise.withResolvers<AssistantMessage>();

  push(event: AssistantMessageEvent): void {
    if (this.#ended) return;
    this.#queue.push(event);
    this.#wake?.();
  }

  /** Ends the stream; later pushes are dropped. */
  end(message: AssistantMessage): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#final.resolve(message);
    this.#wake?.();
  }

  result(): Promise<AssistantMessage> {
    return this.#final.promise;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
    while (true) {
      const next = this.#queue.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.#ended) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      this.#wake = resolve;
      await promise;
    }
  }
}

/** The final message an event carries, if it is the last one of a call. */
export function finalMessage(event: AssistantMessageEvent): AssistantMessage | undefined {
  if (event.type === "done") return event.message;
  if (event.type === "error") return event.error;
  return undefined;
}
