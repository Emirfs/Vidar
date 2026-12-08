/**
 * The memory as a graph, as in Obsidian: every card is a dot, and the tags (and, when asked, the sessions)
 * it shares with other cards are dots too, so cards about one thing gather together. Drag a dot to move it,
 * drag the background to pan, scroll to zoom; hovering a dot lights up what it touches, clicking a card shows
 * it whole beside the graph. The layout is `memoryGraphLayout.ts`; this file only draws and handles the pointer.
 */
import type { MemoryView } from "@vidar/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { locale, msg, t } from "./i18n.tsx";
import {
  buildGraph,
  DEFAULT_OPTIONS,
  type MemoryGraph as Graph,
  type GraphNode,
  type GraphOptions,
  matches,
  nodeAt,
  radiusOf,
  step,
} from "./memoryGraphLayout.ts";
import { useStore } from "./store.tsx";
import { timeAgo, useAction } from "./ui.tsx";
import "./memory-graph.css";

/** The graph's colours and what each means, in the legend under it. */
const LEGEND = [
  ["fact", msg("Fact")],
  ["decision", msg("Decision")],
  ["preference", msg("Preference")],
  ["lesson", msg("Lesson")],
  ["project", msg("Project")],
  ["task", msg("Task")],
  ["log", msg("Log")],
  ["tag", msg("Tag")],
] as const;

/** The colours the canvas reads from the theme (CSS custom properties), once per draw. */
interface Palette {
  text: string;
  muted: string;
  edge: string;
  signal: string;
  tag: string;
  session: string;
  kinds: Record<string, string>;
}

function readPalette(element: HTMLElement): Palette {
  const style = getComputedStyle(element);
  const value = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    text: value("--text", "#18181b"),
    muted: value("--muted", "#5f5f68"),
    edge: value("--mg-edge", "rgba(127,127,127,0.35)"),
    signal: value("--signal", "#7c5cff"),
    tag: value("--mg-tag", "#8b8b96"),
    session: value("--mg-session", "#5b8def"),
    kinds: {
      fact: value("--mg-fact", "#7c5cff"),
      decision: value("--mg-decision", "#d8593e"),
      preference: value("--mg-preference", "#2f9e6e"),
      lesson: value("--mg-lesson", "#d6a644"),
      project: value("--mg-project", "#4a86d8"),
      task: value("--mg-task", "#c2507a"),
      log: value("--mg-log", "#8b8b96"),
    },
  };
}

const colourOf = (node: GraphNode, palette: Palette): string =>
  node.kind === "tag"
    ? palette.tag
    : node.kind === "session"
      ? palette.session
      : (palette.kinds[node.card?.kind ?? "fact"] ?? palette.signal);

interface View {
  /** Graph coordinates at the canvas centre, and the scale. */
  x: number;
  y: number;
  zoom: number;
}

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 4;
/** From this zoom on, every dot's label is drawn; below it only hovered and big ones. */
const LABELS_FROM = 1.2;

export function MemoryGraph({
  memories,
  canChange,
}: {
  memories: readonly MemoryView[];
  canChange: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [options, setOptions] = useState<GraphOptions>(DEFAULT_OPTIONS);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string>();
  const graphRef = useRef<Graph | undefined>(undefined);
  const graph = useMemo(() => {
    graphRef.current = buildGraph(memories, options, graphRef.current);
    return graphRef.current;
  }, [memories, options]);
  // What the draw loop reads without restarting: the view, the hover, the search and the selection.
  const live = useRef({
    view: { x: 0, y: 0, zoom: 1 } as View,
    hover: undefined as string | undefined,
    query: "",
    selected: undefined as string | undefined,
    heat: 1,
  });
  live.current.query = query;
  live.current.selected = selected;

  // Every change of the cards or the options warms the layout up again.
  useEffect(() => {
    live.current.heat = 1;
    if (selected !== undefined && !graph.byId.has(selected)) setSelected(undefined);
  }, [graph, selected]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    let frame = 0;
    let palette = readPalette(canvas);
    let paletteAt = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const state = live.current;
      if (state.heat > 0.02) {
        step(graph, state.heat);
        state.heat *= 0.985;
      }
      // The theme can change while the page is open: read it again every second.
      if (now - paletteAt > 1000) {
        palette = readPalette(canvas);
        paletteAt = now;
      }
      const ratio = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      const { view } = state;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      context.translate(width / 2, height / 2);
      context.scale(view.zoom, view.zoom);
      context.translate(-view.x, -view.y);

      const focus = state.hover ?? state.selected;
      const near = focus === undefined ? undefined : graph.neighbours.get(focus);
      const lit = (id: string) => focus === undefined || id === focus || (near?.has(id) ?? false);
      const found = (node: GraphNode) => state.query.trim() === "" || matches(node, state.query);

      context.lineWidth = 1 / view.zoom;
      for (const edge of graph.edges) {
        const a = graph.byId.get(edge.from);
        const b = graph.byId.get(edge.to);
        if (!a || !b) continue;
        const on = focus !== undefined && (edge.from === focus || edge.to === focus);
        context.globalAlpha = focus === undefined ? 0.55 : on ? 0.95 : 0.12;
        context.strokeStyle = on ? palette.signal : palette.edge;
        context.setLineDash(edge.replaced ? [4 / view.zoom, 3 / view.zoom] : []);
        context.beginPath();
        context.moveTo(a.x, a.y);
        context.lineTo(b.x, b.y);
        context.stroke();
      }
      context.setLineDash([]);
      for (const node of graph.nodes) {
        const radius = radiusOf(node);
        const visible = lit(node.id) && found(node);
        context.globalAlpha = visible ? (node.card?.supersededBy ? 0.45 : 1) : 0.15;
        context.fillStyle = colourOf(node, palette);
        context.beginPath();
        context.arc(node.x, node.y, radius, 0, Math.PI * 2);
        context.fill();
        if (node.card?.pinned || node.id === state.selected) {
          context.strokeStyle = node.id === state.selected ? palette.text : palette.signal;
          context.lineWidth = 2 / view.zoom;
          context.stroke();
          context.lineWidth = 1 / view.zoom;
        }
      }
      // Labels last, over the dots: all of them when zoomed in, else the focused ones and the big hubs.
      context.textAlign = "center";
      context.textBaseline = "top";
      context.font = `${12 / view.zoom}px ${getComputedStyle(canvas).fontFamily}`;
      for (const node of graph.nodes) {
        const show =
          view.zoom >= LABELS_FROM ||
          node.id === focus ||
          (near?.has(node.id) ?? false) ||
          (state.query.trim() !== "" && found(node)) ||
          (node.kind !== "card" && node.degree >= 4);
        if (!show) continue;
        context.globalAlpha = lit(node.id) && found(node) ? 0.9 : 0.15;
        context.fillStyle = node.kind === "card" ? palette.text : palette.muted;
        context.fillText(node.label, node.x, node.y + radiusOf(node) + 3 / view.zoom);
      }
      context.globalAlpha = 1;
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [graph]);

  // Pointer: drag a dot, pan the background, zoom with the wheel, hover and click.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const state = live.current;
    const toGraph = (event: { clientX: number; clientY: number }) => {
      const box = canvas.getBoundingClientRect();
      return {
        x: state.view.x + (event.clientX - box.left - box.width / 2) / state.view.zoom,
        y: state.view.y + (event.clientY - box.top - box.height / 2) / state.view.zoom,
      };
    };
    let drag: { node?: GraphNode; startX: number; startY: number; moved: boolean } | undefined;
    const down = (event: PointerEvent) => {
      const point = toGraph(event);
      const node = nodeAt(graph, point.x, point.y, state.view.zoom);
      if (node) node.fixed = true;
      drag = { ...(node ? { node } : {}), startX: event.clientX, startY: event.clientY, moved: false };
      canvas.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!drag) {
        const point = toGraph(event);
        state.hover = nodeAt(graph, point.x, point.y, state.view.zoom)?.id;
        canvas.style.cursor = state.hover ? "pointer" : "grab";
        return;
      }
      if (Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) > 3)
        drag.moved = true;
      if (drag.node) {
        const point = toGraph(event);
        drag.node.x = point.x;
        drag.node.y = point.y;
        state.heat = Math.max(state.heat, 0.3);
      } else {
        state.view.x -= event.movementX / state.view.zoom;
        state.view.y -= event.movementY / state.view.zoom;
        canvas.style.cursor = "grabbing";
      }
    };
    const up = (event: PointerEvent) => {
      if (!drag) return;
      if (drag.node) drag.node.fixed = false;
      if (!drag.moved) setSelected(drag.node?.kind === "card" ? drag.node.id : undefined);
      drag = undefined;
      canvas.releasePointerCapture(event.pointerId);
      canvas.style.cursor = "grab";
    };
    const leave = () => {
      if (!drag) state.hover = undefined;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const before = toGraph(event);
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, state.view.zoom * Math.exp(-event.deltaY * 0.0015)));
      state.view.zoom = zoom;
      // Zoom around the pointer, not the centre.
      const after = toGraph(event);
      state.view.x += before.x - after.x;
      state.view.y += before.y - after.y;
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointerleave", leave);
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointerleave", leave);
      canvas.removeEventListener("wheel", wheel);
    };
  }, [graph]);

  const toggle = (key: keyof GraphOptions) => setOptions((current) => ({ ...current, [key]: !current[key] }));
  const cards = graph.nodes.filter((node) => node.kind === "card").length;
  const chosen = selected === undefined ? undefined : graph.byId.get(selected);

  return (
    <div className="memory-graph">
      <div className="memory-graph-bar">
        <input
          type="search"
          value={query}
          placeholder={t("Find in the graph…")}
          aria-label={t("Find in the graph")}
          onChange={(event) => setQuery(event.target.value)}
        />
        <label>
          <input type="checkbox" checked={options.tags} onChange={() => toggle("tags")} /> {t("Tags")}
        </label>
        <label>
          <input type="checkbox" checked={options.sessions} onChange={() => toggle("sessions")} />{" "}
          {t("Conversations")}
        </label>
        <label>
          <input type="checkbox" checked={options.replaced} onChange={() => toggle("replaced")} />{" "}
          {t("Replaced cards")}
        </label>
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => {
            live.current.view = { x: 0, y: 0, zoom: 1 };
            live.current.heat = 1;
          }}
        >
          {t("Re-centre")}
        </button>
        <span className="muted">{t("{count} cards", { count: cards })}</span>
      </div>
      <div className="memory-graph-body">
        <canvas
          ref={canvasRef}
          className="memory-graph-canvas"
          role="img"
          aria-label={t(
            "Graph of {count} memory cards linked by the tags they share. Drag to move, scroll to zoom, click a card to read it.",
            { count: cards },
          )}
        />
        {chosen?.card && (
          <CardDetail
            card={chosen.card}
            neighbours={[...(graph.neighbours.get(chosen.id) ?? [])].flatMap(
              (id) => graph.byId.get(id) ?? [],
            )}
            canChange={canChange}
            onPick={(id) => setSelected(graph.byId.get(id)?.kind === "card" ? id : selected)}
            onClose={() => setSelected(undefined)}
          />
        )}
      </div>
      <ul className="memory-graph-legend muted" aria-label={t("Colours")}>
        {LEGEND.map(([kind, label]) => (
          <li key={kind}>
            <span className={`memory-graph-swatch memory-graph-swatch-${kind}`} aria-hidden="true" />
            {t(label)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CardDetail({
  card,
  neighbours,
  canChange,
  onPick,
  onClose,
}: {
  card: MemoryView;
  neighbours: GraphNode[];
  canChange: boolean;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const { request } = useStore();
  const remove = useAction(() => request({ type: "memory_delete", memoryId: card.id }), onClose);
  return (
    <aside className="memory-graph-detail" aria-label={t("Memory card")}>
      <div className="memory-graph-detail-head">
        <span className="pill memory-tag">{t(card.kind ?? "fact")}</span>
        {card.pinned && <span className="pill memory-tag">{t("pinned")}</span>}
        {card.distilled && <span className="pill memory-tag">{t("distilled")}</span>}
        {card.supersededBy && <span className="pill memory-tag">{t("replaced")}</span>}
        <button type="button" className="link-button" onClick={onClose}>
          {t("Close")}
        </button>
      </div>
      <p className="memory-graph-detail-text">{card.text}</p>
      <p className="muted">
        {card.source ? `${t("from {source}", { source: card.source })} · ` : ""}
        <span title={new Date(card.updatedAt).toLocaleString(locale())}>
          {t("updated {time}", { time: timeAgo(card.updatedAt) })}
        </span>
        {card.uses ? ` · ${t("read {count} times", { count: card.uses })}` : ""}
      </p>
      {neighbours.length > 0 && (
        <ul className="memory-graph-links">
          {neighbours.map((node) => (
            <li key={node.id}>
              <button type="button" className="link-button" onClick={() => onPick(node.id)}>
                {node.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      {canChange && (
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={remove.busy}
          onClick={() => void remove.trigger()}
        >
          {t("Delete")}
        </button>
      )}
      {remove.error && (
        <span className="inline-error" role="alert">
          {remove.error}
        </span>
      )}
    </aside>
  );
}
