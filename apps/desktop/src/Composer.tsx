/**
 * The message box of every conversation: the start screen, a chat and an agent run. Text, voice input,
 * conversation settings and Send, which becomes Stop while the agent's turn is in progress.
 */
import { ApprovalMode, type ChatControls, type ThinkingEffort } from "@cockpit/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { MicIcon, PhoneIcon, StopIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { matchesQuery, Picker, type PickerOption } from "./Picker.tsx";
import { type Ack, type Request, useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";
import { useRecorder } from "./voice.ts";

/** The model the last chat was started or continued with, offered first for a new chat. */
export const LAST_CHAT_MODEL_KEY = "cockpit.lastChatModel";
const APPROVALS_KEY = "cockpit.chatApprovals";
const THINKING_KEY = "cockpit.chatThinking";
const THINKING_LABEL: Record<ThinkingEffort, string> = { low: "Low", medium: "Medium", high: "High" };
/** omp's approval modes, in omp's order from strictest. */
const APPROVAL_MODES: { id: ApprovalMode; label: string; hint: string }[] = [
  { id: "always-ask", label: "Always ask", hint: "Reads run; every change and command asks" },
  { id: "write", label: "Write", hint: "File changes run; commands, devices and Jira ask" },
  { id: "yolo", label: "YOLO", hint: "Everything runs without asking" },
];

interface ModelChoice {
  model: string;
  accountId: string;
}

function ModelPicker({
  model,
  accountId,
  onChange,
}: ModelChoice & { onChange: (choice: ModelChoice) => void }) {
  const { models, workspace } = useStore();
  const current = models.find((m) => m.ref === model);
  // A removed model still has a provider/modelId ref. Keep its scope visible so it can be replaced.
  const provider = current?.provider ?? model.split("/")[0] ?? "";
  const providerName = (id: string) => workspace?.providers.find((p) => p.id === id)?.name ?? id;
  const accounts = workspace?.accounts.filter((a) => a.provider === provider) ?? [];
  const account = accounts.find((a) => a.id === accountId);
  const now = new Date().toISOString();
  const accountStatus = (a: (typeof accounts)[number]) =>
    a.needsLogin ? "Needs login" : a.limitedUntil && a.limitedUntil > now ? "Rate-limited" : "";
  const held = (id: string) => {
    const list = id === provider ? accounts : (workspace?.accounts.filter((a) => a.provider === id) ?? []);
    if (list.length && list.every((a) => a.needsLogin)) return "Needs login";
    return list.length && list.every(accountStatus) ? "Rate-limited" : "";
  };
  const last = localStorage.getItem(LAST_CHAT_MODEL_KEY);

  return (
    <>
      <Picker
        label="Provider"
        showLabel
        chip={provider ? providerName(provider) : "Choose"}
        placeholder="Search providers"
        emptyMessage="Add a model account to choose a provider."
        current={provider}
        options={(query) => {
          const ids = new Set(models.map((m) => m.provider));
          const unavailable = provider && !ids.has(provider) ? provider : undefined;
          if (unavailable) ids.add(unavailable);
          return Array.from(ids)
            .filter((id) => matchesQuery(`${providerName(id)} ${id}`, query))
            .map((id) => ({
              id,
              label: providerName(id),
              group: "Providers",
              hint: id === unavailable ? "Unavailable" : held(id),
              disabled: id === unavailable,
            }));
        }}
        onPick={({ id }) => {
          if (provider === id && current) return;
          const next =
            models.find((m) => m.provider === id && m.ref === last) ?? models.find((m) => m.provider === id);
          if (next) onChange({ model: next.ref, accountId: id === provider && account ? account.id : "" });
        }}
      />
      <Picker
        label="Model"
        showLabel
        chip={current?.name ?? (model ? `${model} (unavailable)` : "Choose")}
        placeholder="Search models"
        emptyMessage="Choose a provider to see its models."
        current={model}
        options={(query) => {
          const list: PickerOption[] = [];
          if (model && !current && matchesQuery(model, query))
            list.push({ id: model, label: model, group: "Chosen", hint: "Unavailable", disabled: true });
          const hint = held(provider);
          const group = providerName(provider);
          for (const m of models) {
            if (m.provider !== provider || !matchesQuery(`${m.name} ${m.id}`, query)) continue;
            const option = { id: m.ref, label: m.name, group, hint };
            if (m.ref === last) list.unshift({ ...option, group: "Last used" });
            else list.push(option);
          }
          return list;
        }}
        onPick={({ id }) => onChange({ model: id, accountId: account?.id ?? "" })}
      />
      {provider && (
        <Picker
          label="Account"
          showLabel
          chip={account?.label ?? (accountId ? "Unavailable" : "Automatic")}
          placeholder="Search accounts"
          current={accountId}
          options={(query) => {
            const list: PickerOption[] = [
              { id: "", label: "Automatic", hint: "Use provider rotation", group: "Account selection" },
            ];
            if (accountId && !account)
              list.push({ id: accountId, label: "Unavailable account", group: "Chosen", disabled: true });
            for (const a of accounts)
              list.push({ id: a.id, label: a.label, hint: accountStatus(a), group: providerName(provider) });
            return list.filter((o) => matchesQuery(`${o.label} ${o.hint ?? ""}`, query));
          }}
          onPick={({ id }) => onChange({ model, accountId: id })}
        />
      )}
    </>
  );
}

/** A chat's per-turn controls; the choice is remembered for the next chats on this device. */
function ControlPickers({
  levels,
  thinking,
  approvals,
  onThinking,
  onApprovals,
}: {
  levels: readonly ThinkingEffort[];
  thinking: ThinkingEffort | undefined;
  approvals: ChatControls["approvals"];
  onThinking: (next: ThinkingEffort | undefined) => void;
  onApprovals: (next: ChatControls["approvals"]) => void;
}) {
  return (
    <>
      {levels.length > 0 && (
        <Picker
          label="Thinking"
          showLabel
          chip={thinking ? THINKING_LABEL[thinking] : "Auto"}
          placeholder="Search thinking levels"
          current={thinking ?? ""}
          options={(query) =>
            [
              { id: "", label: "Auto", hint: "The model's default", group: "Thinking" },
              ...levels.map((level) => ({ id: level, label: THINKING_LABEL[level], group: "Thinking" })),
            ].filter((o) => matchesQuery(o.label, query))
          }
          onPick={({ id }) => onThinking(levels.find((level) => level === id))}
        />
      )}
      <Picker
        label="Approvals"
        showLabel
        chip={APPROVAL_MODES.find((m) => m.id === approvals)?.label ?? approvals}
        placeholder="Search approval modes"
        current={approvals}
        options={(query) =>
          APPROVAL_MODES.map((m) => ({ ...m, group: "Approvals" })).filter((o) =>
            matchesQuery(`${o.label} ${o.hint}`, query),
          )
        }
        onPick={({ id }) => onApprovals(ApprovalMode.parse(id))}
      />
    </>
  );
}

export function Composer({
  initialModel = "",
  initialAccountId = "",
  withModel = true,
  withControls = false,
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
  /** Builds the request for the text and the chosen model, account and controls; the composer clears on success. */
  onSend: (text: string, model: string, accountId: string, controls: ChatControls) => Request;
  onSent?: (ack: Ack) => void;
  /** Starts a call with the agent (chats only). */
  onCall?: () => void;
  /** Thinking and approval choices for the next turn (chats only). */
  withControls?: boolean;
}) {
  const { request, models, workspace } = useStore();
  const [text, setText] = useState("");
  const [choice, setChoice] = useState<ModelChoice>();
  const model = choice?.model ?? initialModel;
  const accountId = choice?.accountId ?? initialAccountId;
  // Once the service reflects a choice, follow subsequent changes from other clients again.
  if (choice && choice.model === initialModel && choice.accountId === initialAccountId) setChoice(undefined);
  const [approvals, setApprovals] = useState<ApprovalMode>(
    () => ApprovalMode.safeParse(localStorage.getItem(APPROVALS_KEY)).data ?? "yolo",
  );
  const [thinkingChoice, setThinkingChoice] = useState(() => localStorage.getItem(THINKING_KEY) ?? "");
  const textRef = useRef<HTMLTextAreaElement>(null);
  const recorder = useRecorder((heard) => {
    setText((now) => (now.trim() ? `${now.trimEnd()} ${heard}` : heard));
    textRef.current?.focus();
  });

  const send = useAction(
    () => request(onSend(text.trim(), model, accountId, controls)),
    (ack) => {
      setText((draft) => (draft === text ? "" : draft));
      if (withModel && model) localStorage.setItem(LAST_CHAT_MODEL_KEY, model);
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

  const selectedModel = withModel ? models.find((m) => m.ref === model) : undefined;
  const levels = selectedModel?.thinkingLevels ?? [];
  // A level the newly picked model lacks falls back to Auto without forgetting the preference.
  const thinking = levels.find((level) => level === thinkingChoice);
  const controls: ChatControls = { approvals, ...(thinking ? { thinking } : {}) };
  const validChoice =
    !withModel ||
    (selectedModel &&
      (!accountId ||
        workspace?.accounts.some((a) => a.id === accountId && a.provider === selectedModel.provider)));
  const canSend = Boolean(text.trim() && validChoice && !busy && !send.busy);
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
        {withModel && <ModelPicker model={model} accountId={accountId} onChange={setChoice} />}
        {withControls && (
          <ControlPickers
            levels={levels}
            thinking={thinking}
            approvals={approvals}
            onThinking={(next) => {
              setThinkingChoice(next ?? "");
              if (next) localStorage.setItem(THINKING_KEY, next);
              else localStorage.removeItem(THINKING_KEY);
            }}
            onApprovals={(next) => {
              setApprovals(next);
              localStorage.setItem(APPROVALS_KEY, next);
            }}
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
