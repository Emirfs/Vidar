/**
 * Crew (Ekip): the owner's bots in one place. A map of faces (you and the leads on top, the bots under them,
 * the box bots last with their boxes as dashed chips) where a line is who wrote to whom today: its count and
 * arrow, a pulse while they talk now, amber and dashed with "OK?" while Vidar holds a message for the owner,
 * "question" while a bot asks them. A click on a line filters the conversation to that pair, a message under the
 * pointer lights its line, and a chosen bot quiets the rest. Under the map, the goals board: the bots' goals to
 * do, in progress and done, dragged between columns where the goal's state allows it (`goalMoves`).
 *
 * The conversation and the chosen bot are views of the right panel (`CrewPanel.tsx`); on a phone the page
 * switches between Map, Conversation and Goals. Old links to the bots, the agent map and the agents'
 * conversations open here (`PaneView`).
 */
import type { BotView, WorkspaceState } from "@vidar/protocol";
import { type DragEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AddBots } from "./BotSetup.tsx";
import { formatSpan } from "./botWork.ts";
import {
  botStatus,
  CREW_BOT,
  CREW_TALK,
  CrewBot,
  CrewBotTabFace,
  CrewTalk,
  cardOf,
  NodeFace,
  openCard,
  useCrewModel,
} from "./CrewPanel.tsx";
import { type CrewEdge, type CrewModel, type CrewNode, type GoalColumn, goalMoves, ME } from "./crewMap.ts";
import { type CrewState, filterPair, hoverPair, selectBot, useCrew } from "./crewState.ts";
import { botHue, Face } from "./Face.tsx";
import { msg, plural, t } from "./i18n.tsx";
import { ChatIcon, ChipIcon, PauseIcon, PlusIcon } from "./icons.tsx";
import { PageBack } from "./PageBack.tsx";
import { publishPanelViews, showPanelView } from "./panelViews.ts";
import { type Request, useStore } from "./store.tsx";
import { useAction, useNarrow, useNow } from "./ui.tsx";

type Segment = "map" | "talk" | "goals";

export function CrewPage({ botId, thread }: { botId?: string | undefined; thread?: string | undefined }) {
  const { workspace, connection } = useStore();
  const model = useCrewModel();
  const crew = useCrew();
  const narrow = useNarrow();
  const now = useNow(5_000);
  const [segment, setSegment] = useState<Segment>("map");
  const [adding, setAdding] = useState(false);

  // A link that names a bot or a thread opens on it.
  useEffect(() => {
    if (botId) selectBot(botId);
  }, [botId]);
  const opened = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!thread || !model || opened.current === thread) return;
    const edge = model.edges.find((e) => e.threads.includes(thread));
    if (!edge) return;
    opened.current = thread;
    filterPair(edge.key);
  }, [thread, model]);

  const selected = workspace?.bots.find((bot) => bot.id === crew.selected);
  // The conversation and the chosen bot are the right panel's views while the page is on screen.
  useEffect(() => {
    if (narrow) return;
    return publishPanelViews("crew", [
      { id: CREW_TALK, label: t("Talk"), icon: <ChatIcon />, body: <CrewTalk /> },
      ...(selected
        ? [
            {
              id: CREW_BOT,
              label: selected.name,
              icon: <CrewBotTabFace botId={selected.id} />,
              body: <CrewBot key={selected.id} botId={selected.id} />,
              onClose: () => {
                selectBot(undefined);
                showPanelView(CREW_TALK);
              },
            },
          ]
        : []),
    ]);
  }, [narrow, selected?.id, selected?.name, selected]);
  useEffect(() => {
    if (!narrow) showPanelView(CREW_TALK);
  }, [narrow]);

  const choose = (id: string | undefined) => {
    const next = id === ME || id === crew.selected ? undefined : id;
    selectBot(next);
    if (narrow) {
      if (next) setSegment("talk");
    } else showPanelView(next ? CREW_BOT : CREW_TALK);
  };
  const filter = (pair: string) => {
    filterPair(pair);
    if (narrow) setSegment("talk");
    else showPanelView(CREW_TALK);
  };
  const open = (key: string) => {
    openCard(key);
    if (narrow) setSegment("talk");
  };

  if (!workspace || !model)
    return (
      <div className="crew crew-empty-page">
        <p className="muted">
          {connection.state === "connected"
            ? t("Loading the crew…")
            : t("Connect to the Vidar service to see your crew.")}
        </p>
      </div>
    );
  const waiting = model.asks.length + model.held.length;
  return (
    <div className="crew" data-segment={narrow ? segment : undefined}>
      {narrow && (
        <div className="crew-segments" role="tablist">
          <PageBack />
          {(
            [
              ["map", t("Map")],
              ["talk", t("Talk")],
              ["goals", t("Goals")],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={segment === id}
              onClick={() => setSegment(id)}
            >
              {label}
              {id === "talk" && waiting > 0 && <b className="crew-count num">{waiting}</b>}
            </button>
          ))}
        </div>
      )}
      {(!narrow || segment === "map") && (
        <section className="crew-pane crew-map-pane" aria-label={t("Crew")}>
          <header className="crew-head">
            {!narrow && <PageBack />}
            <h1>{t("Crew")}</h1>
            <Stats model={model} now={now} />
            <button
              type="button"
              className="crew-icon-button"
              aria-label={t("Add a bot")}
              title={t("Add a bot")}
              aria-expanded={adding}
              onClick={() => setAdding((on) => !on)}
            >
              <PlusIcon />
            </button>
          </header>
          {adding || workspace.bots.length === 0 ? (
            <div className="crew-add">
              <AddBots
                onCreated={(id) => {
                  setAdding(false);
                  choose(id);
                }}
                {...(workspace.bots.length > 0 ? { onClose: () => setAdding(false) } : {})}
              />
            </div>
          ) : (
            <CrewMap model={model} crew={crew} now={now} onNode={choose} onLine={filter} onBadge={open} />
          )}
        </section>
      )}
      {(!narrow || segment === "goals") && workspace.bots.length > 0 && (
        <Goals model={model} crew={crew} workspace={workspace} onGoal={choose} />
      )}
      {narrow && segment === "talk" && (
        <section className="crew-pane crew-talk-pane">
          {selected && (
            <div className="crew-talk-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={false} onClick={() => selectBot(undefined)}>
                <ChatIcon />
                {t("Talk")}
              </button>
              <button type="button" role="tab" aria-selected>
                <CrewBotTabFace botId={selected.id} />
                {selected.name}
              </button>
            </div>
          )}
          {selected ? <CrewBot key={selected.id} botId={selected.id} /> : <CrewTalk />}
        </section>
      )}
    </div>
  );
}

const STATS: readonly { key: "work" | "asks" | "held" | "sleep" | "offline"; label: string; tone: string }[] =
  [
    { key: "work", label: msg("working"), tone: "work" },
    { key: "asks", label: msg("question"), tone: "wait" },
    { key: "held", label: msg("held"), tone: "wait" },
    { key: "sleep", label: msg("asleep"), tone: "idle" },
    { key: "offline", label: msg("box offline"), tone: "err" },
  ];

/** The crew in one line: how many work, ask, wait for your OK, sleep, and whose box is offline. */
function Stats({ model, now }: { model: CrewModel; now: number }) {
  const bots = model.nodes.flatMap((node) => (node.bot ? [node.bot] : []));
  const tones = bots.map((bot) => botStatus(bot, model, now).tone);
  const counts = {
    work: tones.filter((tone) => tone === "work").length,
    asks: model.asks.length,
    held: model.held.length,
    sleep: tones.filter((tone) => tone === "sleep").length,
    offline: bots.filter((bot) => bot.state === "offline").length,
  };
  return (
    <span className="crew-stats">
      {STATS.filter((stat) => counts[stat.key] > 0).map((stat) => (
        <span key={stat.key}>
          <b className="num" data-tone={stat.tone}>
            {counts[stat.key]}
          </b>
          {t(stat.label)}
        </span>
      ))}
    </span>
  );
}

/** A node on the map, placed: its face's centre across and its top. */
interface Placed {
  node: CrewNode;
  x: number;
  y: number;
}

/** A node's face, and its whole height with its name and state under it. */
const FACE = 40;
const NODE_H = 76;
/** The box chips' height, and the room the legend keeps at the foot. */
const CHIP_H = 24;
const LEGEND_H = 34;

/** Where every node stands for a map this big: rows of you and the leads, the bots, then the box bots. */
function placeNodes(nodes: readonly CrewNode[], width: number, height: number) {
  const perRow = Math.max(3, Math.floor((width - 24) / 84));
  const rows: CrewNode[][] = [nodes.filter((node) => node.tier === 0)];
  for (const tier of [1, 2] as const) {
    const all = nodes.filter((node) => node.tier === tier);
    for (let at = 0; at < all.length; at += perRow) rows.push(all.slice(at, at + perRow));
  }
  const filled = rows.filter((row) => row.length > 0);
  const chips = nodes.some((node) => node.device);
  const top = 16;
  const bottom = height - LEGEND_H - (chips ? CHIP_H + 30 : 0) - NODE_H;
  const gap = filled.length > 1 ? Math.max(NODE_H + 24, (bottom - top) / (filled.length - 1)) : 0;
  const placed: Placed[] = [];
  filled.forEach((row, index) => {
    const y = top + index * gap;
    // You and the leads sit together in the middle; the other rows spread over the width.
    const spread = row[0]?.tier === 0 ? Math.min(width * 0.2, 150) : (width - 24) / row.length;
    const start = row[0]?.tier === 0 ? width / 2 - ((row.length - 1) * spread) / 2 : 12 + spread / 2;
    row.forEach((node, i) => {
      placed.push({ node, x: start + i * spread, y });
    });
  });
  const last = placed.reduce((max, p) => Math.max(max, p.y), 0);
  return {
    placed,
    chipY: last + NODE_H + 26,
    height: Math.max(height, last + NODE_H + (chips ? CHIP_H + 30 : 0) + LEGEND_H),
  };
}

/** A line's path between two placed nodes, with its middle (where its badge sits). */
function linePath(from: Placed, to: Placed): { d: string; mid: [number, number] } {
  if (Math.abs(from.y - to.y) < 1) {
    const ltr = from.x < to.x;
    const x1 = from.x + (ltr ? FACE / 2 + 4 : -FACE / 2 - 4);
    const x2 = to.x + (ltr ? -FACE / 2 - 6 : FACE / 2 + 6);
    const y = from.y + FACE / 2;
    return { d: `M${x1},${y} Q${(x1 + x2) / 2},${y - 26} ${x2},${y}`, mid: [(x1 + x2) / 2, y - 13] };
  }
  const down = to.y > from.y;
  const y1 = down ? from.y + NODE_H : from.y - 4;
  const y2 = down ? to.y - 6 : to.y + NODE_H + 2;
  const bend = (y2 - y1) * 0.55;
  // The badge sits past the middle, towards the receiver, clear of the sender's name.
  const s = 0.6;
  const u = 1 - s;
  const along = (a: number, b: number, c: number, d: number) =>
    u * u * u * a + 3 * u * u * s * b + 3 * u * s * s * c + s * s * s * d;
  return {
    d: `M${from.x},${y1} C${from.x},${y1 + bend} ${to.x},${y2 - bend} ${to.x},${y2}`,
    mid: [along(from.x, from.x, to.x, to.x), along(y1, y1 + bend, y2 - bend, y2)],
  };
}

function CrewMap({
  model,
  crew,
  now,
  onNode,
  onLine,
  onBadge,
}: {
  model: CrewModel;
  crew: CrewState;
  now: number;
  onNode: (id: string) => void;
  onLine: (pair: string) => void;
  onBadge: (card: string) => void;
}) {
  const { workspace } = useStore();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Leaving the page with a message under the pointer must not keep its line lit.
  useEffect(() => () => hoverPair(undefined), []);
  const { placed, chipY, height } = useMemo(
    () => placeNodes(model.nodes, size.width, size.height),
    [model.nodes, size.width, size.height],
  );
  const at = new Map(placed.map((p) => [p.node.id, p]));
  const devices = workspace?.devices.list ?? [];
  const filtered = model.edges.find((edge) => edge.key === crew.filter);
  // What stays loud: the chosen bot and whoever it wrote to, or the filtered pair.
  const keep = crew.selected
    ? new Set([
        crew.selected,
        ...model.edges
          .filter((e) => e.from === crew.selected || e.to === crew.selected)
          .flatMap((e) => [e.from, e.to]),
      ])
    : filtered
      ? new Set([filtered.from, filtered.to])
      : undefined;
  const lineOn = (edge: CrewEdge) =>
    crew.selected
      ? edge.from === crew.selected || edge.to === crew.selected
      : filtered
        ? edge === filtered
        : true;
  const colour = (id: string) => {
    const bot = at.get(id)?.node.bot;
    return bot ? `oklch(0.8 0.09 ${botHue(bot, devices)})` : "var(--primary)";
  };
  const lines = model.edges.flatMap((edge) => {
    const from = at.get(edge.from);
    const to = at.get(edge.to);
    return from && to ? [{ edge, ...linePath(from, to) }] : [];
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a click on the empty map clears the choice; keys use Escape.
    <div
      className="crew-map"
      ref={box}
      data-focus={keep ? "" : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget || (event.target as Element).tagName === "svg") {
          selectBot(undefined);
          filterPair(undefined);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          selectBot(undefined);
          filterPair(undefined);
        }
      }}
    >
      <svg className="crew-wires" width={size.width} height={height} aria-hidden="true">
        <defs>
          <marker
            id="crew-arrow"
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M1 1 7 4 1 7" className="crew-arrow-past" />
          </marker>
          <marker
            id="crew-arrow-wait"
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M1 1 7 4 1 7" className="crew-arrow-wait" />
          </marker>
        </defs>
        {placed
          .filter((p) => p.node.device)
          .map((p) => (
            <path
              key={`chip:${p.node.id}`}
              className="crew-wire"
              data-kind="box"
              data-offline={!p.node.device?.online || undefined}
              data-quiet={(keep && !keep.has(p.node.id)) || undefined}
              d={`M${p.x},${p.y + NODE_H} L${p.x},${chipY - 3}`}
            />
          ))}
        {lines.map(({ edge, d }) => {
          const quiet = !lineOn(edge) || undefined;
          const lit = crew.hover === edge.key || undefined;
          const id = `crew-line-${edge.key.replace(/[^a-z0-9]/gi, "")}`;
          return (
            <g key={edge.key} data-quiet={quiet} data-lit={lit}>
              {edge.kind === "live" && (
                <path className="crew-glow" d={d} style={{ stroke: colour(edge.from) }} />
              )}
              <path
                id={id}
                className="crew-wire"
                data-kind={edge.kind}
                d={d}
                style={
                  edge.kind === "live"
                    ? { stroke: colour(edge.from) }
                    : edge.kind === "past"
                      ? { strokeWidth: Math.min(1 + edge.count * 0.3, 2.4) }
                      : undefined
                }
                markerEnd={
                  edge.kind === "live"
                    ? undefined
                    : edge.kind === "past"
                      ? "url(#crew-arrow)"
                      : "url(#crew-arrow-wait)"
                }
              />
              {edge.kind === "live" && (
                <>
                  <circle className="crew-packet" r="3" style={{ fill: colour(edge.from) }}>
                    <animateMotion dur="2.4s" repeatCount="indefinite">
                      <mpath href={`#${id}`} />
                    </animateMotion>
                  </circle>
                  <circle className="crew-packet" r="2.4" style={{ fill: colour(edge.to) }}>
                    <animateMotion
                      dur="2.4s"
                      begin="1.2s"
                      repeatCount="indefinite"
                      keyPoints="1;0"
                      keyTimes="0;1"
                      calcMode="linear"
                    >
                      <mpath href={`#${id}`} />
                    </animateMotion>
                  </circle>
                </>
              )}
              {/* biome-ignore lint/a11y/noStaticElementInteractions: the wide invisible stroke takes the click; the badge and the conversation are the keyboard's way. */}
              <path
                className="crew-hit"
                d={d}
                onClick={() => onLine(edge.key)}
                onMouseEnter={() => hoverPair(edge.key)}
                onMouseLeave={() => hoverPair(undefined)}
              />
            </g>
          );
        })}
      </svg>
      {placed.map(({ node, x, y }) => {
        const bot = node.bot;
        const status = bot ? botStatus(bot, model, now) : undefined;
        return (
          <button
            key={node.id}
            type="button"
            className="crew-node"
            data-me={node.id === ME || undefined}
            data-tone={status?.tone}
            data-selected={crew.selected === node.id || undefined}
            data-quiet={(keep && !keep.has(node.id)) || undefined}
            style={{ left: x, top: y }}
            title={bot ? `@${bot.handle}` : undefined}
            onClick={() => onNode(node.id)}
          >
            <NodeFace id={node.id} model={model} size="large" now={now} />
            <span className="crew-node-name">{bot ? bot.name : t("You")}</span>
            {status && (
              <span className="crew-node-state" data-tone={status.tone}>
                {status.word}
              </span>
            )}
          </button>
        );
      })}
      {placed
        .filter((p) => p.node.device)
        .map(({ node, x }) => {
          const device = node.device as NonNullable<CrewNode["device"]>;
          const silent =
            !device.online && device.lastSeen ? formatSpan(now - Date.parse(device.lastSeen)) : undefined;
          return (
            <span
              key={`chip:${node.id}`}
              className="crew-chip"
              data-offline={!device.online || undefined}
              data-quiet={(keep && !keep.has(node.id)) || undefined}
              style={{ left: x, top: chipY }}
              title={
                device.online
                  ? t("{name}: online", { name: device.label })
                  : t("{name}: offline", { name: device.label })
              }
            >
              <ChipIcon />
              {device.label}
              {silent && <em>{silent}</em>}
              <i className="crew-chip-dot" />
            </span>
          );
        })}
      {lines.map(({ edge, mid }) => {
        const quiet = !lineOn(edge) || undefined;
        const style = { left: mid[0], top: mid[1] };
        if (edge.kind === "held" || edge.kind === "ask") {
          const card = cardOf(edge, model);
          return (
            <button
              key={`badge:${edge.key}`}
              type="button"
              className="crew-badge"
              data-kind={edge.kind}
              data-quiet={quiet}
              style={style}
              onClick={() => (card ? onBadge(card) : onLine(edge.key))}
              onMouseEnter={() => hoverPair(edge.key)}
              onMouseLeave={() => hoverPair(undefined)}
            >
              {edge.kind === "held" ? <PauseIcon /> : <b>?</b>}
              {edge.kind === "held" ? t("OK?") : t("question")}
            </button>
          );
        }
        if (edge.kind !== "past" || edge.count === 0) return null;
        return (
          <span
            key={`badge:${edge.key}`}
            className="crew-badge num"
            data-kind="count"
            data-quiet={quiet}
            style={style}
          >
            {edge.count}
          </span>
        );
      })}
      <div className="crew-legend" aria-hidden="true">
        <span>
          <i data-kind="past" />
          {t("wrote")}
        </span>
        <span>
          <i data-kind="live" />
          {t("now")}
        </span>
        <span>
          <i data-kind="held" />
          {t("waiting for your OK")}
        </span>
        <span>
          <i data-kind="box" />
          {t("box")}
        </span>
      </div>
    </div>
  );
}

const COLUMNS: readonly { id: GoalColumn; label: string }[] = [
  { id: "todo", label: msg("To do") },
  { id: "doing", label: msg("Doing") },
  { id: "done", label: msg("Finished") },
];

/** What moving a goal to a column asks the service. */
function moveRequest(bot: BotView, to: GoalColumn): Request {
  if (to === "done") return { type: "goal_review", botId: bot.id, decision: "approve" };
  // A done goal is given again: kept off when it goes to To do.
  if (bot.goalState === "done")
    return {
      type: "bot_set",
      botId: bot.id,
      goal: bot.goal ?? "",
      ...(to === "todo" ? { enabled: false } : {}),
    };
  return to === "doing"
    ? { type: "bot_set", botId: bot.id, enabled: true, paused: false }
    : { type: "bot_set", botId: bot.id, paused: true };
}

/** The goals board: each bot's goal in its column, dragged where its state allows. */
function Goals({
  model,
  crew,
  workspace,
  onGoal,
}: {
  model: CrewModel;
  crew: CrewState;
  workspace: WorkspaceState;
  onGoal: (botId: string) => void;
}) {
  const { request } = useStore();
  const now = useNow(30_000);
  const [dragging, setDragging] = useState<string>();
  const [over, setOver] = useState<GoalColumn>();
  const [giving, setGiving] = useState(false);
  const move = useAction((bot: BotView, to: GoalColumn) => request(moveRequest(bot, to)));
  const dragged = workspace.bots.find((bot) => bot.id === dragging);
  const today = new Date(now).toDateString();
  const doneToday = model.goals.filter(
    (goal) => goal.column === "done" && new Date(goal.bot.updatedAt).toDateString() === today,
  ).length;
  const drop = (column: GoalColumn) => (event: DragEvent) => {
    event.preventDefault();
    setOver(undefined);
    setDragging(undefined);
    if (dragged && goalMoves(dragged, column)) void move.trigger(dragged, column);
  };
  return (
    <section className="crew-pane crew-goals" aria-label={t("Goals")}>
      <header className="crew-head">
        <h2>{t("Goals")}</h2>
        <span className="crew-stats">{plural(doneToday, "{count} done today", "{count} done today")}</span>
        <button
          type="button"
          className="button button-small button-secondary crew-give"
          aria-expanded={giving}
          onClick={() => setGiving((on) => !on)}
        >
          <PlusIcon />
          {t("Give a goal")}
        </button>
      </header>
      {giving && <GiveGoal model={model} selected={crew.selected} onClose={() => setGiving(false)} />}
      {move.error && (
        <p className="inline-error crew-goals-error" role="alert">
          {move.error}
        </p>
      )}
      <div className="crew-board">
        {COLUMNS.map((column) => {
          const goals = model.goals.filter((goal) => goal.column === column.id);
          const allowed = dragged !== undefined && goalMoves(dragged, column.id);
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: a drop target for dragged goals; each card's own click opens its bot.
            <div
              key={column.id}
              className="crew-column"
              data-column={column.id}
              data-over={(over === column.id && allowed) || undefined}
              onDragOver={(event) => {
                if (!allowed) return;
                event.preventDefault();
                setOver(column.id);
              }}
              onDragLeave={() => setOver((now) => (now === column.id ? undefined : now))}
              onDrop={drop(column.id)}
            >
              <div className="crew-column-head">
                <i className="crew-dot" data-column={column.id} />
                {t(column.label)}
                <span className="num">{goals.length}</span>
              </div>
              <div className="crew-column-list">
                {goals.map(({ bot }) => (
                  <GoalCard
                    key={bot.id}
                    bot={bot}
                    column={column.id}
                    model={model}
                    quiet={crew.selected !== undefined && crew.selected !== bot.id}
                    dragging={dragging === bot.id}
                    onOpen={() => onGoal(bot.id)}
                    onDrag={(on) => setDragging(on ? bot.id : undefined)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function GoalCard({
  bot,
  column,
  model,
  quiet,
  dragging,
  onOpen,
  onDrag,
}: {
  bot: BotView;
  column: GoalColumn;
  model: CrewModel;
  quiet: boolean;
  dragging: boolean;
  onOpen: () => void;
  onDrag: (on: boolean) => void;
}) {
  const now = useNow(30_000);
  const plan = bot.turn?.plan;
  const share = column === "doing" && plan && plan.total > 0 ? plan.done / plan.total : undefined;
  const waits = bot.goalState === "review" || bot.goalState === "stuck";
  return (
    <button
      type="button"
      className="crew-goal-card"
      data-column={column}
      data-waits={waits || undefined}
      data-quiet={quiet || undefined}
      data-dragging={dragging || undefined}
      draggable
      title={bot.goal}
      onClick={onOpen}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        onDrag(true);
      }}
      onDragEnd={() => onDrag(false)}
    >
      <NodeFace id={bot.id} model={model} size="xs" now={now} />
      <span className="crew-goal-text">{bot.goal}</span>
      <span className="crew-goal-meta num" data-tone={waits ? "wait" : undefined}>
        {column === "done"
          ? "✓"
          : bot.goalState === "review"
            ? t("review")
            : bot.goalState === "stuck"
              ? t("stuck")
              : plan && plan.total > 0
                ? `${plan.done}/${plan.total}`
                : column === "todo"
                  ? bot.paused
                    ? t("paused")
                    : t("asleep")
                  : ""}
      </span>
      {share !== undefined && (
        <span className="crew-goal-bar">
          <i style={{ width: `${Math.round(share * 100)}%` }} />
        </span>
      )}
    </button>
  );
}

/** "Give a goal" over the board: whose (a face each) and what. */
function GiveGoal({
  model,
  selected,
  onClose,
}: {
  model: CrewModel;
  selected: string | undefined;
  onClose: () => void;
}) {
  const { request, workspace } = useStore();
  const bots = model.nodes.flatMap((node) => (node.bot ? [node.bot] : []));
  const [to, setTo] = useState(selected ?? bots[0]?.id ?? "");
  const [goal, setGoal] = useState("");
  const give = useAction(
    () => request({ type: "bot_set", botId: to, goal: goal.trim() }),
    () => onClose(),
  );
  const devices = workspace?.devices.list ?? [];
  const chosen = bots.find((bot) => bot.id === to);
  return (
    <form
      className="crew-give-pop"
      onSubmit={(event) => {
        event.preventDefault();
        if (goal.trim() && to) void give.trigger();
      }}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: the form opens to be written in.
        autoFocus
        value={goal}
        placeholder={t("Write a goal")}
        aria-label={t("Goal")}
        onChange={(event) => setGoal(event.target.value)}
      />
      <fieldset className="crew-give-who" aria-label={t("Whose goal")}>
        {bots.map((bot) => (
          <button
            key={bot.id}
            type="button"
            aria-pressed={bot.id === to}
            title={bot.name}
            onClick={() => setTo(bot.id)}
          >
            <Face hue={botHue(bot, devices)} mood="awake" seed={bot.id} size="small" />
          </button>
        ))}
      </fieldset>
      <div className="crew-give-bar">
        <span className="muted">{chosen?.name}</span>
        {give.error && (
          <span className="inline-error" role="alert">
            {give.error}
          </span>
        )}
        <button type="button" className="button button-small button-secondary" onClick={onClose}>
          {t("Cancel")}
        </button>
        <button
          type="submit"
          className="button button-small button-primary"
          disabled={give.busy || !goal.trim()}
        >
          {t("Give")}
        </button>
      </div>
    </form>
  );
}
