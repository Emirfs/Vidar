/** The read-only session that answers another computer's consultation (see consult.ts). */
import type { Llm } from "@cockpit/llm";
import { CONSULT_ANSWER_CHARS } from "@cockpit/protocol";
import { startAgent } from "./engine.ts";

export interface ConsultStart {
  /** `consult:<consultId>`: how the ledger files the calls. */
  sessionId: string;
  /** Canonical absolute folder the answering session reads. */
  cwd: string;
  model: string;
  question: string;
}

/**
 * Answers one consultation with a read-only session in `cwd`; resolves with its final answer, cut to
 * `CONSULT_ANSWER_CHARS`. `signal` (cancel, deadline) stops the session and rejects.
 */
export function answerConsultation(llm: Llm, start: ConsultStart, signal: AbortSignal): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  let answer = "";
  let lastError: string | undefined;
  let settled = false;
  const settle = (error?: string) => {
    if (settled) return;
    settled = true;
    signal.removeEventListener("abort", onAbort);
    void handle.stop();
    if (error !== undefined) reject(new Error(error));
    else if (answer === "") reject(new Error(lastError ?? "The other agent stopped without an answer."));
    else
      resolve(
        answer.length <= CONSULT_ANSWER_CHARS ? answer : `${answer.slice(0, CONSULT_ANSWER_CHARS - 1)}…`,
      );
  };
  const onAbort = () => settle("The consultation was cancelled.");
  const handle = startAgent(
    llm,
    {
      sessionId: start.sessionId,
      cwd: start.cwd,
      model: start.model,
      mode: "consult",
      prompt: start.question,
    },
    {
      emit: (event) => {
        if (event.kind === "error") lastError = event.message;
        // Status changes can come from inside `startAgent` (a bad model): settle once `handle` exists.
        if (event.kind === "status" && (event.status === "idle" || event.status === "failed")) {
          const detail = event.status === "failed" ? (event.detail ?? lastError ?? "failed") : undefined;
          queueMicrotask(() => settle(detail));
        }
      },
      raw: () => {},
      conversation: (change) => {
        if (change.kind !== "message" || change.message.role !== "assistant") return;
        // Only a message without tool calls is a final answer; text written before tools is not.
        const content = change.message.content;
        answer = content.some((block) => block.type === "toolCall")
          ? ""
          : content
              .flatMap((block) => (block.type === "text" ? [block.text] : []))
              .join("\n")
              .trim();
      },
    },
  );
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  return promise;
}
