/**
 * The board pane's two drawings (ADR 0027): the board, drawn from tscircuit's Circuit JSON, and the
 * schematic, the service's SVG with what can be picked drawn over it. Both pan with a drag on empty space
 * and zoom with the wheel; a part dragged is moved there when it is let go, a click picks a part, pad, pin
 * or trace. In wiring mode a click on a pad or pin is an end of a new connection.
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "./i18n.tsx";
import {
  type BoardModel,
  type CommentSpot,
  type PadShape,
  type Pt,
  schematicTransform,
  svgSize,
  traceDirection,
  voltageColor,
} from "./pcbView.ts";

/** What is picked in the pane. */
export type BoardPick =
  | { kind: "part"; name: string }
  | { kind: "pin"; part: string; pin: string; net?: string }
  | { kind: "trace"; id: string; net?: string }
  | { kind: "net"; name: string };

export const pinSelector = (part: string, pin: string) => `.${part} > .${pin}`;

/** Things the agent just did, lit for a moment, and where its cursor is. */
export interface Flash {
  parts: string[];
  traces: string[];
  cursor?: Pt;
  key: number;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Pan and zoom over an SVG whose viewBox starts at `base`. */
function usePanZoom(base: Box) {
  const [box, setBox] = useState(base);
  const baseKey = `${base.x},${base.y},${base.w},${base.h}`;
  // A new board size or schematic starts from its whole view again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the base box itself changes.
  useEffect(() => setBox(base), [baseKey]);
  const svg = useRef<SVGSVGElement>(null);

  const toSvg = useCallback((clientX: number, clientY: number): Pt => {
    const element = svg.current;
    const matrix = element?.getScreenCTM();
    if (!element || !matrix) return { x: 0, y: 0 };
    const p = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
    return { x: p.x, y: p.y };
  }, []);

  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const at = toSvg(event.clientX, event.clientY);
      const factor = Math.exp(event.deltaY * 0.0015);
      setBox((b) => {
        const w = Math.min(Math.max(b.w * factor, base.w / 40), base.w * 6);
        const k = w / b.w;
        return { x: at.x - (at.x - b.x) * k, y: at.y - (at.y - b.y) * k, w, h: b.h * k };
      });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [toSvg, base.w]);

  /** A drag on empty space moves the view. */
  const pan = (event: React.PointerEvent) => {
    if (event.button !== 0 && event.button !== 1) return;
    const start = toSvg(event.clientX, event.clientY);
    const target = event.currentTarget as SVGElement;
    target.setPointerCapture(event.pointerId);
    const move = (moved: PointerEvent) => {
      const now = toSvg(moved.clientX, moved.clientY);
      setBox((b) => ({ ...b, x: b.x - (now.x - start.x), y: b.y - (now.y - start.y) }));
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  return { svg, box, toSvg, pan, reset: () => setBox(base) };
}

/** Drags a thing: `onDrop` with how far it went, or `onClick` when it barely moved. */
function useDrag(toSvg: (x: number, y: number) => Pt) {
  const [offset, setOffset] = useState<{ id: string; dx: number; dy: number }>();
  const start = (
    event: React.PointerEvent,
    id: string,
    onDrop: (dx: number, dy: number) => void,
    onClick: () => void,
    threshold: number,
  ) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const from = toSvg(event.clientX, event.clientY);
    const target = event.currentTarget as SVGElement;
    target.setPointerCapture(event.pointerId);
    let last = { dx: 0, dy: 0 };
    const move = (moved: PointerEvent) => {
      const now = toSvg(moved.clientX, moved.clientY);
      last = { dx: now.x - from.x, dy: now.y - from.y };
      if (Math.hypot(last.dx, last.dy) > threshold) setOffset({ id, ...last });
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setOffset(undefined);
      if (Math.hypot(last.dx, last.dy) > threshold) onDrop(last.dx, last.dy);
      else onClick();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };
  return { offset, start };
}

/** A click that only picks: the drawing below does not start a pan. */
function pickOnly(event: React.PointerEvent, pick: () => void): void {
  event.stopPropagation();
  pick();
}

const COPPER = { top: "var(--pcb-copper-top)", bottom: "var(--pcb-copper-bottom)" } as const;

function padColor(pad: PadShape): string {
  return pad.layer === "bottom" ? COPPER.bottom : COPPER.top;
}

/** A simulation shown on the board: each net's voltage and each part's current. */
export interface Flow {
  voltages: Readonly<Record<string, number>>;
  currents: Readonly<Record<string, number>>;
}

/** How long one dash takes to run along a trace: quicker for more current. */
const flowSeconds = (amps: number) => Math.max(0.25, 3 / (1 + 2 * Math.log10(1 + amps * 1_000)));

/** A value with its unit and an SI prefix, short: 9.12 mA, 4.99 V. */
export function siText(value: number, unit: string): string {
  const a = Math.abs(value);
  const [scale, prefix] =
    a === 0
      ? [1, ""]
      : a >= 1e3
        ? [1e-3, "k"]
        : a >= 1
          ? [1, ""]
          : a >= 1e-3
            ? [1e3, "m"]
            : a >= 1e-6
              ? [1e6, "µ"]
              : [1e9, "n"];
  return `${Number((value * scale).toPrecision(3))} ${prefix}${unit}`;
}

export interface CanvasProps {
  model: BoardModel;
  picked: BoardPick | undefined;
  onPick: (pick: BoardPick | undefined) => void;
  /** A part let go somewhere else: where it goes, in the drawing's own units. */
  onMove: (part: string, x: number, y: number) => void;
  wiring: boolean;
  /** The first end of a connection being drawn. */
  wireFrom?: { part: string; pin: string };
  flash?: Flash;
  /** Lit nets: the picked one, or those the picked part is on. */
  editable: boolean;
  overlay?: ReactNode;
  /** Comment pins on this view, and the one picked. */
  pins?: CommentSpot[];
  selectedComment?: string;
  onComment?: (commentId: string) => void;
  /** Where a click landed, in this view's own units, before what it picked is known (comment mode). */
  onPoint?: (at: Pt) => void;
  /** A simulation to show: nets coloured by voltage, current running along the traces. */
  flow?: Flow;
}

/** A comment's pin: a numbered drop that stays the same size on screen. */
function CommentPin({
  spot,
  size,
  selected,
  onClick,
}: {
  spot: { n: number; x: number; y: number; resolved: boolean };
  size: number;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <g
      className="pcb-comment-pin"
      data-selected={selected || undefined}
      data-resolved={spot.resolved || undefined}
      transform={`translate(${spot.x} ${spot.y})`}
      onPointerDown={(event) => {
        event.stopPropagation();
        onClick();
      }}
    >
      <path
        d={`M0 0 L${-size * 0.5} ${-size} A${size * 0.55} ${size * 0.55} 0 1 1 ${size * 0.5} ${-size} Z`}
      />
      <text y={-size * 1.25} fontSize={size * 0.75} textAnchor="middle" dominantBaseline="middle">
        {spot.n}
      </text>
    </g>
  );
}

/** The board seen from above, y up as tscircuit has it. */
export function BoardCanvas({
  model,
  picked,
  onPick,
  onMove,
  wiring,
  wireFrom,
  flash,
  editable,
  pins = [],
  selectedComment,
  onComment,
  onPoint,
  flow,
}: CanvasProps) {
  const margin = Math.max(model.board.width, model.board.height) * 0.12 + 2;
  const base = useMemo(
    () => ({
      x: model.board.x - model.board.width / 2 - margin,
      y: -(model.board.y + model.board.height / 2) - margin,
      w: model.board.width + margin * 2,
      h: model.board.height + margin * 2,
    }),
    [model.board.x, model.board.y, model.board.width, model.board.height, margin],
  );
  const { svg, box, toSvg, pan, reset } = usePanZoom(base);
  const drag = useDrag(toSvg);
  const litNet =
    picked?.kind === "net"
      ? picked.name
      : picked?.kind === "pin" || picked?.kind === "trace"
        ? picked.net
        : undefined;
  const pickedPart = picked?.kind === "part" ? picked.name : undefined;
  const flashParts = new Set(flash?.parts);
  const flashTraces = new Set(flash?.traces);
  const levels = flow ? Object.values(flow.voltages) : [];
  const low = Math.min(0, ...levels);
  const high = Math.max(0, ...levels);
  const netColor = (net: string | undefined) =>
    flow && net !== undefined && flow.voltages[net] !== undefined
      ? voltageColor(flow.voltages[net] as number, low, high)
      : undefined;

  const outline = model.board.outline
    ? model.board.outline.map((p) => `${p.x},${-p.y}`).join(" ")
    : undefined;
  const half = { w: model.board.width / 2, h: model.board.height / 2 };

  return (
    <div className="pcb-canvas">
      <svg
        ref={svg}
        className="pcb-svg"
        viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
        onPointerDownCapture={(event) => {
          if (!onPoint) return;
          const at = toSvg(event.clientX, event.clientY);
          onPoint({ x: at.x, y: -at.y });
        }}
        onPointerDown={(event) => {
          const element = event.target as Element;
          if (
            event.target === event.currentTarget ||
            element.classList.contains("pcb-ground") ||
            element.classList.contains("pcb-board")
          ) {
            onPick(undefined);
            pan(event);
          }
        }}
        role="img"
        aria-label={t("The board")}
      >
        <rect className="pcb-ground" x={box.x} y={box.y} width={box.w} height={box.h} />
        {outline ? (
          <polygon className="pcb-board" points={outline} />
        ) : (
          <rect
            className="pcb-board"
            x={model.board.x - half.w}
            y={-(model.board.y + half.h)}
            width={model.board.width}
            height={model.board.height}
            rx={0.5}
          />
        )}
        {model.traces.map((trace) => {
          const lit =
            (litNet && trace.net === litNet) || (picked?.kind === "trace" && picked.id === trace.id);
          return (
            <g
              key={trace.id}
              className="pcb-trace"
              data-lit={lit || undefined}
              data-flash={flashTraces.has(trace.id) ? flash?.key : undefined}
              onPointerDown={(event) => {
                event.stopPropagation();
                onPick({ kind: "trace", id: trace.id, ...(trace.net ? { net: trace.net } : {}) });
              }}
            >
              {trace.segments.map((s, i) => (
                <line
                  // biome-ignore lint/suspicious/noArrayIndexKey: segments have no identity of their own.
                  key={i}
                  x1={s.from.x}
                  y1={-s.from.y}
                  x2={s.to.x}
                  y2={-s.to.y}
                  strokeWidth={s.width}
                  stroke={netColor(trace.net) ?? (s.layer === "bottom" ? COPPER.bottom : COPPER.top)}
                />
              ))}
              {flow &&
                (() => {
                  const { sign, amps } = traceDirection(trace, flow.currents);
                  if (sign === 0) return null;
                  const d = trace.segments
                    .map((s) => `M${s.from.x} ${-s.from.y} L${s.to.x} ${-s.to.y}`)
                    .join(" ");
                  return (
                    <path
                      className="pcb-flow"
                      d={d}
                      strokeWidth={Math.max(...trace.segments.map((s) => s.width), 0.15) * 0.6}
                      style={
                        {
                          "--flow-s": `${flowSeconds(amps)}s`,
                          animationDirection: sign > 0 ? "normal" : "reverse",
                        } as React.CSSProperties
                      }
                    />
                  );
                })()}
              {trace.vias.map((v) => (
                <circle key={`${v.x},${v.y}`} className="pcb-via" cx={v.x} cy={-v.y} r={0.3} />
              ))}
            </g>
          );
        })}
        {model.holes.map((h) => (
          <circle key={`${h.x},${h.y}`} className="pcb-hole" cx={h.x} cy={-h.y} r={h.diameter / 2} />
        ))}
        {model.silk.map((s, i) => (
          <polyline
            // biome-ignore lint/suspicious/noArrayIndexKey: silkscreen lines have no identity of their own.
            key={i}
            className="pcb-silk"
            data-bottom={s.layer === "bottom" || undefined}
            points={s.points.map((p) => `${p.x},${-p.y}`).join(" ")}
            strokeWidth={s.width}
          />
        ))}
        {model.parts.map((part) => {
          const moving = drag.offset?.id === part.name ? drag.offset : undefined;
          const pads = model.pads.filter((p) => p.part === part.name);
          const w = Math.max(part.width, 0.8);
          const h = Math.max(part.height, 0.8);
          return (
            <g
              key={part.name}
              className="pcb-part"
              data-picked={pickedPart === part.name || undefined}
              data-flash={flashParts.has(part.name) ? flash?.key : undefined}
              transform={moving ? `translate(${moving.dx} ${moving.dy})` : undefined}
            >
              <rect
                className="pcb-part-body"
                x={part.x - w / 2 - 0.2}
                y={-part.y - h / 2 - 0.2}
                width={w + 0.4}
                height={h + 0.4}
                transform={part.rotation ? `rotate(${-part.rotation} ${part.x} ${-part.y})` : undefined}
                onPointerDown={(event) =>
                  wiring || !editable
                    ? pickOnly(event, () => onPick({ kind: "part", name: part.name }))
                    : drag.start(
                        event,
                        part.name,
                        (dx, dy) => onMove(part.name, part.x + dx, part.y - dy),
                        () => onPick({ kind: "part", name: part.name }),
                        0.15,
                      )
                }
              >
                <title>{part.value ? `${part.name} · ${part.value}` : part.name}</title>
              </rect>
              {pads.map((pad) => {
                const isPicked = picked?.kind === "pin" && picked.part === pad.part && picked.pin === pad.pin;
                const isStart = wireFrom && wireFrom.part === pad.part && wireFrom.pin === pad.pin;
                const lit = litNet !== undefined && pad.net === litNet;
                const pick = () =>
                  pad.part && pad.pin
                    ? onPick({
                        kind: "pin",
                        part: pad.part,
                        pin: pad.pin,
                        ...(pad.net ? { net: pad.net } : {}),
                      })
                    : undefined;
                return (
                  <g
                    key={pad.id}
                    className="pcb-pad"
                    data-lit={lit || isPicked || isStart || undefined}
                    data-wiring={wiring || undefined}
                    onPointerDown={(event) => {
                      if (wiring || !editable) {
                        event.stopPropagation();
                        pick();
                        return;
                      }
                      // A pad moves its part like the part's body does; a click picks the pin.
                      drag.start(
                        event,
                        part.name,
                        (dx, dy) => onMove(part.name, part.x + dx, part.y - dy),
                        pick,
                        0.15,
                      );
                    }}
                  >
                    {pad.kind === "circle" ? (
                      <circle
                        cx={pad.x}
                        cy={-pad.y}
                        r={pad.width / 2}
                        fill={netColor(pad.net) ?? padColor(pad)}
                      />
                    ) : (
                      <rect
                        x={pad.x - pad.width / 2}
                        y={-pad.y - pad.height / 2}
                        width={pad.width}
                        height={pad.height}
                        rx={pad.kind === "hole" ? pad.width / 2 : Math.min(pad.width, pad.height) * 0.12}
                        fill={
                          netColor(pad.net) ??
                          (pad.layer === "both" ? "var(--pcb-copper-through)" : padColor(pad))
                        }
                        transform={pad.rotation ? `rotate(${-pad.rotation} ${pad.x} ${-pad.y})` : undefined}
                      />
                    )}
                    {pad.drill !== undefined && (
                      <circle className="pcb-drill" cx={pad.x} cy={-pad.y} r={pad.drill / 2} />
                    )}
                    <title>
                      {pad.part}.{pad.pin}
                      {pad.net ? ` · ${pad.net}` : ""}
                    </title>
                  </g>
                );
              })}
            </g>
          );
        })}
        {flow && <FlowLabels model={model} flow={flow} size={box.w / 60} />}
        {model.texts.map((text, i) => (
          <text
            // biome-ignore lint/suspicious/noArrayIndexKey: labels have no identity of their own.
            key={i}
            className="pcb-text"
            data-bottom={text.layer === "bottom" || undefined}
            x={text.x}
            y={-text.y}
            fontSize={text.size * 1.1}
            textAnchor="middle"
            dominantBaseline="middle"
          >
            {text.text}
          </text>
        ))}
        {pins.map((spot) => (
          <CommentPin
            key={spot.id}
            spot={{ ...spot, y: -spot.y }}
            size={box.w / 45}
            selected={spot.id === selectedComment}
            onClick={() => onComment?.(spot.id)}
          />
        ))}
        {flash?.cursor && <AgentCursor at={{ x: flash.cursor.x, y: -flash.cursor.y }} size={box.w / 30} />}
      </svg>
      <button type="button" className="pcb-fit button button-secondary" onClick={reset}>
        {t("Fit")}
      </button>
    </div>
  );
}

/** Each named net's voltage at its first pad, and each part's current beside it. */
function FlowLabels({ model, flow, size }: { model: BoardModel; flow: Flow; size: number }) {
  const shown = new Set<string>();
  const labels: { key: string; x: number; y: number; text: string; kind: "volts" | "amps" }[] = [];
  for (const pad of model.pads) {
    if (!pad.net || shown.has(pad.net) || /^Net\d+$/.test(pad.net)) continue;
    const volts = flow.voltages[pad.net];
    if (volts === undefined) continue;
    shown.add(pad.net);
    labels.push({
      key: `net:${pad.net}`,
      x: pad.x,
      y: -pad.y - size * 1.4,
      text: `${pad.net} ${siText(volts, "V")}`,
      kind: "volts",
    });
  }
  for (const part of model.parts) {
    const amps = flow.currents[part.name];
    if (amps === undefined || Math.abs(amps) < 1e-9) continue;
    labels.push({
      key: `part:${part.name}`,
      x: part.x,
      y: -part.y + Math.max(part.height, 1) / 2 + size * 1.6,
      text: `${part.name} ${siText(Math.abs(amps), "A")}`,
      kind: "amps",
    });
  }
  return (
    <g className="pcb-flow-labels">
      {labels.map((label) => (
        <text
          key={label.key}
          className="pcb-flow-label"
          x={label.x}
          y={label.y}
          fontSize={size}
          textAnchor="middle"
          data-kind={label.kind}
          paintOrder="stroke"
        >
          {label.text}
        </text>
      ))}
    </g>
  );
}

/** The agent's cursor: it glides to what the agent just changed. */
function AgentCursor({ at, size }: { at: Pt; size: number }) {
  return (
    <g className="pcb-agent-cursor" style={{ transform: `translate(${at.x}px, ${at.y}px)` }}>
      <path
        d={`M0 0 L0 ${size} L${size * 0.28} ${size * 0.74} L${size * 0.62} ${size * 0.78} Z`}
        className="pcb-agent-arrow"
      />
      <text x={size * 0.5} y={size * 1.25} fontSize={size * 0.45} className="pcb-agent-label">
        {t("Agent")}
      </text>
    </g>
  );
}

/** The schematic: tscircuit's drawing, with parts and pins to pick over it. */
export function SchematicCanvas({
  svg: drawing,
  model,
  picked,
  onPick,
  onMove,
  wiring,
  wireFrom,
  flash,
  editable,
  pins = [],
  selectedComment,
  onComment,
  onPoint,
}: CanvasProps & { svg: string }) {
  const size = useMemo(() => svgSize(drawing), [drawing]);
  const transform = useMemo(() => schematicTransform(drawing), [drawing]);
  const href = useMemo(
    () => `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(drawing)))}`,
    [drawing],
  );
  const base = useMemo(() => ({ x: 0, y: 0, w: size.width, h: size.height }), [size.width, size.height]);
  const { svg, box, toSvg, pan, reset } = usePanZoom(base);
  const drag = useDrag(toSvg);
  const flashParts = new Set(flash?.parts);
  if (!transform)
    return <p className="muted pcb-empty">{t("The schematic is empty: add a part to start.")}</p>;
  const sx = (x: number) => transform.a * x + transform.e;
  const sy = (y: number) => transform.d * y + transform.f;
  const scale = Math.abs(transform.a);
  const litNet =
    picked?.kind === "net"
      ? picked.name
      : picked?.kind === "pin" || picked?.kind === "trace"
        ? picked.net
        : undefined;

  return (
    <div className="pcb-canvas pcb-canvas-schematic">
      <svg
        ref={svg}
        className="pcb-svg"
        viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
        onPointerDownCapture={(event) => {
          if (!onPoint) return;
          const at = toSvg(event.clientX, event.clientY);
          onPoint({ x: (at.x - transform.e) / transform.a, y: (at.y - transform.f) / transform.d });
        }}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget || (event.target as Element).tagName === "image") {
            onPick(undefined);
            pan(event);
          }
        }}
        role="img"
        aria-label={t("The schematic")}
      >
        <image href={href} x={0} y={0} width={size.width} height={size.height} />
        {model.schematic.parts.map((part) => {
          const moving = drag.offset?.id === part.name ? drag.offset : undefined;
          const w = part.width * scale + 12;
          const h = part.height * scale + 12;
          return (
            <rect
              key={part.name}
              className="sch-part"
              data-picked={(picked?.kind === "part" && picked.name === part.name) || undefined}
              data-flash={flashParts.has(part.name) ? flash?.key : undefined}
              x={sx(part.x) - w / 2 + (moving?.dx ?? 0)}
              y={sy(part.y) - h / 2 + (moving?.dy ?? 0)}
              width={w}
              height={h}
              rx={4}
              onPointerDown={(event) =>
                wiring || !editable
                  ? pickOnly(event, () => onPick({ kind: "part", name: part.name }))
                  : drag.start(
                      event,
                      part.name,
                      (dx, dy) =>
                        onMove(
                          part.name,
                          (sx(part.x) + dx - transform.e) / transform.a,
                          (sy(part.y) + dy - transform.f) / transform.d,
                        ),
                      () => onPick({ kind: "part", name: part.name }),
                      3,
                    )
              }
            >
              <title>{part.name}</title>
            </rect>
          );
        })}
        {model.schematic.pins.map((pin) => {
          const isStart = wireFrom?.part === pin.part && wireFrom.pin === pin.pin;
          const isPicked = picked?.kind === "pin" && picked.part === pin.part && picked.pin === pin.pin;
          return (
            <circle
              key={`${pin.part}.${pin.pin}`}
              className="sch-pin"
              data-wiring={wiring || undefined}
              data-lit={(litNet !== undefined && pin.net === litNet) || isStart || isPicked || undefined}
              cx={sx(pin.x)}
              cy={sy(pin.y)}
              r={wiring ? 7 : 5}
              onPointerDown={(event) => {
                event.stopPropagation();
                onPick({ kind: "pin", part: pin.part, pin: pin.pin, ...(pin.net ? { net: pin.net } : {}) });
              }}
            >
              <title>
                {pin.part}.{pin.pin}
                {pin.net ? ` · ${pin.net}` : ""}
              </title>
            </circle>
          );
        })}
        {pins.map((spot) => (
          <CommentPin
            key={spot.id}
            spot={{ ...spot, x: sx(spot.x), y: sy(spot.y) }}
            size={box.w / 45}
            selected={spot.id === selectedComment}
            onClick={() => onComment?.(spot.id)}
          />
        ))}
        {flash?.cursor &&
          (() => {
            const part = model.schematic.parts.find((p) => p.name === flash.parts[0]);
            return part ? <AgentCursor at={{ x: sx(part.x), y: sy(part.y) }} size={box.w / 30} /> : null;
          })()}
      </svg>
      <button type="button" className="pcb-fit button button-secondary" onClick={reset}>
        {t("Fit")}
      </button>
    </div>
  );
}
