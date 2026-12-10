/**
 * The Agents panel: the agents a conversation talks to, beside its thread (ADR 0021, 0022). When the agent
 * writes to another chat, run, device agent or bot (`agent_send`), it opens inside the conversation's own pane, like
 * the design does (`ChatDrawing` in CadPanel.tsx), so it is there again whenever the conversation is opened.
 * Each agent is a card: its short name, what it is and its live status, then the messages this conversation
 * and the agent exchanged as a small thread (who wrote, when, the full text, an answer still awaited), and
 * under each message the steps the agent took on it, in plain words with the tool's own name beside. Related
 * agents sit under one heading (a bot under its lead, an agent under the one that wrote to it), and their
 * thread is the one with that heading. Each card says how far the agent is (ADR 0037): how long its turn
 * has run, its plan step, about how long is left, or why it waits. Each card folds open, opens its
 * conversation in a pane beside, and the panel resizes, enlarges, hides and comes back.
 */
import type { PaneView, RunEvent, WorkspaceState } from "@vidar/protocol";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BotProgressLines } from "./BotsAtWork.tsx";
import { botProgress, clockTime, threadProgress } from "./botWork.ts";
import { type ConversationRef, type TimelineItem, timelineOf } from "./DeviceAgentPanel.tsx";
import {
  contactsOf,
  type ExchangeMessage,
  exchangeWith,
  type FollowNode,
  type FollowStep,
  flattenFollow,
  followTree,
  latestSteps,
  shortTitle,
  type ToolAction,
  workOn,
} from "./followTree.ts";
import { msg, plural, t } from "./i18n.tsx";
import { AgentIcon, BotIcon, ChatIcon, ChevronIcon, ChipIcon, RunsIcon, SplitRightIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useNow, WorkingWave } from "./ui.tsx";

/** How the panel sits beside the thread: open or hidden, its share of the width, and whether enlarged. */
interface FollowSide {
  open: boolean;
  /** The panel's share of the conversation's width, 0.2 to 0.8. */
  ratio: number;
  /** Enlarged: the panel takes all but a narrow column for the conversation. */
  wide: boolean;
}

const SIDE_KEY = "vidar.agents-beside.";
/** The thread leads: the panel follows the others in about a third of the width. */
const DEFAULT_SIDE: FollowSide = { open: true, ratio: 0.36, wide: false };
const MIN_RATIO = 0.2;
const MAX_RATIO = 0.8;
const clamp = (ratio: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));

function readSide(conversation: string): FollowSide {
  try {
    const saved = JSON.parse(
      localStorage.getItem(SIDE_KEY + conversation) ?? "null",
    ) as Partial<FollowSide> | null;
    if (!saved) return DEFAULT_SIDE;
    return {
      open: saved.open !== false,
      ratio: clamp(typeof saved.ratio === "number" ? saved.ratio : DEFAULT_SIDE.ratio),
      wide: saved.wide === true,
    };
  } catch {
    return DEFAULT_SIDE;
  }
}

/** The panel's side, kept per conversation in this browser: coming back to the chat brings it back as it was. */
function useFollowSide(conversation: string): [FollowSide, (change: Partial<FollowSide>) => void] {
  const [side, setSide] = useState(() => readSide(conversation));
  useEffect(() => setSide(readSide(conversation)), [conversation]);
  const change = useCallback(
    (next: Partial<FollowSide>) =>
      setSide((current) => {
        const merged = { ...current, ...next };
        try {
          localStorage.setItem(SIDE_KEY + conversation, JSON.stringify(merged));
        } catch {
          // Not remembered after a reload; the panel still shows it now.
        }
        return merged;
      }),
    [conversation],
  );
  return [side, change];
}

const KIND_ICON = {
  chat: <ChatIcon />,
  run: <RunsIcon />,
  device: <ChipIcon />,
  bot: <BotIcon />,
} as const;

/** What a status says; a status the service adds later shows as it came. */
const STATUS_LABEL: Record<string, string> = {
  listening: msg("listening"),
  thinking: msg("thinking"),
  acting: msg("acting"),
  working: msg("working"),
  waiting: msg("waiting"),
  starting: msg("starting"),
  idle: msg("idle"),
  done: msg("done"),
  failed: msg("failed"),
  cancelled: msg("stopped"),
  interrupted: msg("cut off"),
  paused: msg("paused"),
  slowed: msg("slowed"),
  off: msg("off"),
  queued: msg("waiting for a turn"),
  retrying: msg("retrying"),
  stuck: msg("stopped"),
};

const BUSY = new Set(["thinking", "acting", "working", "starting", "waiting"]);

const KIND_LABEL: Record<FollowNode["kind"], string> = {
  chat: msg("Chat"),
  run: msg("Run"),
  device: msg("Device"),
  bot: msg("Bot"),
};

const STEP_LABEL: Record<Exclude<FollowStep["kind"], "tool" | "message">, string> = {
  approval: msg("Asked for your approval"),
  answer: msg("Answered"),
  told: msg("Told"),
  error: msg("Error"),
  thinking: msg("Thought"),
  wake: msg("Woke"),
};

/** A tool call in plain words; the tool's own name stays beside it. */
const ACTION_LABEL: Record<ToolAction, string> = {
  shell: msg("Ran a command"),
  search: msg("Searched"),
  read: msg("Read a file"),
  edit: msg("Changed a file"),
  web: msg("Looked on the web"),
  plan: msg("Updated its plan"),
  agents: msg("Looked at the other agents"),
  device: msg("Worked with a device"),
  design: msg("Worked on a design"),
  other: msg("Used a tool"),
};

/** A message longer than this folds to a few lines until opened. */
const FOLD_CHARS = 280;
const FOLD_LINES = 5;

/** The node a conversation is on the Agents canvas: a bot's or a device's chat is that agent. */
function nodeOfConversation(conversation: string, workspace: WorkspaceState | undefined): string {
  const [kind, ...rest] = conversation.split(":");
  const id = rest.join(":");
  if (kind === "chat" && workspace) {
    const bot = workspace.bots.find((b) => b.chatId === id);
    if (bot) return `bot:${bot.id}`;
    const device = workspace.devices.list.find((d) => d.chatId === id);
    if (device) return `device:${device.id}`;
  }
  return conversation;
}

/** The thread an agent talks in: its chat or run; a bot's or device's own chat once it has one. */
function conversationOf(
  entry: Pick<FollowNode, "kind" | "id">,
  workspace: WorkspaceState | undefined,
): ConversationRef | undefined {
  if (entry.kind === "chat" || entry.kind === "run") return { kind: entry.kind, id: entry.id };
  const chatId =
    entry.kind === "bot"
      ? workspace?.bots.find((b) => b.id === entry.id)?.chatId
      : workspace?.devices.list.find((d) => d.id === entry.id)?.chatId;
  return chatId ? { kind: "chat", id: chatId } : undefined;
}

/** An agent's status: the canvas's word for it, else its summary's. */
function statusOf(
  entry: Pick<FollowNode, "node" | "kind" | "id">,
  workspace: WorkspaceState | undefined,
): string {
  const fromGraph = workspace?.agentGraph.nodes.find((n) => n.id === entry.node)?.status;
  if (fromGraph) return fromGraph;
  if (entry.kind === "chat") return workspace?.chats.find((c) => c.id === entry.id)?.status ?? "idle";
  if (entry.kind === "run") return workspace?.runs.find((r) => r.id === entry.id)?.status ?? "idle";
  if (entry.kind === "bot") return workspace?.bots.find((b) => b.id === entry.id)?.state ?? "off";
  return workspace?.devices.list.find((d) => d.id === entry.id)?.agent.state ?? "off";
}

/** An agent's name as the workspace knows it now (a chat renamed since), else as its messages said. */
function nameOf(
  entry: Pick<FollowNode, "kind" | "id" | "title">,
  workspace: WorkspaceState | undefined,
): string {
  const named =
    entry.kind === "chat"
      ? workspace?.chats.find((c) => c.id === entry.id)?.title
      : entry.kind === "run"
        ? workspace?.runs.find((r) => r.id === entry.id)?.title
        : entry.kind === "bot"
          ? workspace?.bots.find((b) => b.id === entry.id)?.name
          : workspace?.devices.list.find((d) => d.id === entry.id)?.label;
  return named?.trim() || entry.title;
}

/** Where "open" takes an agent: its conversation, else its page. */
function viewOf(entry: FollowNode, conversation: ConversationRef | undefined): PaneView {
  if (conversation)
    return conversation.kind === "chat"
      ? { page: "chat", chatId: conversation.id }
      : { page: "run", runId: conversation.id };
  return entry.kind === "bot" ? { page: "bots", botId: entry.id } : { page: "devices" };
}

/** The threads the panel follows, read from the store and kept live (each is opened once). */
function useThreads(): (ref: ConversationRef | undefined) => readonly TimelineItem[] | undefined {
  const { chatMessages, events } = useStore();
  return useMemo(() => {
    const cache = new Map<string, TimelineItem[]>();
    return (ref) => {
      if (!ref) return undefined;
      const key = `${ref.kind}:${ref.id}`;
      const cached = cache.get(key);
      if (cached) return cached;
      const source = ref.kind === "chat" ? chatMessages.get(ref.id) : events.get(ref.id);
      if (!source) return undefined;
      const items = timelineOf(ref, source);
      cache.set(key, items);
      return items;
    };
  }, [chatMessages, events]);
}

/** What a step did, in plain words: a tool call by what it does, a message by who it went to. */
function stepLabel(step: FollowStep): string {
  if (step.kind === "tool") return t(ACTION_LABEL[step.action ?? "other"]);
  if (step.kind === "message") return step.label ?? "";
  return t(STEP_LABEL[step.kind]);
}

/** One step the agent took: what it did in plain words, its detail, and the tool's own name. */
function StepLine({ step, live }: { step: FollowStep; live: boolean }) {
  const tool = step.kind === "tool";
  const approval = step.kind === "approval";
  const running = tool && step.ok === undefined;
  const label = stepLabel(step);
  return (
    <li
      className="follow-step"
      data-kind={step.kind}
      data-ok={step.ok === undefined ? undefined : String(step.ok)}
      data-running={(running && live) || undefined}
    >
      <span className="follow-step-mark" aria-hidden="true">
        {running
          ? live
            ? "*"
            : "·"
          : step.ok === false || step.kind === "error"
            ? "✗"
            : step.ok === true
              ? "✓"
              : "·"}
      </span>
      <span className="follow-step-line">
        <span className="follow-step-label">
          {label}
          {running && <span className="sr-only">{` (${t("running")})`}</span>}
          {step.ok === false && (
            <span className="sr-only">{` (${approval ? t("Denied") : t("failed")})`}</span>
          )}
        </span>
        {(tool || approval) && (
          <code className="follow-step-tool" title={t("The tool it used")}>
            {step.label}
          </code>
        )}
      </span>
      {step.text && (
        <span className="follow-step-text" title={step.text}>
          {step.text}
        </span>
      )}
    </li>
  );
}

/** A message's text: a long one folds to a few lines until "Show all". */
function FoldText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > FOLD_CHARS || text.split("\n").length > FOLD_LINES;
  return (
    <>
      <p className="follow-msg-text" data-folded={long && !open ? true : undefined}>
        {text}
      </p>
      {long && (
        <button type="button" className="link-button follow-more" onClick={() => setOpen(!open)}>
          {open ? t("Show less") : t("Show all")}
        </button>
      )}
    </>
  );
}

/** The steps the agent took on one message, folded under it; the latest one opens by itself. */
function MessageWork({
  steps,
  hidden,
  startOpen,
  live,
}: {
  steps: FollowStep[];
  hidden: number;
  startOpen: boolean;
  live: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const count = steps.length + hidden;
  return (
    <details
      className="follow-work"
      open={open}
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="follow-work-summary">
        <span className="follow-work-chevron" aria-hidden="true">
          <ChevronIcon />
        </span>
        {t("How it worked on it")}
        <span className="follow-work-count">{plural(count, "{count} step", "{count} steps")}</span>
      </summary>
      <ol className="follow-steps">
        {hidden > 0 && (
          <li className="follow-step-hidden">
            {plural(hidden, "{count} earlier step", "{count} earlier steps")}
          </li>
        )}
        {steps.map((step, index) => (
          <StepLine key={step.key} step={step} live={live && index === steps.length - 1} />
        ))}
      </ol>
    </details>
  );
}

/** What the agent writes or thinks right now, as it streams in. */
function LiveLine({ text, writing }: { text: string; writing: boolean }) {
  return (
    <div className="follow-live" aria-live="polite">
      <span className="follow-live-head">
        <WorkingWave />
        {writing ? t("Writing its answer…") : t("Thinking…")}
      </span>
      <p>{text.slice(-600)}</p>
    </div>
  );
}

/**
 * The messages between the conversation above the card (`us`) and the agent (`them`), as a small thread:
 * who wrote to whom and when, the text, the steps the agent took on each message, and an answer still
 * awaited. The agent's live writing shows under the message it is on.
 */
function Exchange({
  messages,
  us,
  them,
  peerItems,
  busy,
  needsYou,
  live,
  writing,
}: {
  messages: ExchangeMessage[];
  us: string;
  them: string;
  peerItems: readonly TimelineItem[] | undefined;
  busy: boolean;
  /** The agent waits for the owner (an approval or a question) before it can go on. */
  needsYou: boolean;
  live: string | undefined;
  writing: boolean;
}) {
  const lastOut = messages.findLastIndex((m) => m.direction === "out" && !m.reply);
  const work = useMemo(
    () =>
      new Map(
        messages
          .filter((m) => m.direction === "out" && !m.reply)
          .map((m) => [m.messageId, peerItems ? workOn(peerItems, m.messageId) : undefined] as const),
      ),
    [messages, peerItems],
  );
  const onIt = lastOut >= 0 && busy && work.get(messages[lastOut]?.messageId ?? "")?.ended !== true;
  return (
    <>
      <ol className="follow-thread" aria-label={t("Messages between {us} and {them}", { us, them })}>
        {messages.map((m, index) => {
          const done = m.direction === "out" && !m.reply ? work.get(m.messageId) : undefined;
          const current = index === lastOut && onIt;
          const working = current && !needsYou;
          return (
            <li key={m.key} className="follow-msg" data-from={m.direction === "out" ? "us" : "them"}>
              <div className="follow-bubble">
                <div className="follow-msg-head">
                  <span className="follow-msg-who">
                    <strong className="follow-msg-from">{m.direction === "out" ? us : them}</strong>
                    <span aria-hidden="true"> → </span>
                    <span className="sr-only"> {t("to")} </span>
                    {m.direction === "out" ? them : us}
                  </span>
                  {m.reply && <span className="follow-tag">{t("answer")}</span>}
                  <time className="follow-msg-time" dateTime={m.at} title={new Date(m.at).toLocaleString()}>
                    {clockTime(m.at)}
                  </time>
                </div>
                <FoldText text={m.text} />
              </div>
              {done && done.steps.length + done.hidden > 0 && (
                <MessageWork
                  steps={done.steps}
                  hidden={done.hidden}
                  startOpen={index === lastOut}
                  live={working}
                />
              )}
              {current && live && <LiveLine text={live} writing={writing} />}
              {m.answer === "waiting" && (
                <p
                  className="follow-await"
                  data-live={working || undefined}
                  data-attention={(current && needsYou) || undefined}
                >
                  {working && !live && <WorkingWave />}
                  {current && needsYou && <span className="follow-dot" aria-hidden="true" />}
                  {m.direction === "in"
                    ? t("{name} waits for an answer from {us}", { name: them, us })
                    : current && needsYou
                      ? t("{name} waits for you (an approval or a question) before it can answer", {
                          name: them,
                        })
                      : working
                        ? t("{name} is on it; the answer comes back here", { name: them })
                        : t("Waiting for an answer")}
                </p>
              )}
              {m.answer === "none" && (
                <p className="follow-await" data-none>
                  {t("No answer came")}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {busy && live && !onIt && <LiveLine text={live} writing={writing} />}
    </>
  );
}

/** A folded card in a line or two: the work in progress, else the last message, else the last step. */
function previewOf(
  messages: ExchangeMessage[],
  last: FollowStep | undefined,
  us: string,
  them: string,
  live: string | undefined,
): string {
  if (live) return live.slice(-160);
  const message = messages.at(-1);
  if (message) {
    const text = `${message.direction === "out" ? us : them}: ${message.text.replace(/\s+/g, " ")}`;
    return message.answer === "waiting" ? `${t("Waiting for an answer")} · ${text}` : text;
  }
  if (!last) return "";
  return `${stepLabel(last)}: ${last.text}`;
}

type Threads = (ref: ConversationRef | undefined) => readonly TimelineItem[] | undefined;

function FollowCard({
  entry,
  threads,
  expanded,
  onToggle,
  now,
  usItems,
  us,
}: {
  entry: FollowNode;
  threads: Threads;
  expanded: (entry: FollowNode, busy: boolean) => boolean;
  onToggle: (node: string, open: boolean) => void;
  now: number;
  /** The thread of the conversation the card sits under: the one it exchanged these messages with. */
  usItems: readonly TimelineItem[] | undefined;
  /** What that conversation is called on the card. */
  us: string;
}): ReactNode {
  const { workspace, streams } = useStore();
  const { open } = useNav();
  const conversation = conversationOf(entry, workspace);
  const items = threads(conversation);
  const status = statusOf(entry, workspace);
  const busy = BUSY.has(status);
  const isOpen = expanded(entry, busy);
  const fullName = nameOf(entry, workspace);
  const name = shortTitle(fullName);
  const messages = useMemo(() => exchangeWith(usItems ?? [], entry.node), [usItems, entry.node]);
  const steps = useMemo(() => latestSteps(items ?? [], 8), [items]);
  const stream = conversation ? streams.get(`${conversation.kind}:${conversation.id}`) : undefined;
  const live = busy ? stream?.text || stream?.thinking || undefined : undefined;
  const last = steps.at(-1);
  const lastAt = last && last.at > entry.lastAt ? last.at : entry.lastAt;
  // A bot (a device's agent is one too) says how far it is; another chat or run from its thread.
  const bot =
    entry.kind === "bot"
      ? workspace?.bots.find((b) => b.id === entry.id)
      : entry.kind === "device"
        ? workspace?.bots.find((b) => b.deviceId === entry.id)
        : undefined;
  const progress = bot ? botProgress(bot, now) : threadProgress(items ?? [], busy, now);
  const showProgress = progress !== undefined && (bot === undefined || progress.tone !== "idle");
  const preview = previewOf(messages, last, us, name, live);
  const statusText = t(STATUS_LABEL[status] ?? status);
  return (
    <li className="follow-card" data-kind={entry.kind} data-status={status} data-busy={busy || undefined}>
      <div className="follow-card-head">
        <button
          type="button"
          className="follow-toggle"
          aria-expanded={isOpen}
          onClick={() => onToggle(entry.node, !isOpen)}
          title={isOpen ? t("Fold the card") : t("Show the messages and the steps")}
        >
          <span className="follow-chevron" data-open={isOpen}>
            <ChevronIcon />
          </span>
          <span className="follow-icon">{KIND_ICON[entry.kind]}</span>
          <span className="follow-name">
            <span className="follow-title" title={fullName}>
              {name}
            </span>
            <span className="follow-meta">
              <span>{t(KIND_LABEL[entry.kind])}</span>
              <span className="follow-status">
                {busy && status !== "waiting" ? (
                  <WorkingWave />
                ) : (
                  <span className="follow-dot" aria-hidden="true" />
                )}
                {statusText}
              </span>
            </span>
          </span>
          <span className="follow-when">{timeAgo(lastAt, now)}</span>
        </button>
        <IconButton
          label={t("Open its conversation beside this one")}
          onClick={() => open(viewOf(entry, conversation), "right")}
        >
          <SplitRightIcon />
        </IconButton>
      </div>
      {showProgress && (
        <div className="follow-progress">
          <BotProgressLines progress={progress} compact />
        </div>
      )}
      {!isOpen && preview && (
        <p className="follow-now" data-live={live ? true : undefined}>
          {preview}
        </p>
      )}
      {isOpen && (
        <div className="follow-body">
          {messages.length > 0 ? (
            <Exchange
              messages={messages}
              us={shortTitle(us, 28)}
              them={shortTitle(fullName, 28)}
              peerItems={items}
              busy={busy}
              needsYou={status === "waiting"}
              live={live}
              writing={Boolean(stream?.text)}
            />
          ) : (
            <>
              {live && <LiveLine text={live} writing={Boolean(stream?.text)} />}
              {items === undefined && conversation ? (
                <p className="muted follow-quiet">{t("Loading…")}</p>
              ) : steps.length === 0 ? (
                <p className="muted follow-quiet">
                  {conversation ? t("No messages or steps yet.") : t("This agent has no conversation yet.")}
                </p>
              ) : (
                <section className="follow-latest" aria-label={t("Its latest steps")}>
                  <span className="follow-section-label">{t("Its latest steps")}</span>
                  <ol className="follow-steps">
                    {steps.map((step, index) => (
                      <StepLine key={step.key} step={step} live={busy && index === steps.length - 1} />
                    ))}
                  </ol>
                </section>
              )}
            </>
          )}
        </div>
      )}
      {entry.children.length > 0 && (
        <ol className="follow-group" aria-label={t("Working with {title}", { title: name })}>
          {entry.children.map((child) => (
            <FollowCard
              key={child.node}
              entry={child}
              threads={threads}
              expanded={expanded}
              onToggle={onToggle}
              now={now}
              usItems={items}
              us={name}
            />
          ))}
        </ol>
      )}
    </li>
  );
}

/**
 * A conversation that talks to other agents shows them beside its thread, inside the conversation's own
 * pane. A new message to another agent opens it again; Hide folds it away and the Agents button on the
 * thread brings it back.
 */
export function ChatAgents({
  conversation,
  events,
  loaded,
  children,
}: {
  /** `chat:<id>` or `run:<id>`. */
  conversation: string;
  events: readonly RunEvent[];
  loaded: boolean;
  children: ReactNode;
}) {
  const { workspace, openChat, openRun } = useStore();
  const { open } = useNav();
  const now = useNow(5_000);
  const threads = useThreads();
  const [side, change] = useFollowSide(conversation);
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const split = useRef<HTMLDivElement>(null);
  const seen = useRef<number | undefined>(undefined);

  const root = nodeOfConversation(conversation, workspace);
  const rootRef = useMemo<ConversationRef>(() => {
    const [kind, ...rest] = conversation.split(":");
    return { kind: kind === "run" ? "run" : "chat", id: rest.join(":") };
  }, [conversation]);

  const tree = useMemo(() => {
    const leads = new Map<string, string>(
      (workspace?.bots ?? []).flatMap((b) => (b.leadId ? [[`bot:${b.id}`, `bot:${b.leadId}`] as const] : [])),
    );
    const contactsFor = (node: string) => {
      if (node === root) return contactsOf(threads(rootRef) ?? []);
      const [kind, ...rest] = node.split(":");
      const ref = conversationOf({ kind: kind as FollowNode["kind"], id: rest.join(":") }, workspace);
      const items = threads(ref);
      return items ? contactsOf(items) : undefined;
    };
    return followTree(root, contactsFor, (node) => leads.get(node));
  }, [root, rootRef, threads, workspace]);
  const all = useMemo(() => flattenFollow(tree), [tree]);
  const rootItems = threads(rootRef);

  // Every agent in the panel is followed live: its thread is opened once.
  const refs = all.map((entry) => conversationOf(entry, workspace));
  const refKey = refs.map((ref) => (ref ? `${ref.kind}:${ref.id}` : "")).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refKey` stands for `refs`, which is new each render.
  useEffect(() => {
    for (const ref of refs)
      if (ref?.kind === "chat") openChat(ref.id);
      else if (ref?.kind === "run") openRun(ref.id);
  }, [refKey, openChat, openRun]);

  // Writing to another agent (again) opens the panel; messages already there when the chat loaded keep
  // whatever the user chose.
  const sent = events.filter(
    (event) =>
      event.kind === "agent_message" && event.direction === "out" && !event.messageId.endsWith(":reply"),
  ).length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another conversation starts counting afresh.
  useEffect(() => {
    seen.current = undefined;
  }, [conversation]);
  useEffect(() => {
    if (!loaded) return;
    if (seen.current === undefined) {
      seen.current = sent;
      return;
    }
    if (sent > seen.current) change({ open: true });
    seen.current = sent;
  }, [sent, loaded, change]);

  // A card opens by itself while its agent works, or when it is the only one.
  const single = all.length === 1;
  const expanded = useCallback(
    (entry: FollowNode, busy: boolean) => toggled.get(entry.node) ?? (busy || single),
    [toggled, single],
  );
  const onToggle = useCallback(
    (node: string, value: boolean) => setToggled((map) => new Map(map).set(node, value)),
    [],
  );

  if (all.length === 0) return <>{children}</>;
  const showing = side.open;
  const working = all.filter((entry) => BUSY.has(statusOf(entry, workspace))).length;

  const drag = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = split.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (moved: PointerEvent) =>
      change({ ratio: clamp((box.right - moved.clientX) / box.width), wide: false });
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  return (
    <div
      ref={split}
      className="follow-split"
      data-open={showing}
      data-wide={side.wide}
      style={{ "--follow-ratio": String(side.ratio) } as React.CSSProperties}
    >
      <div className="follow-chat">
        {!showing && (
          <div className="draw-reopen-bar">
            <button
              type="button"
              className="button button-secondary draw-reopen"
              title={t("Show the agents this conversation works with")}
              onClick={() => change({ open: true })}
            >
              <AgentIcon />
              {plural(all.length, "{count} agent", "{count} agents")}
              {working > 0 && <span className="follow-working">{t("{n} working", { n: working })}</span>}
            </button>
          </div>
        )}
        {children}
      </div>
      {showing && (
        <>
          {/* biome-ignore lint/a11y/useSemanticElements: the ARIA splitter pattern; an <hr> cannot take focus or be dragged. */}
          <div
            className="draw-divider"
            role="separator"
            tabIndex={0}
            aria-label={t("Resize the agents panel")}
            aria-orientation="vertical"
            aria-valuemin={MIN_RATIO * 100}
            aria-valuemax={MAX_RATIO * 100}
            aria-valuenow={Math.round(side.ratio * 100)}
            onPointerDown={drag}
            onDoubleClick={() => change({ ratio: DEFAULT_SIDE.ratio, wide: false })}
            onKeyDown={(event) => {
              const step = event.key === "ArrowLeft" ? 0.05 : event.key === "ArrowRight" ? -0.05 : 0;
              if (step === 0) return;
              event.preventDefault();
              change({ ratio: clamp(side.ratio + step), wide: false });
            }}
          />
          <section className="follow-area" aria-label={t("Agents this conversation works with")}>
            <header className="follow-head">
              <AgentIcon />
              <div className="follow-heading">
                <strong>{t("Agents at work")}</strong>
                <span className="muted">
                  {plural(all.length, "{count} agent", "{count} agents")}
                  {working > 0 ? ` · ${t("{n} working", { n: working })}` : ""}
                </span>
              </div>
              <button
                type="button"
                className="link-button"
                title={t("Open the Agents page beside this conversation")}
                onClick={() => open({ page: "agents" }, "right")}
              >
                {t("All agents")}
              </button>
              <button
                type="button"
                className="button button-secondary"
                aria-pressed={side.wide}
                title={
                  side.wide
                    ? t("Give the conversation its width back")
                    : t("Make the agents panel as large as it gets")
                }
                onClick={() => change({ wide: !side.wide })}
              >
                {side.wide ? t("Shrink") : t("Enlarge")}
              </button>
              <button
                type="button"
                className="button button-secondary"
                title={t("Hide the panel; the agents button on the thread brings it back")}
                onClick={() => change({ open: false })}
              >
                {t("Hide")}
              </button>
            </header>
            <ol className="follow-list">
              {tree.map((entry) => (
                <FollowCard
                  key={entry.node}
                  entry={entry}
                  threads={threads}
                  expanded={expanded}
                  onToggle={onToggle}
                  now={now}
                  usItems={rootItems}
                  us={t("This conversation")}
                />
              ))}
            </ol>
          </section>
        </>
      )}
    </div>
  );
}
