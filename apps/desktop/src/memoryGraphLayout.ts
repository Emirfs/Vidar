/**
 * The memory graph's model and layout, without any drawing: cards are nodes, and so are the tags and the
 * sessions they share, so cards about the same thing gather around the same tag, as notes gather around
 * their links in Obsidian's graph. A small force simulation lays them out: every node pushes the others
 * away, every edge pulls its two ends together, and a weak pull keeps everything near the middle.
 */
import type { MemoryView } from "@vidar/protocol";

export type NodeKind = "card" | "tag" | "session";

export interface GraphNode {
  id: string;
  kind: NodeKind;
  /** What the node is called on screen: a card's first words, a tag, a session's name. */
  label: string;
  /** The card behind a card node. */
  card?: MemoryView;
  /** Edges that touch it: bigger nodes are the ones many cards share. */
  degree: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Held by the pointer: the simulation leaves it where it is. */
  fixed?: boolean;
}

export interface GraphEdge {
  from: string;
  to: string;
  /** A card linked to the newer card that replaced it. */
  replaced?: boolean;
}

export interface MemoryGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  byId: Map<string, GraphNode>;
  /** Each node's neighbours, for highlighting what a hovered node touches. */
  neighbours: Map<string, Set<string>>;
}

export interface GraphOptions {
  /** Tags as nodes that link the cards carrying them. */
  tags: boolean;
  /** The chat or run a card came from, as a node. */
  sessions: boolean;
  /** Cards a newer one replaced, linked to it. */
  replaced: boolean;
}

export const DEFAULT_OPTIONS: GraphOptions = { tags: true, sessions: false, replaced: false };

const LABEL_CHARS = 48;

/** A card's first words, as the graph shows it. */
export function cardLabel(text: string): string {
  const first = text.split(/(?<=[.!?])\s|\n/, 1)[0] ?? text;
  return first.length > LABEL_CHARS ? `${first.slice(0, LABEL_CHARS - 1)}…` : first;
}

/** A session source (`chat:<id>`, `run:<id>`) as a node label; other sources are not sessions. */
function sessionOf(source: string | undefined): string | undefined {
  return source !== undefined && /^(chat|run):/.test(source) ? source : undefined;
}

/**
 * The graph of `cards` with `options`. Positions start on a spiral so the layout is the same each time for
 * the same cards, and `previous` keeps the nodes that were already placed where they were.
 */
export function buildGraph(
  cards: readonly MemoryView[],
  options: GraphOptions = DEFAULT_OPTIONS,
  previous?: MemoryGraph,
): MemoryGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const byId = new Map<string, GraphNode>();
  const add = (id: string, kind: NodeKind, label: string, card?: MemoryView): GraphNode => {
    const known = byId.get(id);
    if (known) return known;
    const at = previous?.byId.get(id);
    // A golden-angle spiral: evenly spread, the same for the same order of cards.
    const index = nodes.length;
    const radius = 18 * Math.sqrt(index + 1);
    const angle = index * 2.399963;
    const node: GraphNode = {
      id,
      kind,
      label,
      ...(card ? { card } : {}),
      degree: 0,
      x: at?.x ?? radius * Math.cos(angle),
      y: at?.y ?? radius * Math.sin(angle),
      vx: 0,
      vy: 0,
    };
    nodes.push(node);
    byId.set(id, node);
    return node;
  };
  const shown = cards.filter((card) => options.replaced || card.supersededBy === undefined);
  const shownIds = new Set(shown.map((card) => card.id));
  for (const card of shown) add(card.id, "card", cardLabel(card.text), card);
  const link = (from: string, to: string, replaced = false) => {
    edges.push(replaced ? { from, to, replaced } : { from, to });
    const a = byId.get(from);
    const b = byId.get(to);
    if (a) a.degree++;
    if (b) b.degree++;
  };
  for (const card of shown) {
    if (options.tags)
      for (const tag of card.tags) {
        add(`tag:${tag}`, "tag", `#${tag}`);
        link(card.id, `tag:${tag}`);
      }
    const session = options.sessions ? sessionOf(card.source) : undefined;
    if (session !== undefined) {
      add(`session:${session}`, "session", session);
      link(card.id, `session:${session}`);
    }
    if (card.supersededBy !== undefined && shownIds.has(card.supersededBy))
      link(card.id, card.supersededBy, true);
  }
  const neighbours = new Map<string, Set<string>>(nodes.map((node) => [node.id, new Set<string>()]));
  for (const edge of edges) {
    neighbours.get(edge.from)?.add(edge.to);
    neighbours.get(edge.to)?.add(edge.from);
  }
  return { nodes, edges, byId, neighbours };
}

/** A node's radius on screen at zoom 1: cards by how often they were read, shared tags by how many cards. */
export function radiusOf(node: GraphNode): number {
  if (node.kind === "card") return 5 + Math.min(6, Math.sqrt(node.card?.uses ?? 0) * 1.5);
  return 3 + Math.min(9, Math.sqrt(node.degree) * 1.6);
}

const REPULSION = 1_400;
const SPRING = 0.07;
const SPRING_LENGTH = 28;
const CENTERING = 0.004;
const DAMPING = 0.82;

/**
 * One step of the layout; `heat` (1 to 0) scales how far nodes move, so the graph settles. Returns how much
 * the nodes moved, which tells when it is still.
 */
export function step(graph: MemoryGraph, heat: number): number {
  const { nodes, edges, byId } = graph;
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i] as GraphNode;
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j] as GraphNode;
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let distance2 = dx * dx + dy * dy;
      if (distance2 < 0.01) {
        // Two nodes on the same spot: nudge them apart the same way each time.
        dx = (i - j) * 0.1;
        dy = 0.1;
        distance2 = dx * dx + dy * dy;
      }
      // Far nodes barely push: this keeps clusters together without O(n²) costing much at this size.
      if (distance2 > 250_000) continue;
      const force = REPULSION / distance2;
      const distance = Math.sqrt(distance2);
      const fx = (dx / distance) * force;
      const fy = (dy / distance) * force;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }
  }
  for (const edge of edges) {
    const a = byId.get(edge.from);
    const b = byId.get(edge.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const distance = Math.sqrt(dx * dx + dy * dy) || 0.01;
    const force = SPRING * (distance - SPRING_LENGTH);
    const fx = (dx / distance) * force;
    const fy = (dy / distance) * force;
    a.vx += fx;
    a.vy += fy;
    b.vx -= fx;
    b.vy -= fy;
  }
  let moved = 0;
  for (const node of nodes) {
    node.vx = (node.vx - node.x * CENTERING) * DAMPING;
    node.vy = (node.vy - node.y * CENTERING) * DAMPING;
    if (node.fixed) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    const dx = node.vx * heat;
    const dy = node.vy * heat;
    node.x += dx;
    node.y += dy;
    moved += Math.abs(dx) + Math.abs(dy);
  }
  return nodes.length === 0 ? 0 : moved / nodes.length;
}

/** The node under a point (graph coordinates), the smallest one when several overlap. */
export function nodeAt(graph: MemoryGraph, x: number, y: number, zoom: number): GraphNode | undefined {
  let found: GraphNode | undefined;
  for (const node of graph.nodes) {
    // Small nodes stay easy to hit when zoomed out.
    const reach = radiusOf(node) + 4 / zoom;
    const dx = node.x - x;
    const dy = node.y - y;
    if (dx * dx + dy * dy <= reach * reach && (!found || radiusOf(node) < radiusOf(found))) found = node;
  }
  return found;
}

/** Folded text for search: lowercase, accents dropped, Turkish ı and İ like i (as the service matches). */
export function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/ı/g, "i");
}

/** Whether a node matches a search: a card by its text or tags, a tag or session by its name. */
export function matches(node: GraphNode, query: string): boolean {
  const wanted = fold(query.trim());
  if (wanted === "") return true;
  const haystack = node.card
    ? `${node.card.text} ${node.card.tags.join(" ")} ${node.card.kind ?? ""}`
    : node.label;
  return fold(haystack).includes(wanted);
}
