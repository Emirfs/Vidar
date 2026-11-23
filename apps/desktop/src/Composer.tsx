/**
 * The message box of every conversation: the start screen, a chat and an agent run. Text, voice input,
 * chips (folder, model, mode) and Send, which becomes Stop while the agent's turn is in progress.
 */
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { MicIcon, PhoneIcon, SparkIcon, StopIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { matchesQuery, Picker, type PickerOption } from "./Picker.tsx";
import { type Ack, type Request, useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";
import { useRecorder } from "./voice.ts";

/** The model the last chat was started or continued with, offered first for a new chat. */
export const LAST_CHAT_MODEL_KEY = "cockpit.lastChatModel";

/**
 * The model chip: the model's name (and the account, when one is chosen), opening a searchable list grouped
 * by provider with the last used model first. A model the accounts no longer offer stays visible as
 * unavailable; a provider whose every account needs a login or is rate-limited is marked. When the model's
 * provider has more than one account, the account choice sits under the list.
 */
function ModelPicker({
  value,
  accountId,
  onChange,
  onAccount,
}: {
  value: string;
  accountId: string;
  onChange: (ref: string) => void;
  onAccount: (accountId: string) => void;
}) {
  const { models, workspace } = useStore();
  const accountsOf = (provider: string | undefined) =>
    (workspace?.accounts ?? []).filter((a) => a.provider === provider);
  const providerName = (id: string) => workspace?.providers.find((p) => p.id === id)?.name ?? id;
  const now = new Date().toISOString();
  /** Why a provider's models may not answer now, when every one of its accounts is held up. */
  const held = (provider: string): string | undefined => {
    const list = accountsOf(provider);
    if (list.length === 0) return undefined;
    if (list.every((a) => a.needsLogin)) return "Needs login";
    if (list.every((a) => a.needsLogin || (a.limitedUntil !== undefined && a.limitedUntil > now)))
      return "Rate-limited";
    return undefined;
  };
  const current = models.find((m) => m.ref === value);
  const accounts = accountsOf(current?.provider);
  const account = accounts.find((a) => a.id === accountId);
  const last = localStorage.getItem(LAST_CHAT_MODEL_KEY);
  const radioName = useId();

  return (
    <Picker
      label="Model"
      chip={
        current ? (account ? `${current.name} · ${account.label}` : current.name) : value || "Pick a model"
      }
      chipTitle={current ? `${providerName(current.provider)} · ${current.name}` : "Pick a model"}
      icon={<SparkIcon />}
      placeholder="Search models"
      current={value}
      options={(query) => {
        const list: PickerOption[] = [];
        if (value && !current)
          list.push({
            id: `gone:${value}`,
            value,
            label: value,
            hint: "Unavailable",
            group: "Chosen",
            disabled: true,
          });
        const lastModel = models.find((m) => m.ref === last);
        if (lastModel)
          list.push({
            id: `last:${lastModel.ref}`,
            value: lastModel.ref,
            label: lastModel.name,
            hint: held(lastModel.provider) ?? providerName(lastModel.provider),
            group: "Last used",
          });
        for (const model of models)
          list.push({
            id: model.ref,
            value: model.ref,
            label: model.name,
            ...(held(model.provider) ? { hint: held(model.provider) } : {}),
            group: providerName(model.provider),
          });
        const typed = query.trim();
        return typed ? list.filter((o) => matchesQuery(`${o.label} ${o.group} ${o.value}`, typed)) : list;
      }}
      onPick={(option) => {
        if (option.value && option.value !== value) onChange(option.value);
      }}
      footer={(close) =>
        accounts.length > 1 && (
          <fieldset className="picker-accounts">
            <legend>Account for {providerName(current?.provider ?? "")}</legend>
            {[{ id: "", label: "Any account" }, ...accounts].map((a) => (
              <label key={a.id || "any"} className="chip chip-choice">
                <input
                  type="radio"
                  className="visually-hidden"
                  name={radioName}
                  checked={accountId === a.id}
                  onChange={() => onAccount(a.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      close();
                    }
                  }}
                />
                {a.label}
              </label>
            ))}
          </fieldset>
        )
      }
    />
  );
}

export function Composer({
  initialModel = "",
  initialAccountId = "",
  withModel = true,
  busy = false,
  stop,
  modes,
  leading,
  placeholder,
  onSend,
  onSent,
  onCall,
}: {
  initialModel?: string;
  initialAccountId?: string;
  /** False where the engine picks its own model (Claude Code, omp) or the model is fixed (a run). */
  withModel?: boolean;
  /**
   * The agent's turn is in progress (waiting on an approval or a question counts): nothing can be sent,
   * and Stop takes Send's place when `stop` is given.
   */
  busy?: boolean;
  /** The request that stops the turn in progress. */
  stop?: Request;
  /** A row under the text, e.g. the start screen's mode chips. */
  modes?: ReactNode;
  /** Chips shown first in the bar, before the model, e.g. the folder. */
  leading?: ReactNode;
  placeholder: string;
  /** Builds the request for the text and the chosen model and account; the composer clears on success. */
  onSend: (text: string, model: string, accountId: string) => Request;
  onSent?: (ack: Ack) => void;
  /** Starts a call with the agent (chats only). */
  onCall?: () => void;
}) {
  const { request } = useStore();
  const [text, setText] = useState("");
  const [model, setModel] = useState(initialModel);
  const [accountId, setAccountId] = useState(initialAccountId);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const recorder = useRecorder((heard) => {
    setText((now) => (now.trim() ? `${now.trimEnd()} ${heard}` : heard));
    textRef.current?.focus();
  });

  const send = useAction(
    () => request(onSend(text.trim(), model, accountId)),
    (ack) => {
      setText("");
      if (model) localStorage.setItem(LAST_CHAT_MODEL_KEY, model);
      onSent?.(ack);
    },
  );
  const halt = useAction((req: Request) => request(req));

  // Grows with its text up to a cap, like chat apps.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measure on every text change.
  useEffect(() => {
    const area = textRef.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, 240)}px`;
  }, [text]);

  const canSend = Boolean(text.trim() && (model || !withModel) && !busy && !send.busy);
  const submit = () => {
    if (canSend) void send.trigger();
  };
  const error = send.error ?? halt.error ?? recorder.error;

  return (
    <form
      className="chat-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={textRef}
        value={text}
        rows={1}
        placeholder={placeholder}
        aria-label="Message"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      />
      {modes}
      <div className="chat-composer-bar">
        {leading}
        {withModel && (
          <ModelPicker
            value={model}
            accountId={accountId}
            onChange={(ref) => {
              setModel(ref);
              setAccountId("");
            }}
            onAccount={setAccountId}
          />
        )}
        {error && (
          <span className="inline-error" role="alert">
            {error}
          </span>
        )}
        <span className="chat-composer-hint muted">
          {recorder.state === "recording"
            ? "Listening… press the square to stop"
            : recorder.state === "transcribing"
              ? "Turning speech into text on this computer…"
              : busy
                ? "You can send once the agent's turn is over"
                : "Enter to send · Shift+Enter for a new line"}
        </span>
        <IconButton
          label={recorder.state === "recording" ? "Stop recording" : "Speak instead of typing"}
          tipSide="above"
          className={recorder.state === "recording" ? "mic-button mic-recording" : "mic-button"}
          pressed={recorder.state === "recording"}
          onClick={() => {
            if (recorder.state === "recording") recorder.stop();
            else if (recorder.state === "idle") void recorder.start();
          }}
        >
          {recorder.state === "recording" ? <StopIcon /> : <MicIcon />}
        </IconButton>
        {onCall && (
          <IconButton label="Call: talk with the agent" tipSide="above" onClick={onCall}>
            <PhoneIcon />
          </IconButton>
        )}
        {busy && stop ? (
          <button
            type="button"
            className="button button-secondary"
            disabled={halt.busy}
            onClick={() => void halt.trigger(stop)}
          >
            Stop
          </button>
        ) : (
          <button type="submit" className="button button-primary" disabled={!canSend}>
            Send
          </button>
        )}
      </div>
    </form>
  );
}
