/**
 * The pieces Vidar's character pictures share (the start screen's mark and field, the composer's fog): a
 * character ramp, hash noise, drifting fog, and a hook that keeps a canvas the size of its parent and paints
 * it on a frame budget. Pictures are decoration: they stop while the window is hidden or the canvas is off
 * screen, and paint once, still, when the user asks for reduced motion.
 */
import { type RefObject, useEffect, useRef, useState } from "react";

/** From empty to full. */
export const RAMP = " .'`^,:;-~+=*ox#%@";
/** What a cell shows while it is still being decoded. */
export const NOISE_CHARS = "!<>-_\\/[]{}=+*^?#%@01";
const FONT = '"Geist Mono Variable", ui-monospace, Consolas, monospace';

export const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** 0 below `from`, 1 above `to`, smooth between. */
export function smoothstep(from: number, to: number, value: number): number {
  const x = clamp01((value - from) / (to - from));
  return x * x * (3 - 2 * x);
}

/** A stable pseudo-random number in 0..1 for two integers. */
export function hash(a: number, b: number): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in 0..1, two octaves: enough for fog. */
export function fog(x: number, y: number): number {
  const layer = (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const u = x - xi;
    const v = y - yi;
    const su = u * u * (3 - 2 * u);
    const sv = v * v * (3 - 2 * v);
    const a = hash(xi, yi);
    const b = hash(xi + 1, yi);
    const c = hash(xi, yi + 1);
    const d = hash(xi + 1, yi + 1);
    return a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv;
  };
  return (layer(x, y) * 2 + layer(x * 2.1 + 7, y * 2.1)) / 3;
}

/** The ramp's character for a level in 0..1. */
export const rampChar = (level: number): string =>
  RAMP[Math.round(clamp01(level) * (RAMP.length - 1))] ?? " ";

/** A noise character for a cell, changing with `frame`. */
export const noiseChar = (cell: number, frame: number): string =>
  NOISE_CHARS[Math.floor(hash(cell, frame) * NOISE_CHARS.length)] ?? "?";

/** What a paint gets: the canvas, its grid and the theme's colours. */
export interface AsciiFrame {
  ctx: CanvasRenderingContext2D;
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
  /** The canvas's text colour and the theme's signal colour. */
  ink: string;
  spark: string;
  /** Reduced motion: paint the picture at rest, once. */
  still: boolean;
  /** Seconds since the picture first painted. */
  t: number;
  /** Counts paints; noise characters change with it. */
  frame: number;
}

export interface AsciiOptions {
  cellW: number;
  cellH: number;
  /** Paints a second at rest. */
  fps: number;
  /** Paints at the display's rate this long after the start, while the picture settles. */
  burstMs?: number;
  /** The grid for a parent of this size; by default it fills the parent. */
  size?: (width: number, height: number) => { cols: number; rows: number };
  /** After the grid changed size, before it is painted (measure what depends on it). */
  layout?: (cols: number, rows: number) => void;
  paint: (frame: AsciiFrame) => void;
  /** True while something moves fast and briefly (typing, a sweep): paints at the display's rate meanwhile. */
  lively?: () => boolean;
  /** True while something moves for a long time (an agent working): paints `BUSY_FPS` a second meanwhile. */
  busy?: () => boolean;
}

/**
 * Paints a second while `busy`. An agent's turn lasts minutes, so painting it at the display's rate (100+ a
 * second) kept a weak GPU near full load for the whole turn; this is smooth enough for a slow light.
 */
export const BUSY_FPS = 14;
/** How often the canvas's colours are read again (a theme change shows within this). */
const COLOURS_EVERY_MS = 1000;

/** Keeps `ref`'s canvas the size of its parent and paints it with `options` (the latest ones each frame). */
export function useAsciiCanvas(ref: RefObject<HTMLCanvasElement | null>, options: AsciiOptions): void {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    const parent = canvas?.parentElement;
    if (!canvas || !ctx || !parent) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let cols = 0;
    let rows = 0;
    let frame = 0;
    let lastPaint = 0;
    let raf = 0;
    /** Whether any of the canvas is on screen: an off-screen picture (a pane behind, a page scrolled past) waits. */
    let visible = true;
    let colours = { ink: "", spark: "", at: Number.NEGATIVE_INFINITY };
    const start = performance.now();

    const layout = () => {
      const o = latest.current;
      const width = parent.clientWidth;
      const height = parent.clientHeight;
      const size = o.size?.(width, height) ?? {
        cols: Math.ceil(width / o.cellW),
        rows: Math.ceil(height / o.cellH),
      };
      cols = Math.max(1, size.cols);
      rows = Math.max(1, size.rows);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.style.width = `${cols * o.cellW}px`;
      canvas.style.height = `${rows * o.cellH}px`;
      canvas.width = Math.round(cols * o.cellW * dpr);
      canvas.height = Math.round(rows * o.cellH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      o.layout?.(cols, rows);
    };

    const paint = (now: number) => {
      const o = latest.current;
      if (now - colours.at > COLOURS_EVERY_MS) {
        const style = getComputedStyle(canvas);
        colours = {
          ink: style.color,
          spark: style.getPropertyValue("--signal").trim() || style.color,
          at: now,
        };
      }
      ctx.clearRect(0, 0, cols * o.cellW, rows * o.cellH);
      ctx.font = `${o.cellH - 1}px ${FONT}`;
      ctx.textBaseline = "top";
      o.paint({
        ctx,
        cols,
        rows,
        cellW: o.cellW,
        cellH: o.cellH,
        ink: colours.ink,
        spark: colours.spark,
        still,
        t: (now - start) / 1000,
        frame,
      });
      ctx.globalAlpha = 1;
    };

    const loop = (now: number) => {
      raf = visible ? requestAnimationFrame(loop) : 0;
      if (document.hidden || !visible) return;
      const o = latest.current;
      const fast = now - start < (o.burstMs ?? 0) || o.lively?.() === true;
      const fps = o.busy?.() === true ? Math.max(o.fps, BUSY_FPS) : o.fps;
      if (!fast && now - lastPaint < 1000 / fps) return;
      lastPaint = now;
      frame++;
      paint(now);
    };

    layout();
    paint(performance.now());
    if (!still) raf = requestAnimationFrame(loop);
    const resize = new ResizeObserver(() => {
      layout();
      paint(performance.now());
    });
    resize.observe(parent);
    const seen = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible && !still && !raf) raf = requestAnimationFrame(loop);
    });
    seen.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      seen.disconnect();
    };
  }, [ref]);
}

/** Letters a decoding character passes through: no Markdown sign, so a heading or list never flashes. */
const DECODE_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
const DECODES = /[\p{L}\p{N}]/u;
/** At most this many of the newest characters decode at once (a long draft opened mid-turn does not churn). */
const DECODE_TAIL = 28;

/**
 * Streaming text as it arrives: each new letter or digit shows a random one first and settles into itself
 * within `ms`, so a reply decodes out of noise like the start screen's mark. Punctuation, spaces and line
 * breaks come as they are, so Markdown keeps its shape. With reduced motion the text is returned as it is.
 */
export function useDecodingText(text: string, ms = 240): string {
  const born = useRef<number[]>([]);
  const [, setTick] = useState(0);
  const still = useRef(
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const now = performance.now();
  const arrivals = born.current;
  if (text.length < arrivals.length) arrivals.length = text.length;
  while (arrivals.length < text.length) arrivals.push(now);
  const settling = !still.current && arrivals.length > 0 && now - (arrivals.at(-1) ?? 0) < ms;

  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => setTick((tick) => tick + 1), 45);
    return () => clearTimeout(timer);
  });

  return settling ? decodeTail(text, arrivals, now, ms) : text;
}

/** `text` with its letters younger than `ms` (by `arrivals`, ms per character) shown as noise that settles. */
export function decodeTail(text: string, arrivals: readonly number[], now: number, ms: number): string {
  const frame = Math.floor(now / 45);
  const chars = [...text];
  for (let i = chars.length - 1, seen = 0; i >= 0 && seen < DECODE_TAIL; i--, seen++) {
    const age = now - (arrivals[i] ?? 0);
    if (age >= ms) break;
    const char = chars[i] ?? "";
    // Each young letter flips to itself at its own random moment of its window.
    if (DECODES.test(char) && hash(i, 7) > age / ms)
      chars[i] = DECODE_CHARS[Math.floor(hash(i, frame) * DECODE_CHARS.length)] ?? char;
  }
  return chars.join("");
}
