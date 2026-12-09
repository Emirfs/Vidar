/**
 * The message box of every conversation: the start screen, a chat and an agent run. Text, then one row:
 * the folder and an options button on the left (its menu: the actions, then the settings for the next
 * turns, then the context); usage, the model, voice input and Send on the right. While the agent's turn is in
 * progress Stop joins it, and what is sent waits in the conversation's queue (shown above the text).
 */
import {
  type AccountView,
  type AgentProfileView,
  ApprovalMode,
  type ChatControls,
  type ContextBreakdown,
  type QueuedMessage,
  type QueueMode,
  type QuickAction,
  ThinkingEffort,
} from "@vidar/protocol";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ComposerAscii } from "./ComposerAscii.tsx";
import { msg, t } from "./i18n.tsx";
import {
  ArrowUpIcon,
  CloseIcon,
  CompactIcon,
  EraserIcon,
  MicIcon,
  MoreIcon,
  NewChatIcon,
  PhoneIcon,
  SparkIcon,
  StopIcon,
} from "./icons.tsx";
import { KEEP_WARM, KEEP_WARM_HINT } from "./KeepWarmSettings.tsx";
import { IconButton } from "./keys.tsx";
import { useNav } from "./nav.tsx";
import { matchesQuery, Picker, type PickerOption } from "./Picker.tsx";
import { Popover } from "./Popover.tsx";
import { quotaSummary } from "./quota.ts";
import { type Ack, type AgentProfiles, type Request, useStore } from "./store.tsx";
import { UsageDetails, UsageIndicator, type UsageSpend } from "./UsageMeter.tsx";
import { useAction } from "./ui.tsx";
import { useRecorder } from "./voice.ts";

/** The model the last chat was started or continued with, offered first for a new chat. */
export const LAST_CHAT_MODEL_KEY = "vidar.lastChatModel";
const APPROVALS_KEY = "vidar.chatApprovals";
const THINKING_KEY = "vidar.chatThinking";
const THINKING_LABEL: Record<ThinkingEffort, string> = {
  low: msg("Low"),
  medium: msg("Medium"),
  high: msg("High"),
};

/** The approval mode this device uses for new turns of chats and runs: YOLO until the user picks another. */
export const rememberedApprovals = (): ApprovalMode =>
  ApprovalMode.safeParse(localStorage.getItem(APPROVALS_KEY)).data ?? "yolo";
/** The thinking level this device uses for new turns; empty for the model's default. */
export const rememberedThinking = (): string => localStorage.getItem(THINKING_KEY) ?? "";
/** The controls a message sent without the composer (a Continue button) goes with: this device's choices. */
export function rememberedControls(): ChatControls {
  const thinking = ThinkingEffort.safeParse(rememberedThinking()).data;
  return { approvals: rememberedApprovals(), ...(thinking ? { thinking } : {}) };
}

/** Remembers a picked approval mode for the next chats and runs on this device. */
export function rememberApprovals(mode: ApprovalMode): void {
  localStorage.setItem(APPROVALS_KEY, mode);
}

/** Remembers a picked thinking level (undefined: the model's default) for the next turns on this device. */
export function rememberThinking(level: ThinkingEffort | undefined): void {
  if (level) localStorage.setItem(THINKING_KEY, level);
  else localStorage.removeItem(THINKING_KEY);
}

/** omp's approval modes, in omp's order from strictest, after plan mode (ADR 0041 §3). */
const APPROVAL_MODES: { id: ApprovalMode; label: string; hint: string }[] = [
  {
    id: "plan",
    label: msg("Plan first"),
    hint: msg("Reads and plans; nothing changes until you approve the plan"),
  },
  { id: "always-ask", label: msg("Always ask"), hint: msg("Reads run; every change and command asks") },
  { id: "write", label: msg("Write"), hint: msg("File changes run; commands, devices and Jira ask") },
  { id: "yolo", label: "YOLO", hint: msg("Everything runs without asking") },
];

interface ModelChoice {
  model: string;
  accountId: string;
}

/** A composer on screen, as the palette reaches it. */
export interface ComposerTarget {
  insert(text: string, send: boolean): void;
  /** Switches this box's approval mode for its conversation, without making it the device's default. */
  approvals(mode: ApprovalMode): void;
}
/** The message box of each conversation on screen (`chat:<id>`, `run:<id>`), for an approved plan. */
const byConversation = new Map<string, ComposerTarget>();

/** The message box of `conversation` (`chat:<id>` or `run:<id>`) when it is on screen. */
export function composerFor(conversation: string): ComposerTarget | undefined {
  return byConversation.get(conversation);
}
/** Composers on screen, the one focused last first. */
const composers: ComposerTarget[] = [];
/** Each message box's text area, so files dropped on a pane find the box in it (`FileDrop.tsx`). */
const byBox = new WeakMap<Element, ComposerTarget>();

/** The message box in the pane that holds `element`, if that pane has one. */
export function composerIn(element: Element): ComposerTarget | undefined {
  const box = element.closest(".pane")?.querySelector("textarea[data-composer]");
  return box ? byBox.get(box) : undefined;
}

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

type CommandName = "compact" | "clear" | "new";
/** A conversation command typed alone in the box. */
const COMMAND = /^\/(compact|clear|new)$/i;

/** Joins inserted text to a draft, on a line of its own when the draft has text already. */
const joined = (draft: string, text: string) => (draft.trim() ? `${draft.trimEnd()}\n\n${text}` : text);

/** Quick actions (Settings › Agent › Behaviour) in the composer's bar: picking one inserts its text. */
function QuickActionPicker({
  actions,
  onPick,
}: {
  actions: readonly QuickAction[];
  onPick: (action: QuickAction) => void;
}) {
  return (
    <Picker
      label={t("Insert quick action")}
      chip={t("Quick actions")}
      chipTitle={t("Insert a saved prompt (Settings › Agent › Behaviour)")}
      icon={<SparkIcon />}
      placeholder={t("Search quick actions")}
      emptyMessage={t("No quick action matches. Add them in Settings › Agent › Behaviour.")}
      options={(query) =>
        actions
          .map((a) => ({ id: a.id, label: a.title, hint: a.text.slice(0, 60), group: t("Quick actions") }))
          .filter((o) => matchesQuery(`${o.label} ${o.hint}`, query))
      }
      onPick={({ id }) => {
        const action = actions.find((a) => a.id === id);
        if (action) onPick(action);
      }}
    />
  );
}

/** Who may answer: the provider's accounts are all logged out or all rate-limited. */
function useAccountState() {
  const { workspace } = useStore();
  const now = new Date().toISOString();
  const accountStatus = (a: AccountView) =>
    a.needsLogin ? t("Needs login") : a.limitedUntil && a.limitedUntil > now ? t("Rate-limited") : "";
  const held = (provider: string) => {
    const list = workspace?.accounts.filter((a) => a.provider === provider) ?? [];
    if (list.length && list.every((a) => a.needsLogin)) return t("Needs login");
    return list.length && list.every(accountStatus) ? t("Rate-limited") : "";
  };
  const providerName = (id: string) => workspace?.providers.find((p) => p.id === id)?.name ?? id;
  return { accountStatus, held, providerName };
}

/**
 * One chip for the model: its list holds every provider's models, grouped by provider, so switching to
 * another AI is one pick. A model of another provider drops the chosen account (accounts are per provider).
 */
function ModelPicker({
  model,
  accountId,
  onChange,
}: ModelChoice & { onChange: (choice: ModelChoice) => void }) {
  const { models } = useStore();
  const { held, providerName } = useAccountState();
  const current = models.find((m) => m.ref === model);
  const provider = current?.provider ?? model.split("/")[0] ?? "";
  const last = localStorage.getItem(LAST_CHAT_MODEL_KEY);
  const providers = [...new Set(models.map((m) => m.provider))];
  return (
    <Picker
      label={t("Model")}
      chip={current?.name ?? (model ? t("{model} (unavailable)", { model }) : t("Choose a model"))}
      chipTitle={current ? `${providerName(current.provider)} · ${current.name}` : undefined}
      placeholder={t("Search models and providers")}
      emptyMessage={t("Add a model account to choose a model.")}
      current={model}
      options={(query) => {
        const list: PickerOption[] = [];
        if (model && !current && matchesQuery(model, query))
          list.push({ id: model, label: model, group: t("Chosen"), hint: t("Unavailable"), disabled: true });
        const lastModel = models.find((m) => m.ref === last && m.ref !== model);
        if (lastModel && matchesQuery(`${lastModel.name} ${providerName(lastModel.provider)}`, query))
          list.push({
            id: `last:${lastModel.ref}`,
            value: lastModel.ref,
            label: lastModel.name,
            hint: providerName(lastModel.provider),
            group: t("Last used"),
          });
        for (const id of providers) {
          const hint = held(id);
          for (const m of models) {
            if (m.provider !== id || !matchesQuery(`${m.name} ${m.id} ${providerName(id)}`, query)) continue;
            list.push({ id: m.ref, label: m.name, group: providerName(id), ...(hint ? { hint } : {}) });
          }
        }
        return list;
      }}
      onPick={(option) => {
        const ref = option.value ?? option.id;
        const next = models.find((m) => m.ref === ref);
        onChange({ model: ref, accountId: next?.provider === provider ? accountId : "" });
      }}
    />
  );
}

/** Which of the provider's accounts answers: Automatic (the provider's rotation) or one of them. */
function AccountPicker({
  model,
  accountId,
  onChange,
}: ModelChoice & { onChange: (choice: ModelChoice) => void }) {
  const { models, workspace } = useStore();
  const { accountStatus, providerName } = useAccountState();
  const provider = models.find((m) => m.ref === model)?.provider ?? model.split("/")[0] ?? "";
  const accounts = workspace?.accounts.filter((a) => a.provider === provider) ?? [];
  const account = accounts.find((a) => a.id === accountId);
  if (!provider) return null;
  return (
    <Picker
      label={t("Account")}
      showLabel
      chip={account ? account.label : accountId ? t("Unavailable") : t("Automatic")}
      placeholder={t("Search accounts")}
      current={accountId}
      options={(query) => {
        const list: PickerOption[] = [
          {
            id: "",
            label: t("Automatic"),
            hint: t("Use provider rotation"),
            group: t("Account selection"),
          },
        ];
        if (accountId && !account)
          list.push({
            id: accountId,
            label: t("Unavailable account"),
            group: t("Chosen"),
            disabled: true,
          });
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
  );
}

/** Per-turn controls of a chat or a Vidar run; the choice is remembered for the next turns on this device. */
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
          label={t("Thinking")}
          showLabel
          chip={thinking ? t(THINKING_LABEL[thinking]) : t("Auto")}
          placeholder={t("Search thinking levels")}
          current={thinking ?? ""}
          options={(query) =>
            [
              { id: "", label: t("Auto"), hint: t("The model's default"), group: t("Thinking") },
              ...levels.map((level) => ({
                id: level,
                label: t(THINKING_LABEL[level]),
                group: t("Thinking"),
              })),
            ].filter((o) => matchesQuery(o.label, query))
          }
          onPick={({ id }) => onThinking(levels.find((level) => level === id))}
        />
      )}
      <Picker
        label={t("Approvals")}
        showLabel
        chip={t(APPROVAL_MODES.find((m) => m.id === approvals)?.label ?? approvals)}
        placeholder={t("Search approval modes")}
        current={approvals}
        options={(query) =>
          APPROVAL_MODES.map((m) => ({
            id: m.id,
            label: t(m.label),
            hint: t(m.hint),
            group: t("Approvals"),
          })).filter((o) => matchesQuery(`${o.label} ${o.hint}`, query))
        }
        onPick={({ id }) => onApprovals(ApprovalMode.parse(id))}
      />
    </>
  );
}

/** How long the folder must stay as typed before its profiles are asked for. */
const PROFILE_LIST_DELAY_MS = 300;

/** The Profile picker's option that opens Settings › Agent › Behaviour, where the owner edits profiles. */
const MANAGE = "manage";

/**
 * The agent profile for the next turns: "None" or one of the folder's profiles. Files that are not valid
 * profiles are listed, disabled, with why; the owner also gets "Manage profiles…" (Settings › Agent › Behaviour).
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
      label={t("Profile")}
      showLabel
      chip={
        profile === undefined ? t("None") : known ? profile : t("{profile} (not in this folder)", { profile })
      }
      chipTitle={t("An agent profile: its instructions, model, tools and limits for this conversation")}
      placeholder={t("Search profiles")}
      emptyMessage={problem ?? t("No profile matches.")}
      current={profile === undefined ? "none" : `profile:${profile}`}
      options={(query) => {
        // Every id is prefixed, so no profile name can be taken for another option.
        const list: PickerOption[] = [
          { id: "none", label: t("None"), hint: t("The agent as it is"), group: t("Profiles") },
          ...profiles.map((p) => ({
            id: `profile:${p.name}`,
            label: p.name,
            hint: p.description ?? (p.source === "project" ? t("This folder's") : t("Yours")),
            group: t("Profiles"),
          })),
        ];
        if (profile !== undefined && !known)
          list.push({
            id: `profile:${profile}`,
            label: profile,
            hint: t("Not in this folder"),
            group: t("Chosen"),
            disabled: true,
          });
        for (const p of listed?.problems ?? [])
          list.push({
            id: `problem:${p.path}`,
            label: p.path.split(/[\\/]/).at(-1) ?? p.path,
            hint: p.error,
            group: t("Files with problems"),
            disabled: true,
          });
        const shown = list.filter((o) => matchesQuery(`${o.label} ${o.hint ?? ""}`, query));
        if (owner)
          shown.push({
            id: MANAGE,
            label: t("Manage profiles…"),
            hint: t("Settings › Agent › Behaviour"),
            group: t("Settings"),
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

/** A chat's keep-warm choice on one line of the ⋯ menu; what it does is its tooltip. */
function KeepWarmRow({ minutes, set }: { minutes: number; set: (minutes: number) => Request }) {
  const { request } = useStore();
  return (
    <label className="composer-keep-warm" title={t(KEEP_WARM_HINT)}>
      <span>{t("Keep the cache warm")}</span>
      <select value={minutes} onChange={(event) => void request(set(Number(event.target.value)))}>
        {KEEP_WARM.map(([value, label]) => (
          <option key={value} value={value}>
            {t(label)}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Composer({
  conversation,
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
  onModelPick,
  usage,
  commands,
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
  /**
   * Saves a model or account pick at once, not with the next message (a bot's chat: the bot's own wakes
   * would otherwise bring its older model back).
   */
  onModelPick?: (choice: ModelChoice) => Request;
  /** Thinking and approval choices for the next turn (chats and Vidar's runs). */
  withControls?: boolean;
  /** `chat:<id>` or `run:<id>`: an approved plan switches this box to the mode it was approved in. */
  conversation?: string;
  /**
   * Shows the conversation's usage under the box: context fill and the plan's 5-hour and weekly windows.
   * `model` is the engine's own model where there is no picker.
   */
  usage?: {
    /**
     * The account that answered the latest call: its windows are shown when no account is chosen, rather than
     * whichever account of the provider (a bot's, say) reported last.
     */
    answeredBy?: string;
    contextTokens?: number;
    contextBreakdown?: ContextBreakdown;
    model?: string;
    provider?: string;
    spend?: UsageSpend;
    /** A chat's keep-warm minutes and the request that changes them; shown in the menu only while on. */
    keepWarm?: { minutes: number; set: (minutes: number) => Request };
  };
  /**
   * The conversation's commands as buttons (chats and Vidar's runs): compact its context, clear it,
   * start a new conversation like it.
   * Typing /compact, /clear or /new alone in the box does the same.
   */
  commands?: { compact: Request; clear: Request; onNew: () => void };
}) {
  const { request, models, workspace, agentProfiles, listProfiles } = useStore();
  const [text, setText] = useState("");
  const [choice, setPicked] = useState<ModelChoice>();
  const setChoice = (next: ModelChoice) => {
    setPicked(next);
    if (onModelPick) void request(onModelPick(next)).catch(() => undefined);
  };
  const model = choice?.model ?? initialModel;
  const accountId = choice?.accountId ?? initialAccountId;
  // Once the service reflects a choice, follow subsequent changes from other clients again.
  if (choice && choice.model === initialModel && choice.accountId === initialAccountId) setPicked(undefined);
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
  const menuId = useId();
  const recorder = useRecorder((heard) => {
    setText((now) => (now.trim() ? `${now.trimEnd()} ${heard}` : heard));
    textRef.current?.focus();
  });

  /** Counts sends, for the box's sweep. */
  const [sent, setSent] = useState(0);
  const send = useAction(
    (mode: QueueMode | undefined) => request(onSend(text.trim(), model, accountId, controls, mode)),
    (ack) => {
      setSent((count) => count + 1);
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
  /** Clear asks once before it drops what the agent remembers. */
  const [confirmClear, setConfirmClear] = useState(false);
  const command = useAction(
    (req: Request) => request(req),
    () => setConfirmClear(false),
  );
  /** Runs a conversation command; false when this composer has none. */
  const runCommand = (name: CommandName, confirmed: boolean): boolean => {
    if (!commands) return false;
    if (name === "new") commands.onNew();
    else if (name === "compact") void command.trigger(commands.compact);
    else if (confirmed) void command.trigger(commands.clear);
    else setConfirmClear(true);
    return true;
  };

  // A quick action from the palette or the picker; `sendSoon` sends it once the text is in place.
  const [sendSoon, setSendSoon] = useState(false);
  const target = useRef<ComposerTarget>({
    insert: (inserted, andSend) => {
      setText((draft) => joined(draft, inserted));
      if (andSend) setSendSoon(true);
      textRef.current?.focus();
    },
    approvals: (mode) => setApprovals(mode),
  });
  useEffect(() => {
    if (conversation === undefined) return;
    const self = target.current;
    byConversation.set(conversation, self);
    return () => {
      if (byConversation.get(conversation) === self) byConversation.delete(conversation);
    };
  }, [conversation]);
  useEffect(() => {
    const self = target.current;
    composers.push(self);
    if (textRef.current) byBox.set(textRef.current, self);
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
    // A command typed alone (/compact, /clear, /new) is done here, never sent to the agent as text.
    const typed = COMMAND.exec(text.trim())?.[1]?.toLowerCase() as CommandName | undefined;
    if (typed && runCommand(typed, true)) {
      setText("");
      return;
    }
    if (canSend) void send.trigger(busy ? mode : undefined);
  };
  const error = send.error ?? halt.error ?? unqueue.error ?? command.error ?? recorder.error;
  // One try: when the turn is busy or no model is chosen yet, the text stays in the box to send by hand.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fires when a quick action asks to be sent.
  useEffect(() => {
    if (!sendSoon) return;
    setSendSoon(false);
    submit();
  }, [sendSoon]);
  const quickActions = workspace?.quickActions ?? [];
  // The bar shows the folder, the model, the microphone and Send; everything else sits behind one ⋯
  // button, so it stays one quiet row. Its menu has two groups, what you do (each command also works
  // typed: /compact, /clear, /new) and how the next turns run, then this conversation's context. The plan
  // windows are left to the status bar, so the menu fits a laptop screen without scrolling.
  const hasMenu =
    withModel ||
    withControls ||
    profileFolder !== undefined ||
    quickActions.length > 0 ||
    commands !== undefined ||
    onCall !== undefined ||
    usage !== undefined;
  const usageProps = usage && {
    model: withModel ? model : usage.model,
    ...(usage.provider === undefined ? {} : { provider: usage.provider }),
    ...((withModel && accountId) || usage.answeredBy
      ? { accountId: (withModel && accountId) || usage.answeredBy }
      : {}),
    ...(usage.contextTokens === undefined ? {} : { contextTokens: usage.contextTokens }),
    ...(usage.contextBreakdown === undefined ? {} : { contextBreakdown: usage.contextBreakdown }),
    ...(usage.spend === undefined ? {} : { spend: usage.spend }),
  };
  // Approvals other than the default (yolo) show on the button, so a stricter mode is never a surprise.
  const approvalsShown = withControls && approvals !== "yolo";

  return (
    <form
      className="chat-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      // A tap anywhere on the box that is not a control puts the cursor in the text: on a phone the
      // one-line text field alone is a small target (ADR 0039).
      onPointerUp={(event) => {
        const hit = event.target as Element;
        if (hit === textRef.current || hit.closest("button, a, input, select, textarea, label, [role]"))
          return;
        textRef.current?.focus();
      }}
    >
      <ComposerAscii text={text} busy={busy} sent={sent} box={textRef} />
      {queue && queue.items.length > 0 && (
        <ul className="composer-queue" aria-label={t("Waiting for the agent")}>
          {queue.items.map((item) => (
            <li key={item.id} className="composer-queue-item">
              <span
                className="composer-queue-mode muted"
                title={
                  item.mode === "steer"
                    ? t("Reaches the agent once its running tool call finishes")
                    : t("Starts the next turn once this one ends")
                }
              >
                {item.mode === "steer" ? t("Steer") : t("Follow-up")}
              </span>
              <span className="composer-queue-text">{item.text}</span>
              <IconButton
                label={t("Remove from the queue")}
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
        aria-label={t("Message")}
        data-composer=""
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
      {confirmClear && (
        <div className="composer-confirm" role="alert">
          <span>
            {t("Clear what the agent remembers of this conversation? The messages stay on screen.")}
          </span>
          <button
            type="button"
            className="button button-primary button-small"
            disabled={command.busy}
            onClick={() => runCommand("clear", true)}
          >
            {t("Clear")}
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => setConfirmClear(false)}
          >
            {t("Cancel")}
          </button>
        </div>
      )}
      <div className="chat-composer-bar">
        <div className="composer-side">
          {leading}
          {hasMenu && (
            <Popover
              label={t("Conversation options")}
              title={t("Actions, account, thinking, approvals and context")}
              className={
                approvalsShown ? "composer-options-button composer-options-strict" : "composer-options-button"
              }
              panelClassName="composer-options"
              width={320}
              trigger={
                <>
                  <MoreIcon />
                  {approvalsShown && (
                    <span>{t(APPROVAL_MODES.find((m) => m.id === approvals)?.label ?? approvals)}</span>
                  )}
                </>
              }
            >
              {(close) => (
                <>
                  {(commands || onCall || quickActions.length > 0) && (
                    <section className="composer-group" aria-labelledby={`${menuId}-actions`}>
                      <h3 className="composer-group-title" id={`${menuId}-actions`}>
                        {t("Actions")}
                      </h3>
                      {(commands || onCall) && (
                        <div className="composer-commands">
                          {commands && (
                            <>
                              <button
                                type="button"
                                className="composer-command"
                                title={t("Compact: summarise the conversation to free context (/compact)")}
                                disabled={busy || command.busy}
                                onClick={() => {
                                  runCommand("compact", false);
                                  close();
                                }}
                              >
                                <CompactIcon />
                                <span>
                                  {command.busy && !confirmClear
                                    ? t("Summarising the conversation…")
                                    : t("Summarise")}
                                </span>
                              </button>
                              <button
                                type="button"
                                className="composer-command"
                                title={t("Clear: the agent starts fresh, the messages stay visible (/clear)")}
                                disabled={busy || command.busy}
                                onClick={() => {
                                  runCommand("clear", false);
                                  close();
                                }}
                              >
                                <EraserIcon />
                                <span>{t("Clear")}</span>
                              </button>
                              <button
                                type="button"
                                className="composer-command"
                                title={t("New conversation in this folder, with this model (/new)")}
                                onClick={() => {
                                  close();
                                  runCommand("new", false);
                                }}
                              >
                                <NewChatIcon />
                                <span>{t("New conversation")}</span>
                              </button>
                            </>
                          )}
                          {onCall && (
                            <button
                              type="button"
                              className="composer-command"
                              title={t("Call: talk with the agent")}
                              onClick={() => {
                                close();
                                onCall();
                              }}
                            >
                              <PhoneIcon />
                              <span>{t("Call")}</span>
                            </button>
                          )}
                        </div>
                      )}
                      {quickActions.length > 0 && (
                        <QuickActionPicker
                          actions={quickActions}
                          onPick={(action) => target.current.insert(action.text, false)}
                        />
                      )}
                    </section>
                  )}
                  {(withModel || withControls || profileFolder !== undefined) && (
                    <section className="composer-group" aria-labelledby={`${menuId}-settings`}>
                      <h3 className="composer-group-title" id={`${menuId}-settings`}>
                        {t("Settings")}
                      </h3>
                      {withModel && (
                        <AccountPicker model={model} accountId={accountId} onChange={setChoice} />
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
                      {profileFolder !== undefined && (
                        <ProfilePicker
                          listed={listed}
                          problem={profiles && "error" in profiles ? profiles.error : undefined}
                          profile={profile}
                          onPick={pickProfile}
                        />
                      )}
                    </section>
                  )}
                  {usageProps && (
                    <section className="composer-usage" aria-label={t("Usage")}>
                      <UsageDetails {...usageProps} contextOnly />
                    </section>
                  )}
                  {/* The default for new chats is in Settings › Agent › Behaviour; a chat that keeps its
                      cache warm says so here, where it can be changed for this chat alone. */}
                  {usage?.keepWarm && usage.keepWarm.minutes > 0 && (
                    <KeepWarmRow minutes={usage.keepWarm.minutes} set={usage.keepWarm.set} />
                  )}
                </>
              )}
            </Popover>
          )}
          {error && (
            <span className="inline-error" role="alert">
              {error}
            </span>
          )}
          {/* Quiet at rest, as in Claude; it speaks up while recording or while the agent works. */}
          {(recorder.state !== "idle" || busy) && (
            <span className="chat-composer-hint muted">
              {recorder.state === "recording"
                ? t("Listening… press the square to stop")
                : recorder.state === "transcribing"
                  ? t("Turning speech into text on this computer…")
                  : queue
                    ? t("Enter steers · Alt+Enter waits for the turn")
                    : t("You can send once the turn is over")}
            </span>
          )}
        </div>
        <div className="composer-side composer-actions">
          {/* The ring only once something nears its limit; the ⋯ menu always has the numbers. */}
          {usageProps && <UsageIndicator {...usageProps} quiet />}
          {withModel && <ModelPicker model={model} accountId={accountId} onChange={setChoice} />}
          <IconButton
            label={recorder.state === "recording" ? t("Stop recording") : t("Speak instead of typing")}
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
          {busy && stop && (
            <IconButton
              label={t("Stop the agent's turn")}
              tipSide="above"
              className="stop-button"
              disabled={halt.busy}
              onClick={() => {
                dropped.current = queue?.items.map((item) => item.text) ?? [];
                void halt.trigger(stop);
              }}
            >
              <StopIcon />
            </IconButton>
          )}
          {(!busy || !stop || queue) && (
            <button
              type="submit"
              className="send-button"
              disabled={!canSend}
              aria-label={busy && queue ? t("Steer") : t("Send")}
              title={
                busy && queue
                  ? t("Steer (Enter) · Alt+Enter queues a follow-up")
                  : t("Send (Enter) · Shift+Enter for a new line")
              }
            >
              <ArrowUpIcon />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
