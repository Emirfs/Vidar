/**
 * The message box of every conversation: the start screen, a chat and an agent run. Text, voice input,
 * conversation settings (model, agent profile, thinking, approvals) and Send; while the agent's turn is in
 * progress Stop joins it, and what is sent waits in the conversation's queue (shown above the text).
 */
import {
  type AgentProfileView,
  ApprovalMode,
  type ChatControls,
  type QueuedMessage,
  type QueueMode,
  type QuickAction,
  type ThinkingEffort,
} from "@cockpit/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { CloseIcon, MicIcon, PhoneIcon, SparkIcon, StopIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { useNav } from "./nav.tsx";
import { matchesQuery, Picker, type PickerOption } from "./Picker.tsx";
import { quotaSummary } from "./quota.ts";
import { type Ack, type AgentProfiles, type Request, useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";
import { useRecorder } from "./voice.ts";

/** The model the last chat was started or continued with, offered first for a new chat. */
export const LAST_CHAT_MODEL_KEY = "cockpit.lastChatModel";
const APPROVALS_KEY = "cockpit.chatApprovals";
const THINKING_KEY = "cockpit.chatThinking";
const THINKING_LABEL: Record<ThinkingEffort, string> = { low: "Low", medium: "Medium", high: "High" };

/** The approval mode this device uses for new turns of chats and runs: YOLO until the user picks another. */
export const rememberedApprovals = (): ApprovalMode =>
  ApprovalMode.safeParse(localStorage.getItem(APPROVALS_KEY)).data ?? "yolo";
/** The thinking level this device uses for new turns; empty for the model's default. */
export const rememberedThinking = (): string => localStorage.getItem(THINKING_KEY) ?? "";

/** Remembers a picked approval mode for the next chats and runs on this device. */
export function rememberApprovals(mode: ApprovalMode): void {
  localStorage.setItem(APPROVALS_KEY, mode);
}

/** Remembers a picked thinking level (undefined: the model's default) for the next turns on this device. */
export function rememberThinking(level: ThinkingEffort | undefined): void {
  if (level) localStorage.setItem(THINKING_KEY, level);
  else localStorage.removeItem(THINKING_KEY);
}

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

/** A composer on screen, as the palette reaches it. */
interface ComposerTarget {
  insert(text: string, send: boolean): void;
}
/** Composers on screen, the one focused last first. */
const composers: ComposerTarget[] = [];
/** A quick action asked for while no composer was on screen; the next one to appear takes it. */
let waiting: { text: string; send: boolean } | undefined;

/**
 * Puts a quick action's text into the message box focused last, and sends it when `send` says so. Returns
 * false when no message box is on screen; the text then waits for the next one (open a conversation).
 */
export function insertIntoComposer(text: string, send: boolean): boolean {
  const target = composers[0];
  if (target) {
    target.insert(text, send);
    return true;
  }
  waiting = { text, send };
  return false;
}

/** Joins inserted text to a draft, on a line of its own when the draft has text already. */
const joined = (draft: string, text: string) => (draft.trim() ? `${draft.trimEnd()}\n\n${text}` : text);

/** Quick actions (Settings › Workspace) in the composer's bar: picking one inserts its text. */
function QuickActionPicker({
  actions,
  onPick,
}: {
  actions: readonly QuickAction[];
  onPick: (action: QuickAction) => void;
}) {
  return (
    <Picker
      label="Insert quick action"
      chip="Quick actions"
      chipTitle="Insert a saved prompt (Settings › Workspace)"
      icon={<SparkIcon />}
      placeholder="Search quick actions"
      emptyMessage="No quick action matches. Add them in Settings › Workspace."
      options={(query) =>
        actions
          .map((a) => ({ id: a.id, label: a.title, hint: a.text.slice(0, 60), group: "Quick actions" }))
          .filter((o) => matchesQuery(`${o.label} ${o.hint}`, query))
      }
      onPick={({ id }) => {
        const action = actions.find((a) => a.id === id);
        if (action) onPick(action);
      }}
    />
  );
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
          chip={
            account
              ? [account.label, quotaSummary(account.quota, Date.now())].filter(Boolean).join(" · ")
              : accountId
                ? "Unavailable"
                : "Automatic"
          }
          placeholder="Search accounts"
          current={accountId}
          options={(query) => {
            const list: PickerOption[] = [
              { id: "", label: "Automatic", hint: "Use provider rotation", group: "Account selection" },
            ];
            if (accountId && !account)
              list.push({ id: accountId, label: "Unavailable account", group: "Chosen", disabled: true });
            for (const a of accounts)
              list.push({
                id: a.id,
                label: a.label,
                // Its status, else how much of its plan windows is used.
                hint: accountStatus(a) || quotaSummary(a.quota, Date.now()),
                group: providerName(provider),
              });
            return list.filter((o) => matchesQuery(`${o.label} ${o.hint ?? ""}`, query));
          }}
          onPick={({ id }) => onChange({ model, accountId: id })}
        />
      )}
    </>
  );
}

/** Per-turn controls of a chat or a cockpit run; the choice is remembered for the next turns on this device. */
export function ControlPickers({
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

/** How long the folder must stay as typed before its profiles are asked for. */
const PROFILE_LIST_DELAY_MS = 300;

/** The Profile picker's option that opens Settings › Workspace, where the owner edits profiles. */
const MANAGE = "manage";

/**
 * The agent profile for the next turns: "None" or one of the folder's profiles. Files that are not valid
 * profiles are listed, disabled, with why; the owner also gets "Manage profiles…" (Settings › Workspace).
 */
function ProfilePicker({
  listed,
  problem,
  profile,
  onPick,
}: {
  listed: AgentProfiles | undefined;
  /** Why the folder's profiles could not be listed (a folder that does not exist yet). */
  problem: string | undefined;
  profile: string | undefined;
  onPick: (profile: AgentProfileView | undefined) => void;
}) {
  const { workspace } = useStore();
  const { open } = useNav();
  const owner = (workspace?.team.me.role ?? "owner") === "owner";
  const profiles = listed?.profiles ?? [];
  const known = profiles.some((p) => p.name === profile);
  return (
    <Picker
      label="Profile"
      showLabel
      chip={profile === undefined ? "None" : known ? profile : `${profile} (not in this folder)`}
      chipTitle="An agent profile: its instructions, model, tools and limits for this conversation"
      placeholder="Search profiles"
      emptyMessage={problem ?? "No profile matches."}
      current={profile === undefined ? "none" : `profile:${profile}`}
      options={(query) => {
        // Every id is prefixed, so no profile name can be taken for another option.
        const list: PickerOption[] = [
          { id: "none", label: "None", hint: "The agent as it is", group: "Profiles" },
          ...profiles.map((p) => ({
            id: `profile:${p.name}`,
            label: p.name,
            hint: p.description ?? (p.source === "project" ? "This folder's" : "Yours"),
            group: "Profiles",
          })),
        ];
        if (profile !== undefined && !known)
          list.push({
            id: `profile:${profile}`,
            label: profile,
            hint: "Not in this folder",
            group: "Chosen",
            disabled: true,
          });
        for (const p of listed?.problems ?? [])
          list.push({
            id: `problem:${p.path}`,
            label: p.path.split(/[\\/]/).at(-1) ?? p.path,
            hint: p.error,
            group: "Files with problems",
            disabled: true,
          });
        const shown = list.filter((o) => matchesQuery(`${o.label} ${o.hint ?? ""}`, query));
        if (owner)
          shown.push({
            id: MANAGE,
            label: "Manage profiles…",
            hint: "Settings › Workspace",
            group: "Settings",
          });
        return shown;
      }}
      onPick={({ id }) => {
        if (id === MANAGE) open({ page: "workspace" }, "here");
        else onPick(profiles.find((p) => `profile:${p.name}` === id));
      }}
    />
  );
}

export function Composer({
  initialModel = "",
  initialAccountId = "",
  withModel = true,
  withControls = false,
  busy = false,
  stop,
  queue,
  modes,
  leading,
  placeholder,
  profileFolder,
  onSend,
  onSent,
  onCall,
}: {
  initialModel?: string;
  initialAccountId?: string;
  /** False where the engine picks its own model (Claude Code, omp) or the model is fixed (a run). */
  withModel?: boolean;
  /**
   * The agent's turn is in progress (waiting on an approval or a question counts): Stop joins Send when
   * `stop` is given, and only a composer with a `queue` can send.
   */
  busy?: boolean;
  /** The request that stops the turn in progress; it empties the queue, whose texts come back into the box. */
  stop?: Request;
  /**
   * The conversation's queue: messages sent while the turn works (Enter steers, Alt+Enter follows up),
   * listed above the text with a remove button each; `drop` builds the request that removes one.
   */
  queue?: { items: readonly QueuedMessage[]; drop: (id: string) => Request };
  /** A row under the text, e.g. the start screen's mode chips. */
  modes?: ReactNode;
  /** Chips shown first in the bar, before the model, e.g. the folder. */
  leading?: ReactNode;
  placeholder: string;
  /**
   * Shows the Profile picker with the agent profiles of this folder, as typed (home when empty); the
   * chosen one goes into `controls.profile`.
   */
  profileFolder?: string;
  /**
   * Builds the request for the text and the chosen model, account and controls, and while busy how it
   * waits (`mode`); the composer clears on success.
   */
  onSend: (
    text: string,
    model: string,
    accountId: string,
    controls: ChatControls,
    mode: QueueMode | undefined,
  ) => Request;
  onSent?: (ack: Ack) => void;
  /** Starts a call with the agent (chats only). */
  onCall?: () => void;
  /** Thinking and approval choices for the next turn (chats and cockpit's runs). */
  withControls?: boolean;
}) {
  const { request, models, workspace, agentProfiles, listProfiles } = useStore();
  const [text, setText] = useState("");
  const [choice, setChoice] = useState<ModelChoice>();
  const model = choice?.model ?? initialModel;
  const accountId = choice?.accountId ?? initialAccountId;
  // Once the service reflects a choice, follow subsequent changes from other clients again.
  if (choice && choice.model === initialModel && choice.accountId === initialAccountId) setChoice(undefined);
  const [approvals, setApprovals] = useState<ApprovalMode>(rememberedApprovals);
  const [thinkingChoice, setThinkingChoice] = useState(rememberedThinking);
  const [profile, setProfile] = useState<string>();
  /** The canonical folder whose listing the picker shows, or why the typed folder has none. */
  const [profiles, setProfiles] = useState<{ cwd: string } | { error: string }>();
  useEffect(() => {
    if (profileFolder === undefined) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void listProfiles(profileFolder.trim() || undefined).then((result) => {
        if (live) setProfiles(result);
      });
    }, PROFILE_LIST_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [profileFolder, listProfiles]);
  const listed = profiles && "cwd" in profiles ? agentProfiles.get(profiles.cwd) : undefined;
  const pickProfile = (picked: AgentProfileView | undefined) => {
    setProfile(picked?.name);
    // A profile brings its own approvals and thinking; None goes back to what this device prefers.
    setApprovals(picked ? (picked.approvals ?? approvals) : rememberedApprovals());
    setThinkingChoice(picked ? (picked.thinking ?? thinkingChoice) : rememberedThinking());
  };
  const textRef = useRef<HTMLTextAreaElement>(null);
  const recorder = useRecorder((heard) => {
    setText((now) => (now.trim() ? `${now.trimEnd()} ${heard}` : heard));
    textRef.current?.focus();
  });

  const send = useAction(
    (mode: QueueMode | undefined) => request(onSend(text.trim(), model, accountId, controls, mode)),
    (ack) => {
      setText((draft) => (draft === text ? "" : draft));
      if (withModel && model) localStorage.setItem(LAST_CHAT_MODEL_KEY, model);
      onSent?.(ack);
    },
  );
  /** The queued texts when Stop was pressed: Stop drops them, so they go back into the box. */
  const dropped = useRef<string[]>([]);
  const halt = useAction(
    (req: Request) => request(req),
    () => {
      const texts = dropped.current;
      dropped.current = [];
      if (texts.length > 0) setText((draft) => [...texts, draft.trim()].filter(Boolean).join("\n\n"));
    },
  );
  const unqueue = useAction((req: Request) => request(req));

  // A quick action from the palette or the picker; `sendSoon` sends it once the text is in place.
  const [sendSoon, setSendSoon] = useState(false);
  const target = useRef<ComposerTarget>({
    insert: (inserted, andSend) => {
      setText((draft) => joined(draft, inserted));
      if (andSend) setSendSoon(true);
      textRef.current?.focus();
    },
  });
  useEffect(() => {
    const self = target.current;
    composers.push(self);
    if (waiting) {
      self.insert(waiting.text, waiting.send);
      waiting = undefined;
    }
    return () => {
      composers.splice(composers.indexOf(self), 1);
    };
  }, []);

  // Grows with its text up to a cap, like chat apps.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measure on every text change.
  useEffect(() => {
    const area = textRef.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, 240)}px`;
  }, [text]);

  // A run's model is fixed (no picker) but still says which thinking levels it has.
  const selectedModel = models.find((m) => m.ref === model);
  const levels = selectedModel?.thinkingLevels ?? [];
  // A level the newly picked model lacks falls back to Auto without forgetting the preference.
  const thinking = levels.find((level) => level === thinkingChoice);
  const chosenProfile = profileFolder === undefined ? undefined : profile;
  const controls: ChatControls = {
    approvals,
    ...(thinking ? { thinking } : {}),
    ...(chosenProfile ? { profile: chosenProfile } : {}),
  };
  const validChoice =
    !withModel ||
    (selectedModel &&
      (!accountId ||
        workspace?.accounts.some((a) => a.id === accountId && a.provider === selectedModel.provider)));
  const canSend = Boolean(text.trim() && validChoice && (!busy || queue) && !send.busy);
  /** While busy the message waits: Enter steers the turn, Alt+Enter follows up after it. */
  const submit = (mode: QueueMode = "steer") => {
    if (canSend) void send.trigger(busy ? mode : undefined);
  };
  const error = send.error ?? halt.error ?? unqueue.error ?? recorder.error;
  // One try: when the turn is busy or no model is chosen yet, the text stays in the box to send by hand.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fires when a quick action asks to be sent.
  useEffect(() => {
    if (!sendSoon) return;
    setSendSoon(false);
    submit();
  }, [sendSoon]);
  const quickActions = workspace?.quickActions ?? [];

  return (
    <form
      className="chat-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {queue && queue.items.length > 0 && (
        <ul className="composer-queue" aria-label="Waiting for the agent">
          {queue.items.map((item) => (
            <li key={item.id} className="composer-queue-item">
              <span
                className="composer-queue-mode muted"
                title={
                  item.mode === "steer"
                    ? "Reaches the agent once its running tool call finishes"
                    : "Starts the next turn once this one ends"
                }
              >
                {item.mode === "steer" ? "Steer" : "Follow-up"}
              </span>
              <span className="composer-queue-text">{item.text}</span>
              <IconButton
                label="Remove from the queue"
                tipSide="above"
                disabled={unqueue.busy}
                onClick={() => void unqueue.trigger(queue.drop(item.id))}
              >
                <CloseIcon />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={textRef}
        value={text}
        rows={1}
        placeholder={placeholder}
        aria-label="Message"
        onChange={(event) => setText(event.target.value)}
        onFocus={() => {
          // The palette's quick actions go to the message box used last.
          composers.splice(composers.indexOf(target.current), 1);
          composers.unshift(target.current);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit(event.altKey ? "follow_up" : "steer");
          }
        }}
      />
      {modes}
      <div className="chat-composer-bar">
        {leading}
        {quickActions.length > 0 && (
          <QuickActionPicker
            actions={quickActions}
            onPick={(action) => target.current.insert(action.text, false)}
          />
        )}
        {withModel && <ModelPicker model={model} accountId={accountId} onChange={setChoice} />}
        {profileFolder !== undefined && (
          <ProfilePicker
            listed={listed}
            problem={profiles && "error" in profiles ? profiles.error : undefined}
            profile={profile}
            onPick={pickProfile}
          />
        )}
        {withControls && (
          <ControlPickers
            levels={levels}
            thinking={thinking}
            approvals={approvals}
            onThinking={(next) => {
              setThinkingChoice(next ?? "");
              rememberThinking(next);
            }}
            onApprovals={(next) => {
              setApprovals(next);
              rememberApprovals(next);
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
                ? queue
                  ? "Enter steers after the running tool · Alt+Enter waits for the turn to end"
                  : "You can send once the agent's turn is over"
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
        {busy && stop && (
          <button
            type="button"
            className="button button-secondary"
            disabled={halt.busy}
            onClick={() => {
              dropped.current = queue?.items.map((item) => item.text) ?? [];
              void halt.trigger(stop);
            }}
          >
            Stop
          </button>
        )}
        {(!busy || !stop || queue) && (
          <button type="submit" className="button button-primary" disabled={!canSend}>
            {busy && queue ? "Steer" : "Send"}
          </button>
        )}
      </div>
    </form>
  );
}
