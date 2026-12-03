/**
 * The Agents panel: the agents a conversation talks to, beside its thread (ADR 0021, 0022). When the agent
 * writes to another chat, run, device agent or bot (`agent_send`), it opens inside the conversation's own pane, like
 * the design does (`ChatDrawing` in CadPanel.tsx), so it is there again whenever the conversation is opened.
 * It lists each agent with its live status and the latest steps of its thread; related agents sit under one
 * heading (a bot under its lead, an agent under the one that wrote to it). Each card says how far the agent
 * is (ADR 0037): how long its turn has run, its plan step, about how long is left, or why it waits (a free
 * turn, a retry after an error). Each card folds open, opens its conversation in a pane beside, and the panel
 * resizes, enlarges, hides and comes back.
 */
import type { PaneView, RunEvent, WorkspaceState } from "@vidar/protocol";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BotProgressLines } from "./BotsAtWork.tsx";
import { botProgress, threadProgress } from "./botWork.ts";
import { type ConversationRef, type TimelineItem, timelineOf } from "./DeviceAgentPanel.tsx";
import {
  contactsOf,
  type FollowNode,
  type FollowStep,
  flattenFollow,
  followTree,
  latestSteps,
} from "./followTree.ts";
import { msg, plural, t } from "./i18n.tsx";
import { AgentIcon, BotIcon, ChatIcon, ChevronIcon, ChipIcon, RunsIcon, SplitRightIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useNow } from "./ui.tsx";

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

const STEP_LABEL: Record<Exclude<FollowStep["kind"], "tool" | "message">, string> = {
  answer: msg("Answered"),
  told: msg("Told"),
  error: msg("Error"),
  thinking: msg("Thought"),
  wake: msg("Woke"),
};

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

function StepLine({ step }: { step: FollowStep }) {
  const label =
    step.kind === "tool" || step.kind === "message" ? (step.label ?? "") : t(STEP_LABEL[step.kind]);
  return (
    <li
      className="follow-step"
      data-kind={step.kind}
      data-ok={step.ok === undefined ? undefined : String(step.ok)}
    >
      <span className="follow-step-label">
        {step.kind === "tool" ? <code>{label}</code> : label}
        {step.kind === "tool" && (step.ok === undefined ? " …" : step.ok ? " ✓" : " ✗")}
      </span>
      <span className="follow-step-text">{step.text}</span>
    </li>
  );
}

function FollowCard({
  entry,
  threads,
  expanded,
  onToggle,
  now,
}: {
  entry: FollowNode;
  threads: (ref: ConversationRef | undefined) => readonly TimelineItem[] | undefined;
  expanded: (entry: FollowNode, busy: boolean) => boolean;
  onToggle: (node: string, open: boolean) => void;
  now: number;
}): ReactNode {
  const { workspace, streams } = useStore();
  const { open } = useNav();
  const conversation = conversationOf(entry, workspace);
  const items = threads(conversation);
  const status = statusOf(entry, workspace);
  const busy = BUSY.has(status);
  const isOpen = expanded(entry, busy);
  const steps = useMemo(() => latestSteps(items ?? [], 8), [items]);
  const stream = conversation ? streams.get(`${conversation.kind}:${conversation.id}`) : undefined;
  const live = busy ? stream?.text || stream?.thinking : undefined;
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
  const summary = live
    ? live.slice(-160)
    : last
      ? `${last.kind === "tool" || last.kind === "message" ? last.label : t(STEP_LABEL[last.kind])}: ${last.text}`
      : `${entry.lastDirection === "out" ? "→" : "←"} ${entry.lastText}`;
  return (
    <li className="follow-card" data-kind={entry.kind} data-status={status} data-busy={busy || undefined}>
      <div className="follow-card-head">
        <button
          type="button"
          className="follow-toggle"
          aria-expanded={isOpen}
          onClick={() => onToggle(entry.node, !isOpen)}
          title={isOpen ? t("Fold its steps away") : t("Show its latest steps")}
        >
          <span className="follow-chevron" data-open={isOpen}>
            <ChevronIcon />
          </span>
          <span className="follow-icon">{KIND_ICON[entry.kind]}</span>
          <span className="follow-title">{entry.title}</span>
          <span className="follow-status">
            <span className="agent-card-dot" aria-hidden="true" />
            {t(STATUS_LABEL[status] ?? status)}
          </span>
          <span className="follow-when muted">{timeAgo(lastAt, now)}</span>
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
      {!isOpen && (
        <p className="follow-now" data-live={live ? true : undefined}>
          {summary}
        </p>
      )}
      {isOpen && (
        <div className="follow-body">
          {live && (
            <div className="follow-live" aria-live="polite">
              <span className="agent-section-label">{stream?.text ? t("Writing") : t("Thinking")}</span>
              <p>{live.slice(-600)}</p>
            </div>
          )}
          {items === undefined && conversation ? (
            <p className="muted follow-quiet">{t("Loading…")}</p>
          ) : steps.length === 0 ? (
            <p className="muted follow-quiet">
              {conversation ? t("No steps yet.") : t("This agent has no conversation yet.")}
            </p>
          ) : (
            <ol className="follow-steps">
              {steps.map((step) => (
                <StepLine key={step.key} step={step} />
              ))}
            </ol>
          )}
        </div>
      )}
      {entry.children.length > 0 && (
        <ol className="follow-group" aria-label={t("Working with {title}", { title: entry.title })}>
          {entry.children.map((child) => (
            <FollowCard
              key={child.node}
              entry={child}
              threads={threads}
              expanded={expanded}
              onToggle={onToggle}
              now={now}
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

  const expanded = useCallback(
    (entry: FollowNode, busy: boolean) => toggled.get(entry.node) ?? busy,
    [toggled],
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
                />
              ))}
            </ol>
          </section>
        </>
      )}
    </div>
  );
}
