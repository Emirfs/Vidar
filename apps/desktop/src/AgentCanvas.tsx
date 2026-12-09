/**
 * The Agents canvas (ADR 0021): every agent at work as a card, and what passes between them as arrows.
 * Conversations (chats, runs) on the left with their helpers under them, device agents on the right.
 * A message that just passed runs along its arrow; an agent that thinks pulses. Clicking a card opens the
 * inspector beside the canvas: live thinking, the decision log, the plan, and a device's notebook and
 * protocol cards. Drawn by hand in SVG under HTML cards: no graph library.
 */
import type { AgentEdge, AgentGraph, AgentNode } from "@vidar/protocol";
import { useEffect, useMemo, useState } from "react";
import {
  AgentTodo,
  type ConversationRef,
  DecisionLog,
  DeviceAgentPanel,
  LiveThinking,
  useTimeline,
} from "./DeviceAgentPanel.tsx";
import { msg, percent, t } from "./i18n.tsx";
import { AgentIcon, BotIcon, ChatIcon, ChipIcon, CloseIcon, RunsIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useNow } from "./ui.tsx";

const CARD_W = 240;
const CARD_H = 72;
const HELPER_H = 34;
const GAP = 18;
const COLUMN_GAP = 220;
const PAD = 32;
/** How long an arrow counts as just used: its message runs along it. */
const FRESH_MS = 8_000;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Narrowest a card gets in a narrow pane; below it the map scrolls sideways instead. */
const CARD_MIN_W = 150;

/**
 * Places the cards: conversations left (helpers under each), device agents right. `available` is the map's
 * own width: in a narrow pane (three or four side by side) a card shrinks to fit it, so its name shows whole
 * instead of running past the pane's edge; the other columns are then a sideways scroll away.
 */
export function layoutGraph(
  graph: AgentGraph,
  available?: number,
): { boxes: Map<string, Box>; width: number; height: number } {
  const pad = available !== undefined && available < 360 ? 12 : PAD;
  const cardW =
    available === undefined
      ? CARD_W
      : Math.max(CARD_MIN_W, Math.min(CARD_W, Math.floor(available - 2 * pad)));
  const boxes = new Map<string, Box>();
  const helpers = new Map<string, AgentNode[]>();
  for (const node of graph.nodes)
    if (node.kind === "helper" && node.parent)
      helpers.set(node.parent, [...(helpers.get(node.parent) ?? []), node]);
  // Chats and runs, then bots (each lead with its team under it, indented), then devices; empty columns
  // take no room.
  const bots = graph.nodes.filter((node) => node.kind === "bot");
  const ids = new Set(bots.map((bot) => bot.id));
  const team: AgentNode[] = [];
  const depth = new Map<string, number>();
  const addTeam = (bot: AgentNode, level: number) => {
    if (depth.has(bot.id)) return;
    depth.set(bot.id, level);
    team.push(bot);
    for (const member of bots.filter((b) => b.parent === bot.id)) addTeam(member, level + 1);
  };
  for (const bot of bots.filter((b) => !b.parent || !ids.has(b.parent))) addTeam(bot, 0);
  const columns = [
    graph.nodes.filter((node) => node.kind === "chat" || node.kind === "run"),
    team,
    graph.nodes.filter((node) => node.kind === "device"),
  ].filter((column) => column.length > 0);
  const place = (nodes: AgentNode[], x: number) => {
    let y = pad;
    for (const node of nodes) {
      const indent = Math.min(2, depth.get(node.id) ?? 0) * (cardW < CARD_W ? 16 : 28);
      boxes.set(node.id, { x: x + indent, y, w: cardW - indent, h: CARD_H });
      y += CARD_H + 6;
      for (const helper of helpers.get(node.id) ?? []) {
        boxes.set(helper.id, { x: x + 28, y, w: cardW - 28, h: HELPER_H });
        y += HELPER_H + 6;
      }
      y += GAP;
    }
    return y;
  };
  const height = Math.max(
    240,
    ...columns.map((column, index) => place(column, pad + index * (cardW + COLUMN_GAP))),
  );
  const width = pad + Math.max(1, columns.length) * (cardW + COLUMN_GAP) - COLUMN_GAP + pad;
  return { boxes, width, height };
}

/** The arrow between two cards: across columns a horizontal S-curve, within one an arc on the outside. */
function edgePath(from: Box, to: Box): string {
  const fromRight = from.x + from.w;
  if (Math.abs(from.x - to.x) < CARD_W / 2) {
    const side = from.x + from.w + 36;
    const y1 = from.y + from.h / 2;
    const y2 = to.y + to.h / 2;
    return `M${fromRight} ${y1} C${side} ${y1} ${side} ${y2} ${to.x + to.w} ${y2}`;
  }
  const leftToRight = from.x < to.x;
  const x1 = leftToRight ? fromRight : from.x;
  const x2 = leftToRight ? to.x : to.x + to.w;
  const y1 = from.y + from.h / 2;
  const y2 = to.y + to.h / 2;
  const bend = (x2 - x1) / 2;
  return `M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
}

const KIND_ICON = {
  chat: <ChatIcon />,
  run: <RunsIcon />,
  device: <ChipIcon />,
  bot: <BotIcon />,
  helper: <AgentIcon />,
} as const;

/** What a card's status says; a status the service adds later shows as it came. */
const STATE_LABEL: Record<string, string> = {
  listening: msg("listening"),
  thinking: msg("thinking"),
  acting: msg("acting"),
  working: msg("working"),
  waiting: msg("waiting"),
  starting: msg("starting"),
  idle: msg("idle"),
  done: msg("done"),
  failed: msg("failed"),
  paused: msg("paused"),
  slowed: msg("slowed"),
  off: msg("off"),
};

const EDGE_LABEL: Record<AgentEdge["kind"], string> = {
  message: msg("message"),
  device: msg("device"),
  helper: msg("helper"),
  team: msg("team"),
};

const BUSY = new Set(["thinking", "acting", "working", "starting", "waiting"]);

function Card({
  node,
  box,
  selected,
  onSelect,
}: {
  node: AgentNode;
  box: Box;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="agent-card"
      data-kind={node.kind}
      data-status={node.status}
      data-busy={BUSY.has(node.status) || undefined}
      aria-pressed={selected}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      onClick={onSelect}
      title={node.detail ?? node.title}
    >
      <span className="agent-card-icon">{KIND_ICON[node.kind]}</span>
      <span className="agent-card-text">
        <span className="agent-card-title">{node.title}</span>
        {node.kind !== "helper" && (
          <span className="agent-card-detail">
            <span className="agent-card-dot" aria-hidden="true" />
            {t(STATE_LABEL[node.status] ?? node.status)}
            {node.detail ? ` · ${node.detail}` : ""}
          </span>
        )}
      </span>
    </button>
  );
}

function Edges({
  graph,
  boxes,
  now,
  width,
  height,
}: {
  graph: AgentGraph;
  boxes: Map<string, Box>;
  now: number;
  width: number;
  height: number;
}) {
  return (
    <svg className="agent-edges" width={width} height={height} aria-hidden="true">
      <defs>
        <marker
          id="agent-arrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M0 0L10 5L0 10z" />
        </marker>
      </defs>
      {graph.edges.map((edge) => {
        const from = boxes.get(edge.from);
        const to = boxes.get(edge.to);
        if (!from || !to) return null;
        // A helper and its conversation, a bot and its lead: a quiet bracket on the left, never "news".
        if (edge.kind === "helper" || edge.kind === "team")
          return (
            <path
              key={edge.id}
              className="agent-edge"
              data-kind={edge.kind}
              d={`M${from.x + 14} ${from.y + from.h} V${to.y + to.h / 2} H${to.x}`}
            />
          );
        const d = edgePath(from, to);
        const fresh = now - Date.parse(edge.at) < FRESH_MS;
        return (
          <g key={edge.id}>
            <path
              className="agent-edge"
              data-kind={edge.kind}
              data-fresh={fresh || undefined}
              d={d}
              markerEnd="url(#agent-arrow)"
            >
              <title>{`${edge.text ?? t(EDGE_LABEL[edge.kind])} · ${timeAgo(edge.at, now)}`}</title>
            </path>
            {fresh && (
              <circle className="agent-pulse" r="4">
                <animateMotion dur="1.4s" repeatCount="indefinite" path={d} />
              </circle>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** What happened lately on the canvas, newest first: who wrote to whom, what was sent to a board. */
function Activity({ graph, now, names }: { graph: AgentGraph; now: number; names: Map<string, string> }) {
  const recent = graph.edges
    .filter((edge) => edge.kind !== "helper" && edge.kind !== "team")
    .slice(-12)
    .reverse();
  if (recent.length === 0) return null;
  const line = (edge: AgentEdge) =>
    `${names.get(edge.from) ?? edge.from} ${edge.kind === "device" ? t("→ board") : "→"} ${names.get(edge.to) ?? edge.to}`;
  return (
    <section className="agent-activity" aria-label={t("Recent activity")}>
      <span className="agent-section-label">{t("Recent activity")}</span>
      <ol>
        {recent.map((edge) => (
          <li key={edge.id} data-kind={edge.kind}>
            <span className="agent-activity-who">{line(edge)}</span>
            {edge.text && <span className="agent-activity-text">{edge.text}</span>}
            <span className="muted">{timeAgo(edge.at, now)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The inspector for a chat's or run's agent (a helper shows its conversation's). */
function ConversationInspector({ node, parent }: { node: AgentNode; parent?: AgentNode | undefined }) {
  const owner = node.kind === "helper" ? parent : node;
  const target = useMemo<ConversationRef | undefined>(() => owner?.open, [owner?.open]);
  const items = useTimeline(target);
  const { open } = useNav();
  const [tab, setTab] = useState<"live" | "log" | "plan">("live");
  return (
    <>
      {node.kind === "helper" && (
        <p className="muted">
          {t(
            "A helper of {title}: it works on one task and reports back. Its work shows in that conversation.",
            { title: parent?.title ?? t("its conversation") },
          )}
        </p>
      )}
      <div className="segmented agent-tabs" role="tablist">
        {(
          [
            ["live", msg("Live")],
            ["log", msg("Decision log")],
            ["plan", msg("Plan")],
          ] as const
        ).map(([id, label]) => (
          <label key={id} className="segment">
            <input
              type="radio"
              name={`inspect-${node.id}`}
              checked={tab === id}
              onChange={() => setTab(id)}
            />
            {t(label)}
          </label>
        ))}
      </div>
      {tab === "live" && <LiveThinking target={target} />}
      {tab === "log" && <DecisionLog items={items} />}
      {tab === "plan" && <AgentTodo items={items} />}
      {owner?.open && (
        <button
          type="button"
          className="link-button agent-open-chat"
          onClick={(event) =>
            owner.open &&
            open(
              owner.open.kind === "chat"
                ? { page: "chat", chatId: owner.open.id }
                : { page: "run", runId: owner.open.id },
              event,
            )
          }
        >
          {t("Open the conversation")}
        </button>
      )}
    </>
  );
}

export function AgentCanvas() {
  const { workspace } = useStore();
  const now = useNow(2_000);
  const graph = workspace?.agentGraph ?? { nodes: [], edges: [] };
  // The map's own width (its scrolling area, once there is one), so its cards fit a narrow pane.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [available, setAvailable] = useState<number>();
  useEffect(() => {
    if (!scroller) return;
    const measure = () => setAvailable(scroller.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scroller]);
  const { boxes, width, height } = useMemo(() => layoutGraph(graph, available), [graph, available]);
  const [selected, setSelected] = useState<string>();
  const [zoom, setZoom] = useState(1);
  const node = graph.nodes.find((n) => n.id === selected);
  const parent = node?.parent ? graph.nodes.find((n) => n.id === node.parent) : undefined;
  const device =
    node?.kind === "device" ? workspace?.devices.list.find((d) => `device:${d.id}` === node.id) : undefined;
  const names = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n.title])), [graph]);

  return (
    <div className="agent-canvas-page">
      <div className="agent-canvas-main">
        <header className="agent-canvas-head">
          <div>
            <h1>{t("Agents")}</h1>
            <p className="muted" data-about="">
              {t(
                "Every agent at work and what passes between them. Device agents work on their own; turn one on from its card.",
              )}
            </p>
          </div>
          <div className="agent-canvas-zoom">
            <IconButton label={t("Zoom out")} onClick={() => setZoom((z) => Math.max(0.5, z - 0.1))}>
              −
            </IconButton>
            <button type="button" className="link-button" onClick={() => setZoom(1)}>
              {percent(Math.round(zoom * 100))}
            </button>
            <IconButton label={t("Zoom in")} onClick={() => setZoom((z) => Math.min(1.6, z + 0.1))}>
              +
            </IconButton>
          </div>
        </header>
        {graph.nodes.length === 0 ? (
          <div className="agent-canvas-empty">
            <AgentIcon />
            <p>
              {t(
                "No agent is at work. Add an ESP device and turn its agent on, or ask a chat to work with another agent: they appear here as they work.",
              )}
            </p>
          </div>
        ) : (
          <div className="agent-canvas-scroll" ref={setScroller}>
            <div className="agent-canvas" style={{ width: width * zoom, height: height * zoom }}>
              <div
                className="agent-canvas-layer"
                style={{ width, height, transform: `scale(${zoom})`, transformOrigin: "0 0" }}
              >
                <Edges graph={graph} boxes={boxes} now={now} width={width} height={height} />
                {graph.nodes.map((n) => {
                  const box = boxes.get(n.id);
                  return box ? (
                    <Card
                      key={n.id}
                      node={n}
                      box={box}
                      selected={n.id === selected}
                      onSelect={() => setSelected(n.id === selected ? undefined : n.id)}
                    />
                  ) : null;
                })}
              </div>
            </div>
          </div>
        )}
        <Activity graph={graph} now={now} names={names} />
      </div>
      {node && (
        <aside className="agent-inspector" aria-label={t("{title} in detail", { title: node.title })}>
          <header className="agent-inspector-head">
            <span className="agent-card-icon">{KIND_ICON[node.kind]}</span>
            <strong>{node.title}</strong>
            <IconButton label={t("Close")} onClick={() => setSelected(undefined)}>
              <CloseIcon />
            </IconButton>
          </header>
          <div className="agent-inspector-body">
            {device ? (
              <DeviceAgentPanel device={device} compact />
            ) : (
              <ConversationInspector node={node} parent={parent} />
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
