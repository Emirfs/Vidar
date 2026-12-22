/**
 * The message box of every conversation: the start screen, a chat and an agent run. The plan's line and
 * the chips (attachments and @ mentions) above the text, then one calm row: + (attach a file, a picture, a
 * screenshot or a box's serial log), the folder, the approval mode, the model with its thinking level, the
 * context ring, the microphone and Send. Typing @ lists files, bots and boxes; / lists the commands and
 * quick actions. While the agent's turn is in progress Stop takes Send's place, and what is sent waits in
 * the conversation's queue, shown as one line above the box.
 */
import {
  type AgentProfileView,
  ApprovalMode,
  type Attachment,
  type ChatControls,
  type ContextBreakdown,
  type QueuedMessage,
  type QueueMode,
  ThinkingEffort,
} from "@vidar/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { clipboardImage, fileAttachment, screenshotName, serialLogAttachment } from "./attachments.ts";
import { botHue, Face, type Mood, moodOf, STATE_WORD } from "./Face.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import {
  ArrowUpIcon,
  AskIcon,
  BoltIcon,
  BoxIcon,
  CheckIcon,
  ClipIcon,
  ClockIcon,
  CloseIcon,
  ImageIcon,
  ListIcon,
  MicIcon,
  NoteIcon,
  PenIcon,
  PhoneIcon,
  PlusIcon,
  ScreenIcon,
  SlashIcon,
  SparkIcon,
  StopIcon,
} from "./icons.tsx";
import { KEEP_WARM, KEEP_WARM_HINT } from "./KeepWarmSettings.tsx";
import { IconButton } from "./keys.tsx";
import { useNav } from "./nav.tsx";
import { offeredModels } from "./offeredModels.ts";
import { matchesQuery, Picker } from "./Picker.tsx";
import { quotaSummary } from "./quota.ts";
import { type Ack, type Request, useStore } from "./store.tsx";
import { ContextRing, type UsageSpend } from "./UsageMeter.tsx";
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
/** The thinking level this device uses for new turns; empty for Auto. */
export const rememberedThinking = (): string => localStorage.getItem(THINKING_KEY) ?? "";
/** The controls a message sent without the composer (a Continue button) goes with: this device's choices. */
export function rememberedControls(): ChatControls {
  return {
    approvals: rememberedApprovals(),
    thinking: ThinkingEffort.safeParse(rememberedThinking()).data ?? "auto",
  };
}

/**
 * The thinking a message goes with for a model with `levels`: the picked level, or `auto` (the service picks
 * a level for each message, ADR 0065); none for a model without levels.
 */
export function thinkingControl(levels: readonly ThinkingEffort[], picked: ThinkingEffort | undefined) {
  return levels.length === 0 ? {} : { thinking: picked ?? ("auto" as const) };
}

/** Remembers a picked approval mode for the next chats and runs on this device. */
export function rememberApprovals(mode: ApprovalMode): void {
  localStorage.setItem(APPROVALS_KEY, mode);
}

/** Remembers a picked thinking level (undefined: Auto) for the next turns on this device. */
export function rememberThinking(level: ThinkingEffort | undefined): void {
  if (level) localStorage.setItem(THINKING_KEY, level);
  else localStorage.removeItem(THINKING_KEY);
}

/** omp's approval modes, in omp's order from strictest, after plan mode (ADR 0041 §3). */
const APPROVAL_MODES: { id: ApprovalMode; label: string; hint: string; icon: ReactNode }[] = [
  {
    id: "plan",
    label: msg("Plan first"),
    hint: msg("Reads and plans; nothing changes until you approve the plan"),
    icon: <ListIcon />,
  },
  {
    id: "always-ask",
    label: msg("Always ask"),
    hint: msg("Reads run; every change and command asks"),
    icon: <AskIcon />,
  },
  {
    id: "write",
    label: msg("Write files"),
    hint: msg("File changes run; commands, devices and Jira ask"),
    icon: <PenIcon />,
  },
  {
    id: "yolo",
    label: msg("Without asking"),
    hint: msg("Everything runs without asking"),
    icon: <BoltIcon />,
  },
];

interface ModelChoice {
  model: string;
  accountId: string;
}

/** Thinking and approval pickers for a new run's dialog; the choice is remembered for the next turns. */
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
              {
                id: "",
                label: t("Auto"),
                hint: t("Low, medium or high for each message"),
                group: t("Thinking"),
              },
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

/** Text waiting for a conversation's message box to appear (`composeIn`). */
const meantFor = new Map<string, string>();

/** Puts `text` into the message box of `conversation` (`chat:<id>`), now or as soon as it is on screen. */
export function composeIn(conversation: string, text: string): void {
  const target = byConversation.get(conversation);
  if (target) target.insert(text, false);
  else meantFor.set(conversation, text);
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

/**
 * What the text before the cursor asks for: `@` and what follows it after a space or at the start (files,
 * bots, boxes), or `/` at the very start of the box (commands and quick actions).
 */
const TRIGGER = /(^|\s)([@/])([^\s@/]*)$/;

/** How many of each kind the @ list shows. */
const AT_SHOWN = 6;

/** What sits above the text: an attachment the model gets, or a mention (`ref`) that goes into the text. */
interface Chip {
  id: string;
  name: string;
  look: "image" | "screen" | "note" | "log" | "file" | "box" | "bot";
  attachment?: Attachment;
  /** Sent as `@ref` in front of the text. */
  ref?: string;
  face?: { hue: number; mood: Mood };
}

const CHIP_ICON: Record<Exclude<Chip["look"], "bot">, ReactNode> = {
  image: <ImageIcon />,
  screen: <ScreenIcon />,
  note: <NoteIcon />,
  log: <BoxIcon />,
  file: <NoteIcon />,
  box: <BoxIcon />,
};

/** One row of a composer list (the + menu, the @ and / lists, the mode and model menus). */
interface Row {
  key: string;
  group?: string;
  icon?: ReactNode;
  label: ReactNode;
  hint?: string;
  /** A second line under the label, for rows that need a sentence (the approval modes). */
  detail?: string;
  on?: boolean;
  disabled?: boolean;
  /** The label in code type (paths, commands). */
  mono?: boolean;
  pick: () => void;
}

/** A composer list: rows under their group headings; `selected` is the row the keyboard is on. */
function Rows({ rows, selected }: { rows: readonly Row[]; selected?: number }) {
  return rows.map((row, index) => (
    <div key={row.key} className="composer-rows-item">
      {row.group !== undefined && row.group !== rows[index - 1]?.group && (
        <div className="composer-pop-group">{row.group}</div>
      )}
      <button
        type="button"
        className="composer-pop-row"
        data-selected={index === selected || undefined}
        data-on={row.on || undefined}
        data-detail={row.detail !== undefined || undefined}
        disabled={row.disabled}
        // The text keeps the focus, so typing goes on after a pick.
        onMouseDown={(event) => event.preventDefault()}
        onClick={row.pick}
      >
        {row.icon}
        {row.detail === undefined ? (
          <span className={row.mono ? "composer-pop-label mono" : "composer-pop-label"}>{row.label}</span>
        ) : (
          <span className="composer-pop-text">
            <span className="composer-pop-label">{row.label}</span>
            <span className="composer-pop-detail">{row.detail}</span>
          </span>
        )}
        {(row.hint !== undefined || row.on) && (
          <span className="composer-pop-hint">
            {row.on && row.hint === undefined ? <CheckIcon /> : row.hint}
          </span>
        )}
      </button>
    </div>
  ));
}

type MenuName = "add" | "mode" | "model";

export function Composer({
  conversation,
  initialModel = "",
  initialAccountId = "",
  withModel = true,
  withControls = false,
  attach = true,
  busy = false,
  stop,
  queue,
  modes,
  leading,
  plan,
  cwd,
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
  /** The + menu attaches files, pictures, screenshots and serial logs; false for engines that take text only. */
  attach?: boolean;
  /**
   * The agent's turn is in progress (waiting on an approval or a question counts): Stop joins Send when
   * `stop` is given, and only a composer with a `queue` can send.
   */
  busy?: boolean;
  /** The request that stops the turn in progress; it empties the queue, whose texts come back into the box. */
  stop?: Request;
  /**
   * The conversation's queue: messages sent while the turn works (Enter steers, Alt+Enter follows up),
   * shown as one line above the box with the next one and a remove button; `drop` builds the request that
   * removes one.
   */
  queue?: { items: readonly QueuedMessage[]; drop: (id: string) => Request };
  /** A row under the text, e.g. the start screen's mode chips. */
  modes?: ReactNode;
  /** Chips shown after + in the row, e.g. the folder. */
  leading?: ReactNode;
  /** The plan's one line, at the top of the box. */
  plan?: ReactNode;
  /** The folder the conversation works in (`~` for home): the @ list offers its files. */
  cwd?: string;
  placeholder: string;
  /**
   * Offers the agent profiles of this folder, as typed (home when empty), in the mode menu; the chosen one
   * goes into `controls.profile`.
   */
  profileFolder?: string;
  /**
   * Builds the request for the text (with the @ mentions in front), the chosen model, account and
   * controls, while busy how it waits (`mode`), and the attachments; the composer clears on success.
   */
  onSend: (
    text: string,
    model: string,
    accountId: string,
    controls: ChatControls,
    mode: QueueMode | undefined,
    attachments: Attachment[],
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
   * The conversation's context ring and what its click shows: context fill and spend. `model` is the
   * engine's own model where there is no picker.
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
    /** A chat's keep-warm minutes and the request that changes them; shown under the ring while on. */
    keepWarm?: { minutes: number; set: (minutes: number) => Request };
  };
  /**
   * The conversation's commands (chats and Vidar's runs), in the / list: compact its context, clear it,
   * start a new conversation like it. Typing /compact, /clear or /new alone in the box does the same.
   */
  commands?: { compact: Request; clear: Request; onNew: () => void };
}) {
  const { request, models, workspace, agentProfiles, listProfiles } = useStore();
  const { open } = useNav();
  const [text, setText] = useState("");
  const [chips, setChips] = useState<Chip[]>([]);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  /** The @ or / list closed with Escape, by where its trigger starts, until the text there changes. */
  const [dismissed, setDismissed] = useState<string>();
  const [selected, setSelected] = useState(0);
  const [menu, setMenu] = useState<{ name: MenuName; left: number }>();
  const [modelQuery, setModelQuery] = useState("");
  const [attachError, setAttachError] = useState<string>();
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
  /** The canonical folder whose listing the mode menu shows, or why the typed folder has none. */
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
  const formRef = useRef<HTMLFormElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const recorder = useRecorder((heard) => {
    setText((now) => (now.trim() ? `${now.trimEnd()} ${heard}` : heard));
    textRef.current?.focus();
  });

  // What goes out: the mentions in front of the text, the attachments after it.
  const mentions = chips.flatMap((chip) => (chip.ref ? [`@${chip.ref}`] : []));
  const outgoing = [...mentions, text.trim()].filter(Boolean).join(" ");
  const attachments = chips.flatMap((chip) => (chip.attachment ? [chip.attachment] : []));
  const send = useAction(
    (mode: QueueMode | undefined) => request(onSend(outgoing, model, accountId, controls, mode, attachments)),
    (ack) => {
      setText((draft) => (draft === text ? "" : draft));
      const sent = new Set(chips.map((chip) => chip.id));
      setChips((now) => now.filter((chip) => !sent.has(chip.id)));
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

  // A quick action from the palette; `sendSoon` sends it once the text is in place.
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
    // Text meant for this conversation's box before it was on screen (a fork from your own message).
    const meant = meantFor.get(conversation);
    if (meant !== undefined) {
      meantFor.delete(conversation);
      self.insert(meant, false);
    }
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

  // A menu closes on a click outside the box and on Escape.
  useEffect(() => {
    if (!menu) return;
    const away = (event: Event) => {
      if (!formRef.current?.contains(event.target as Node)) setMenu(undefined);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(undefined);
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key);
    };
  }, [menu]);

  // A run's model is fixed (no picker) but still says which thinking levels it has.
  const selectedModel = models.find((m) => m.ref === model);
  const levels = selectedModel?.thinkingLevels ?? [];
  // A level the newly picked model lacks falls back to Auto without forgetting the preference.
  const thinking = levels.find((level) => level === thinkingChoice);
  const chosenProfile = profileFolder === undefined ? undefined : profile;
  const controls: ChatControls = {
    approvals,
    ...thinkingControl(levels, thinking),
    ...(chosenProfile ? { profile: chosenProfile } : {}),
  };
  const validChoice =
    !withModel ||
    (selectedModel &&
      (!accountId ||
        workspace?.accounts.some((a) => a.id === accountId && a.provider === selectedModel.provider)));
  const canSend = Boolean(
    (outgoing || attachments.length > 0) && validChoice && (!busy || queue) && !send.busy,
  );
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
  const error = attachError ?? send.error ?? halt.error ?? unqueue.error ?? command.error ?? recorder.error;
  // One try: when the turn is busy or no model is chosen yet, the text stays in the box to send by hand.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fires when a quick action asks to be sent.
  useEffect(() => {
    if (!sendSoon) return;
    setSendSoon(false);
    submit();
  }, [sendSoon]);

  const addChip = (chip: Omit<Chip, "id">) => {
    setChips((now) => [...now, { ...chip, id: crypto.randomUUID() }]);
    setAttachError(undefined);
  };
  /** Turns picked, pasted or captured files into chips; a file that cannot be attached says why. */
  const attachFiles = async (files: readonly File[], look?: Chip["look"]) => {
    for (const file of files) {
      try {
        const attachment = await fileAttachment(file);
        addChip({
          name: attachment.name,
          look: look ?? (attachment.kind === "image" ? "image" : "note"),
          attachment,
        });
      } catch (failure) {
        setAttachError(failure instanceof Error ? failure.message : String(failure));
      }
    }
  };
  const takeScreenshot = async () => {
    try {
      const image = await clipboardImage();
      if (image) addChip({ name: image.name, look: "screen", attachment: image });
      else
        setAttachError(
          t(
            "The clipboard holds no picture. Take a screenshot (Win+Shift+S), then pick this again or paste it.",
          ),
        );
    } catch {
      setAttachError(t("The clipboard could not be read; paste the screenshot into the box instead."));
    }
  };
  const devices = workspace?.devices.list ?? [];
  const serialBoxes = devices.filter((device) => device.port);
  const takeSerialLog = async (deviceId: string, label: string) => {
    const ack = await request({ type: "device_serial_read", deviceId, lines: 300 });
    if (!ack.ok) setAttachError(ack.error ?? t("The request failed."));
    else if (!ack.serialLines?.length) setAttachError(t("{box} has no serial lines yet.", { box: label }));
    else {
      const attachment = serialLogAttachment(label, ack.serialLines);
      addChip({ name: attachment.name, look: "log", attachment });
    }
  };

  // The @ or / list the text before the cursor asks for.
  const match = TRIGGER.exec(text.slice(0, caret));
  const triggerAt = match ? caret - (match[3]?.length ?? 0) - 1 : -1;
  const trigger =
    match && focused && dismissed !== `${triggerAt}:${match[0]}` && (match[2] === "@" || triggerAt === 0)
      ? { kind: match[2] as "@" | "/", query: match[3] ?? "", key: `${triggerAt}:${match[0]}` }
      : undefined;
  const fileQuery = trigger?.kind === "@" && cwd !== undefined ? trigger.query : undefined;
  const [files, setFiles] = useState<{ query: string; list: string[] }>();
  useEffect(() => {
    if (fileQuery === undefined || cwd === undefined) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void request({ type: "files_suggest", cwd: cwd.trim() || "~", query: fileQuery }).then((ack) => {
        if (live) setFiles({ query: fileQuery, list: ack.ok ? (ack.files ?? []) : [] });
      });
    }, FILES_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [fileQuery, cwd, request]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new trigger starts at its first row.
  useEffect(() => setSelected(0), [trigger?.key]);

  /** Takes the trigger's text out of the box; `put` goes in its place. */
  const consume = (put = "") => {
    if (triggerAt < 0) return;
    const next = `${text.slice(0, triggerAt)}${put}${text.slice(caret)}`;
    setText(next);
    const at = triggerAt + put.length;
    setCaret(at);
    window.requestAnimationFrame(() => textRef.current?.setSelectionRange(at, at));
  };
  const triggerRows = (): Row[] => {
    if (!trigger) return [];
    const query = trigger.query;
    if (trigger.kind === "/") {
      const rows: Row[] = [];
      const builtIn = (name: string, hint: string, run: () => void) => {
        if (matchesQuery(`${name} ${hint}`, query))
          rows.push({
            key: name,
            group: t("Commands"),
            icon: <SlashIcon />,
            label: name,
            hint,
            mono: true,
            pick: run,
          });
      };
      if (withControls)
        builtIn("/plan", t("Plan first, then build"), () => {
          consume();
          setApprovals("plan");
        });
      if (commands) {
        builtIn("/compact", t("Summarise the conversation to free context"), () => {
          consume();
          runCommand("compact", false);
        });
        builtIn("/clear", t("The agent starts fresh; the messages stay"), () => {
          consume();
          runCommand("clear", false);
        });
        builtIn("/new", t("New conversation in this folder"), () => {
          consume();
          runCommand("new", false);
        });
      }
      for (const action of workspace?.quickActions ?? []) {
        if (!matchesQuery(`${action.title} ${action.text}`, query)) continue;
        rows.push({
          key: `quick:${action.id}`,
          group: t("Quick actions"),
          icon: <SparkIcon />,
          label: action.title,
          hint: action.text.slice(0, 40),
          pick: () => consume(action.text),
        });
      }
      return rows;
    }
    const rows: Row[] = [];
    const fileList = files && files.query === fileQuery ? files.list : [];
    for (const path of fileList.slice(0, AT_SHOWN))
      rows.push({
        key: `file:${path}`,
        group: t("Files"),
        icon: <NoteIcon />,
        label: path,
        mono: true,
        pick: () => {
          consume();
          addChip({ name: path, look: "file", ref: path });
        },
      });
    const bots = (workspace?.bots ?? []).filter((bot) => matchesQuery(`${bot.name} ${bot.handle}`, query));
    for (const bot of bots.slice(0, AT_SHOWN)) {
      const face = { hue: botHue(bot, devices), mood: moodOf(bot.state) };
      rows.push({
        key: `bot:${bot.id}`,
        group: t("Bots"),
        icon: <Face hue={face.hue} mood={face.mood} size="xs" />,
        label: bot.name,
        hint: t(STATE_WORD[bot.state]),
        pick: () => {
          consume();
          addChip({ name: `@${bot.handle}`, look: "bot", ref: bot.handle, face });
        },
      });
    }
    const boxes = devices.filter((device) =>
      matchesQuery(`${device.label} ${device.aliases.join(" ")}`, query),
    );
    for (const device of boxes.slice(0, AT_SHOWN))
      rows.push({
        key: `box:${device.id}`,
        group: t("Boxes"),
        icon: <BoxIcon />,
        label: device.label,
        hint: [device.online ? t("online") : t("offline"), device.port].filter(Boolean).join(" · "),
        pick: () => {
          consume();
          addChip({ name: device.label, look: "box", ref: device.label });
        },
      });
    return rows;
  };
  const rows = triggerRows();
  const shownSelected = Math.min(selected, Math.max(0, rows.length - 1));

  const toggleMenu = (name: MenuName, button: HTMLElement) => {
    setModelQuery("");
    setMenu((now) => (now?.name === name ? undefined : { name, left: button.offsetLeft }));
  };
  const pickAndClose = (run: () => void) => () => {
    run();
    setMenu(undefined);
  };

  const addRows: Row[] = attach
    ? [
        {
          key: "file",
          icon: <ClipIcon />,
          label: t("Add a file"),
          pick: pickAndClose(() => fileInput.current?.click()),
        },
        {
          key: "image",
          icon: <ImageIcon />,
          label: t("Picture"),
          pick: pickAndClose(() => imageInput.current?.click()),
        },
        {
          key: "screen",
          icon: <ScreenIcon />,
          label: t("Screenshot"),
          hint: t("from the clipboard"),
          pick: pickAndClose(() => void takeScreenshot()),
        },
        ...serialBoxes.map((device) => ({
          key: `log:${device.id}`,
          icon: <BoxIcon />,
          label: serialBoxes.length > 1 ? t("Log from {box}", { box: device.label }) : t("Log from the box"),
          hint: device.port,
          pick: pickAndClose(() => void takeSerialLog(device.id, device.label)),
        })),
      ]
    : [];
  if (onCall)
    addRows.push({ key: "call", icon: <PhoneIcon />, label: t("Voice call"), pick: pickAndClose(onCall) });

  const owner = (workspace?.team.me.role ?? "owner") === "owner";
  const modeRows: Row[] = APPROVAL_MODES.map((mode) => ({
    key: mode.id,
    icon: mode.icon,
    label: t(mode.label),
    detail: t(mode.hint),
    on: mode.id === approvals,
    pick: pickAndClose(() => {
      setApprovals(mode.id);
      rememberApprovals(mode.id);
    }),
  }));
  if (profileFolder !== undefined) {
    const known = (listed?.profiles ?? []).some((p) => p.name === profile);
    modeRows.push({
      key: "profile:none",
      group: t("Profile"),
      label: t("None"),
      hint: t("The agent as it is"),
      on: profile === undefined,
      pick: pickAndClose(() => pickProfile(undefined)),
    });
    for (const p of listed?.profiles ?? [])
      modeRows.push({
        key: `profile:${p.name}`,
        group: t("Profile"),
        label: p.name,
        hint: p.description ?? (p.source === "project" ? t("This folder's") : t("Yours")),
        on: p.name === profile,
        pick: pickAndClose(() => pickProfile(p)),
      });
    if (profile !== undefined && !known)
      modeRows.push({
        key: `profile:${profile}`,
        group: t("Profile"),
        label: profile,
        hint: t("Not in this folder"),
        on: true,
        disabled: true,
        pick: () => undefined,
      });
    for (const problem of listed?.problems ?? [])
      modeRows.push({
        key: `problem:${problem.path}`,
        group: t("Profile"),
        label: problem.path.split(/[\\/]/).at(-1) ?? problem.path,
        hint: problem.error,
        disabled: true,
        pick: () => undefined,
      });
    if (owner)
      modeRows.push({
        key: "profile:manage",
        group: t("Profile"),
        label: t("Manage profiles…"),
        hint: t("Settings › Agent › Behaviour"),
        pick: pickAndClose(() => open({ page: "workspace" }, "here")),
      });
  }

  const providerName = (id: string) => workspace?.providers.find((p) => p.id === id)?.name ?? id;
  const now = new Date().toISOString();
  const accounts = workspace?.accounts ?? [];
  const accountState = (id: string) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) return "";
    return account.needsLogin
      ? t("Needs login")
      : account.limitedUntil && account.limitedUntil > now
        ? t("Rate-limited")
        : "";
  };
  /** Why none of a provider's accounts can answer now: all logged out or all rate-limited. */
  const held = (provider: string) => {
    const list = accounts.filter((a) => a.provider === provider);
    if (list.length && list.every((a) => a.needsLogin)) return t("Needs login");
    return list.length && list.every((a) => accountState(a.id)) ? t("Rate-limited") : "";
  };
  const provider = selectedModel?.provider ?? model.split("/")[0] ?? "";
  const modelRows: Row[] = [];
  if (model && !selectedModel)
    modelRows.push({
      key: `missing:${model}`,
      label: model,
      hint: t("Unavailable"),
      on: true,
      disabled: true,
      pick: () => undefined,
    });
  const offered = offeredModels(models, model);
  for (const m of offered) {
    if (!matchesQuery(`${m.name} ${m.id} ${providerName(m.provider)}`, modelQuery)) continue;
    const hint = held(m.provider);
    modelRows.push({
      key: m.ref,
      group: providerName(m.provider),
      label: m.name,
      ...(hint ? { hint } : {}),
      on: m.ref === model,
      pick: pickAndClose(() =>
        // A model of another provider drops the chosen account: accounts are per provider.
        setChoice({ model: m.ref, accountId: m.provider === provider ? accountId : "" }),
      ),
    });
  }
  const providerAccounts = accounts.filter((a) => a.provider === provider);
  const accountRows: Row[] =
    withModel && providerAccounts.length > 0
      ? [
          {
            key: "account:auto",
            group: t("Account"),
            label: t("Automatic"),
            hint: t("Use provider rotation"),
            on: accountId === "",
            pick: pickAndClose(() => setChoice({ model, accountId: "" })),
          },
          ...providerAccounts.map((a) => ({
            key: `account:${a.id}`,
            group: t("Account"),
            label: a.label,
            // Its status, else how much of its plan windows is used.
            hint: accountState(a.id) || quotaSummary(a.quota, Date.now()),
            on: a.id === accountId,
            pick: pickAndClose(() => setChoice({ model, accountId: a.id })),
          })),
        ]
      : [];
  const pickThinking = (next: ThinkingEffort | undefined) => {
    setThinkingChoice(next ?? "");
    rememberThinking(next);
  };
  const thinkingWord = (thinking ? t(THINKING_LABEL[thinking]) : t("Auto")).toLocaleLowerCase(locale());
  const showModelChip = withModel || (withControls && levels.length > 0);
  const modelLabel = withModel
    ? (selectedModel?.name ?? (model ? t("{model} (unavailable)", { model }) : t("Choose a model")))
    : undefined;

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
  const mode = APPROVAL_MODES.find((m) => m.id === approvals);
  const next = queue?.items[0];
  const shownPlaceholder = t("{text} · @ to add, / for commands", {
    text: busy && queue ? t("Add to the queue") : placeholder,
  });

  return (
    <form
      ref={formRef}
      className="chat-composer composer"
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
      {queue && next && (
        <div
          className="composer-queue-line"
          title={
            next.mode === "steer"
              ? t("Reaches the agent once its running tool call finishes")
              : t("Starts the next turn once this one ends")
          }
        >
          <ClockIcon />
          <b>{plural(queue.items.length, "{count} message queued", "{count} messages queued")}</b>
          <span className="composer-queue-text">
            {next.text}
            {next.attachments && ` · ${next.attachments.map((a) => a.name).join(", ")}`}
          </span>
          <button
            type="button"
            className="composer-x"
            aria-label={t("Remove from the queue")}
            title={t("Remove from the queue")}
            disabled={unqueue.busy}
            onClick={() => void unqueue.trigger(queue.drop(next.id))}
          >
            <CloseIcon />
          </button>
        </div>
      )}
      {plan && <div className="composer-plan">{plan}</div>}
      {chips.length > 0 && (
        <div className="composer-chips">
          {chips.map((chip) => (
            <span key={chip.id} className="composer-chip" data-look={chip.look}>
              {chip.face ? (
                <Face hue={chip.face.hue} mood={chip.face.mood} size="xs" />
              ) : (
                CHIP_ICON[chip.look as Exclude<Chip["look"], "bot">]
              )}
              <span className="composer-chip-name">{chip.name}</span>
              <button
                type="button"
                className="composer-x"
                aria-label={t("Take {name} out of the message", { name: chip.name })}
                title={t("Remove")}
                onClick={() => setChips((now) => now.filter((c) => c.id !== chip.id))}
              >
                <CloseIcon />
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={textRef}
        value={text}
        rows={1}
        placeholder={shownPlaceholder}
        aria-label={t("Message")}
        data-composer=""
        onChange={(event) => {
          setText(event.target.value);
          setCaret(event.target.selectionStart);
          // Typing again reopens a list closed with Escape.
          setDismissed(undefined);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onFocus={() => {
          setFocused(true);
          // The palette's quick actions go to the message box used last.
          composers.splice(composers.indexOf(target.current), 1);
          composers.unshift(target.current);
        }}
        onBlur={() => setFocused(false)}
        onPaste={(event) => {
          const pasted = [...event.clipboardData.files];
          if (!attach || pasted.length === 0) return;
          event.preventDefault();
          void attachFiles(
            // A screenshot pasted from the clipboard comes as "image.png": it gets a name from the time.
            pasted.map((file) =>
              file.type.startsWith("image/") && /^(image\.\w+|[^.]*)$/.test(file.name)
                ? new File([file], screenshotName(), { type: file.type })
                : file,
            ),
            pasted.every((file) => file.type.startsWith("image/")) ? "screen" : undefined,
          );
        }}
        onKeyDown={(event) => {
          if (trigger && rows.length > 0 && !event.nativeEvent.isComposing) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setSelected((shownSelected + step + rows.length) % rows.length);
              return;
            }
            if ((event.key === "Enter" && !event.shiftKey && !event.altKey) || event.key === "Tab") {
              event.preventDefault();
              rows[shownSelected]?.pick();
              return;
            }
          }
          if (trigger && event.key === "Escape") {
            event.preventDefault();
            setDismissed(trigger.key);
            return;
          }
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
      {(error || recorder.state !== "idle" || (command.busy && !confirmClear)) && (
        <div className="composer-note">
          {error ? (
            <span className="inline-error" role="alert">
              {error}
            </span>
          ) : (
            <span className="muted">
              {recorder.state === "recording"
                ? t("Listening… press the square to stop")
                : recorder.state === "transcribing"
                  ? t("Turning speech into text on this computer…")
                  : t("Summarising the conversation…")}
            </span>
          )}
        </div>
      )}
      <div className="composer-row">
        {addRows.length > 0 && (
          <button
            type="button"
            className="composer-o composer-icon"
            aria-label={t("Add")}
            title={t("Add a file, a picture, a screenshot or a log")}
            aria-expanded={menu?.name === "add"}
            onClick={(event) => toggleMenu("add", event.currentTarget)}
          >
            <PlusIcon />
          </button>
        )}
        {leading}
        {withControls && mode && (
          <button
            type="button"
            className="composer-o"
            data-mode={approvals}
            title={t(mode.hint)}
            aria-expanded={menu?.name === "mode"}
            onClick={(event) => toggleMenu("mode", event.currentTarget)}
          >
            {mode.icon}
            <span className="composer-o-value">{t(mode.label)}</span>
            {chosenProfile && <span className="composer-o-extra">· {chosenProfile}</span>}
          </button>
        )}
        {showModelChip && (
          <button
            type="button"
            className="composer-o composer-model"
            title={
              selectedModel ? `${providerName(selectedModel.provider)} · ${selectedModel.name}` : undefined
            }
            aria-expanded={menu?.name === "model"}
            onClick={(event) => toggleMenu("model", event.currentTarget)}
          >
            {modelLabel && <span className="composer-o-value">{modelLabel}</span>}
            {levels.length > 0 && (
              <span className="composer-o-extra">
                {modelLabel ? "· " : ""}
                {thinkingWord}
              </span>
            )}
          </button>
        )}
        <span className="composer-row-gap" />
        {usageProps && (
          <ContextRing {...usageProps}>
            {/* The default for new chats is in Settings › Agent › Behaviour; a chat that keeps its cache warm
                says so here, where it can be changed for this chat alone. */}
            {usage?.keepWarm && usage.keepWarm.minutes > 0 && (
              <KeepWarmRow minutes={usage.keepWarm.minutes} set={usage.keepWarm.set} />
            )}
          </ContextRing>
        )}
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
        {busy && stop && !(queue && outgoing) ? (
          <button
            type="button"
            className="send-button composer-stop"
            aria-label={t("Stop the agent's turn")}
            title={t("Stop the agent's turn")}
            disabled={halt.busy}
            onClick={() => {
              dropped.current = queue?.items.map((item) => item.text) ?? [];
              void halt.trigger(stop);
            }}
          />
        ) : (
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
      {menu?.name === "add" && (
        <div className="composer-pop" style={{ left: menu.left }} role="menu" aria-label={t("Add")}>
          <Rows rows={addRows} />
        </div>
      )}
      {menu?.name === "mode" && (
        <div
          className="composer-pop composer-pop-wide"
          style={{ left: menu.left }}
          role="menu"
          aria-label={t("Approvals")}
        >
          <Rows rows={modeRows} />
        </div>
      )}
      {menu?.name === "model" && (
        <div
          className="composer-pop composer-pop-wide"
          style={{ left: menu.left }}
          role="menu"
          aria-label={t("Model")}
        >
          {withModel && offered.length > 8 && (
            <input
              className="composer-pop-search"
              // biome-ignore lint/a11y/noAutofocus: the menu opened for this search.
              autoFocus
              value={modelQuery}
              placeholder={t("Search models and providers")}
              onChange={(event) => setModelQuery(event.target.value)}
            />
          )}
          {withModel && <Rows rows={modelRows} />}
          {withModel && models.length === 0 && (
            <p className="composer-pop-empty">{t("Add a model account to choose a model.")}</p>
          )}
          {levels.length > 0 && (
            <>
              <div className="composer-pop-group">{t("Thinking")}</div>
              <div className="composer-levels">
                {[undefined, ...levels].map((level) => (
                  <button
                    key={level ?? "auto"}
                    type="button"
                    data-on={level === thinking || undefined}
                    onClick={() => pickThinking(level)}
                  >
                    {level ? t(THINKING_LABEL[level]) : t("Auto")}
                  </button>
                ))}
              </div>
            </>
          )}
          <Rows rows={accountRows} />
        </div>
      )}
      {trigger && rows.length > 0 && (
        <div
          className="composer-pop composer-at"
          role="listbox"
          aria-label={trigger.kind === "@" ? t("Add") : t("Commands")}
        >
          <Rows rows={rows} selected={shownSelected} />
        </div>
      )}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          void attachFiles([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
      <input
        ref={imageInput}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(event) => {
          void attachFiles([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
    </form>
  );
}

/** How long the folder must stay as typed before its profiles are asked for. */
const PROFILE_LIST_DELAY_MS = 300;
/** How long the text after @ must stay as typed before the folder's files are asked for. */
const FILES_DELAY_MS = 120;

/** A chat's keep-warm choice on one line under the context ring; what it does is its tooltip. */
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
