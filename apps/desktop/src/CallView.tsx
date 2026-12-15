/**
 * A call with a chat's agent: what was said and answered since the call started, the status, the
 * approval or question waiting (answer by voice or tap), and the controls: hands-free or push to talk,
 * and hanging up. Full screen on a phone, a floating panel on the desktop.
 */
import type { ChatSummary } from "@vidar/protocol";
import { type CSSProperties, useEffect, useState, useSyncExternalStore } from "react";
import { ApprovalButtons } from "./ApprovalButtons.tsx";
import type { CallClient, CallSnapshot } from "./call.ts";
import { msg, t } from "./i18n.tsx";
import { PhoneIcon } from "./icons.tsx";
import { useDraft, useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

function statusText(snapshot: CallSnapshot): string {
  if (snapshot.state === "ended") return t("Call ended");
  if (snapshot.state === "connecting") return t("Connecting…");
  if (snapshot.talking) return t("Listening to you…");
  if (snapshot.playing) return t("Speaking — talk to interrupt");
  switch (snapshot.state) {
    case "listening":
      return snapshot.mode === "push" ? t("Hold the button and talk") : t("Go ahead, I'm listening");
    case "transcribing":
      return t("Writing down what you said…");
    case "thinking":
      return t("Working on it…");
    case "waiting":
      return t("Waiting for your answer");
    case "speaking":
      return t("Answering…");
  }
}

export function CallView({
  chat,
  call,
  onClose,
}: {
  chat: ChatSummary;
  call: CallClient;
  onClose: () => void;
}) {
  const { chatMessages, request } = useStore();
  const snapshot = useSyncExternalStore(call.subscribe, call.snapshot);
  const messages = chatMessages.get(chat.id);
  // Only what was said during this call; the chat keeps the rest.
  const [since] = useState(() => messages?.at(-1)?.seq ?? 0);
  const transcript = (messages ?? []).filter(
    (m) => m.seq > since && (m.role === "user" || m.role === "assistant") && m.text,
  );
  const draft = useDraft(chat.id);
  const approval = chat.pendingApprovals[0];
  const question = chat.pendingQuestions[0];
  const reply = useAction((answer: string) =>
    request({ type: "chat_reply_question", chatId: chat.id, questionId: question?.questionId ?? "", answer }),
  );
  const ended = snapshot.state === "ended";

  // Escape hangs up, like closing any dialog.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="palette-layer call-layer">
      <button
        type="button"
        className="palette-backdrop"
        aria-label={t("End call")}
        tabIndex={-1}
        onClick={onClose}
      />
      <section className="call-view" role="dialog" aria-modal="true" aria-labelledby="call-title">
        <header className="call-head">
          <PhoneIcon />
          <h2 className="call-title" id="call-title">
            {chat.title}
          </h2>
          <span
            className="call-status"
            data-state={ended ? "ended" : snapshot.talking ? "talking" : snapshot.state}
          >
            {statusText(snapshot)}
          </span>
        </header>

        <ol className="call-transcript" aria-live="polite">
          {transcript.length === 0 && !draft && (
            <li className="muted">
              {snapshot.mode === "push"
                ? t("Hold the button below while you talk.")
                : t("Talk when you are ready; a pause ends what you said.")}{" "}
              {t("The agent has the same tools as in the chat, and asks before it changes anything.")}
            </li>
          )}
          {transcript.map((m) => (
            <li key={m.seq} className={`call-line call-line-${m.role}`}>
              {m.text}
            </li>
          ))}
          {draft && chat.status === "working" && <li className="call-line call-line-assistant">{draft}</li>}
          {snapshot.talking && <li className="call-line call-line-user muted">…</li>}
          {!snapshot.talking && snapshot.state === "transcribing" && snapshot.heard && (
            <li className="call-line call-line-user muted">{snapshot.heard}</li>
          )}
        </ol>

        {approval && (
          <div className="approval-card" data-pending="true">
            <div className="approval-head">
              <strong>{t("Allow this?")}</strong>
              <span className="muted">{t("{tool} · say “allow” or “deny”", { tool: approval.tool })}</span>
            </div>
            <pre className="approval-summary">{approval.summary}</pre>
            <ApprovalButtons
              answer={(allow) => ({
                type: "chat_answer",
                chatId: chat.id,
                approvalId: approval.approvalId,
                allow,
              })}
            />
          </div>
        )}
        {!approval && question && (
          <div className="approval-card" data-pending="true">
            <strong>{question.question}</strong>
            <div className="approval-actions">
              {question.options.map((option) => (
                <button
                  key={option}
                  type="button"
                  className="button button-secondary button-small"
                  disabled={reply.busy}
                  onClick={() => void reply.trigger(option)}
                >
                  {option}
                </button>
              ))}
            </div>
            {reply.error && (
              <span className="inline-error" role="alert">
                {reply.error}
              </span>
            )}
          </div>
        )}

        {snapshot.error && (
          <p className="inline-error" role="alert">
            {snapshot.error}
          </p>
        )}

        <div className="call-controls">
          <div className="segmented" role="radiogroup" aria-label={t("How you talk")}>
            {(
              [
                ["hands-free", msg("Hands-free")],
                ["push", msg("Push to talk")],
              ] as const
            ).map(([mode, label]) => (
              <label key={mode} className="segment">
                <input
                  type="radio"
                  name="call-mode"
                  checked={snapshot.mode === mode}
                  disabled={ended}
                  onChange={() => call.setMode(mode)}
                />
                {t(label)}
              </label>
            ))}
          </div>
          <button
            type="button"
            className="call-talk"
            data-talking={snapshot.talking ? "true" : undefined}
            disabled={ended || snapshot.state === "connecting"}
            style={{ "--level": snapshot.level } as CSSProperties}
            aria-label={
              snapshot.mode === "push"
                ? t("Hold to talk")
                : snapshot.playing
                  ? t("Stop the answer")
                  : t("Microphone")
            }
            onPointerDown={(event) => {
              if (snapshot.mode !== "push") return;
              event.currentTarget.setPointerCapture(event.pointerId);
              call.press();
            }}
            onPointerUp={() => call.release()}
            onPointerCancel={() => call.release()}
            onClick={() => {
              if (snapshot.mode === "hands-free") call.interrupt();
            }}
            onKeyDown={(event) => {
              if (snapshot.mode === "push" && (event.key === " " || event.key === "Enter") && !event.repeat) {
                event.preventDefault();
                call.press();
              }
            }}
            onKeyUp={(event) => {
              if (event.key === " " || event.key === "Enter") call.release();
            }}
          >
            {snapshot.mode === "push"
              ? snapshot.talking
                ? t("Talking…")
                : t("Hold to talk")
              : snapshot.playing
                ? t("Stop")
                : t("Listening")}
          </button>
          <button type="button" className="button button-primary call-end" onClick={onClose}>
            {ended ? t("Close") : t("End call")}
          </button>
        </div>
      </section>
    </div>
  );
}
