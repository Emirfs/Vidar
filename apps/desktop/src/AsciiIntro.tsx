/**
 * The start screen's pictures, drawn in characters (`asciiArt.ts`):
 *
 * - `AsciiIntro`: Vidar's fang V above the greeting. On first paint its characters settle out of noise from
 *   the middle outwards; afterwards fog drifts slowly around the mark and its densest characters flicker.
 * - `AsciiField`: the rest of the screen. Fog thickens towards the edges and the ground, leaving the middle
 *   clear for the greeting and the composer, and brightens a little where the pointer moves.
 *
 * Everything is in the theme's text colour (a few sparks in the signal colour), so it reads in light and
 * dark. Decoration only: hidden from assistive technology.
 */
import { useRef } from "react";
import { clamp01, fog, hash, noiseChar, rampChar, smoothstep, useAsciiCanvas } from "./asciiArt.ts";
import { VIDAR_MARK_PATHS } from "./icons.tsx";

/** One character cell of the mark in CSS pixels; the font is sized to fill it. */
const CELL_W = 6;
const CELL_H = 9;
const ROWS = 20;
const SETTLE_MS = 1300;

/** How much of each cell the mark covers (0..1), with a soft halo around it. */
function markCoverage(cols: number, rows: number): Float32Array {
  const w = cols * CELL_W;
  const h = rows * CELL_H;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const coverage = new Float32Array(cols * rows);
  if (!ctx) return coverage;
  const scale = (h * 0.84) / 100;
  ctx.translate(w / 2 - 49 * scale, h * 0.08);
  ctx.scale(scale, scale);
  const paths = VIDAR_MARK_PATHS.map((d) => new Path2D(d));
  // A faint halo first (light characters around the mark), then the mark itself at full strength.
  ctx.shadowColor = "rgba(255,255,255,0.22)";
  ctx.shadowBlur = 7;
  ctx.fillStyle = "rgba(255,255,255,0.01)";
  for (const path of paths) ctx.fill(path);
  ctx.shadowBlur = 0;
  ctx.fillStyle = "#fff";
  for (const path of paths) ctx.fill(path);
  const data = ctx.getImageData(0, 0, w, h).data;
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      let sum = 0;
      for (let y = 0; y < CELL_H; y++)
        for (let x = 0; x < CELL_W; x++) sum += data[((row * CELL_H + y) * w + col * CELL_W + x) * 4] ?? 0;
      coverage[row * cols + col] = sum / (CELL_W * CELL_H * 255);
    }
  return coverage;
}

export function AsciiIntro() {
  const ref = useRef<HTMLCanvasElement>(null);
  const coverage = useRef<Float32Array>(new Float32Array(0));
  useAsciiCanvas(ref, {
    cellW: CELL_W,
    cellH: CELL_H,
    fps: 10,
    burstMs: SETTLE_MS,
    size: (width) => ({ cols: Math.max(24, Math.min(84, Math.floor(width / CELL_W))), rows: ROWS }),
    layout: (cols, rows) => {
      coverage.current = markCoverage(cols, rows);
    },
    paint: ({ ctx, cols, rows, ink, spark, still, t, frame }) => {
      const settled = still ? 1 : Math.min(1, (t * 1000) / SETTLE_MS);
      for (let row = 0; row < rows; row++)
        for (let col = 0; col < cols; col++) {
          const k = row * cols + col;
          const mark = coverage.current[k] ?? 0;
          const drift = fog(col * 0.11 + t * 0.35, row * 0.3 - t * 0.08);
          const mist = Math.max(0, drift - 0.5) * 0.9 * (0.4 + (0.6 * row) / rows);
          let level = Math.max(mark, mist * (1 - mark));
          if (!still && mark > 0.6 && settled === 1) level += (hash(k, frame) - 0.5) * 0.14;
          level = clamp01(level);
          let char = rampChar(level);
          // Settling: cells near the middle find their character first.
          const dx = (col - cols / 2) / (cols / 2);
          const dy = (row - rows / 2) / (rows / 2);
          const order = Math.min(1, Math.hypot(dx, dy) * 0.7 + hash(k, 3) * 0.3);
          if (order > settled) {
            if (order > settled + 0.2 || level < 0.05) continue;
            char = noiseChar(k, frame);
          }
          if (char === " ") continue;
          const sparkCell = mark > 0.35 && mark < 0.75 && hash(k, Math.floor(t * 2)) > 0.985;
          ctx.fillStyle = sparkCell ? spark : ink;
          ctx.globalAlpha = sparkCell ? 1 : mark > 0.05 ? 0.45 + 0.55 * level : 0.18 + 0.5 * level;
          ctx.fillText(char, col * CELL_W, row * CELL_H);
        }
    },
  });

  return (
    <div aria-hidden="true">
      <canvas ref={ref} className="ascii-intro" />
    </div>
  );
}

/** The field's cells are wider apart than the mark's: it is weather, not a picture. */
const FIELD_W = 8;
const FIELD_H = 13;
const FIELD_SETTLE_MS = 1800;

export function AsciiField() {
  const ref = useRef<HTMLCanvasElement>(null);
  /** The pointer in cells, and when it last moved (ms). */
  const pointer = useRef({ col: -99, row: -99, at: -Infinity });

  useAsciiCanvas(ref, {
    cellW: FIELD_W,
    cellH: FIELD_H,
    fps: 12,
    burstMs: FIELD_SETTLE_MS,
    lively: () => performance.now() - pointer.current.at < 900,
    paint: ({ ctx, cols, rows, ink, spark, still, t, frame }) => {
      const settled = still ? 1 : Math.min(1, (t * 1000) / FIELD_SETTLE_MS);
      const glow = still ? 0 : clamp01(1 - (performance.now() - pointer.current.at) / 2400);
      const { col: pc, row: pr } = pointer.current;
      ctx.fillStyle = ink;
      for (let row = 0; row < rows; row++) {
        const ny = ((row + 0.5) / rows) * 2 - 1;
        // The ground: fog gathers along the bottom like a horizon.
        const ground = smoothstep(0.45, 1, ny);
        for (let col = 0; col < cols; col++) {
          const nx = ((col + 0.5) / cols) * 2 - 1;
          // Clear around the middle, where the greeting and the composer are; thicker towards the edges.
          const edge = smoothstep(0.42, 1.08, Math.hypot(nx * 0.9, ny * 1.25));
          const weight = Math.max(edge, ground * 0.9);
          let near = 0;
          if (glow > 0) {
            const d = Math.hypot((col - pc) / 9, (row - pr) / 5);
            near = Math.max(0, 1 - d) * glow;
          }
          if (weight < 0.03 && near === 0) continue;
          const drift = fog(col * 0.07 + t * 0.1, row * 0.16 - t * 0.05);
          const wisps = fog(col * 0.025 - t * 0.03 + 40, row * 0.06 + 9);
          let level = Math.max(0, drift * 0.65 + wisps * 0.6 - 0.58) * 2.4 * weight;
          level = clamp01(level + near * (0.25 + 0.35 * drift));
          if (level < 0.07) continue;
          const k = row * cols + col;
          // Settling: the edges find their characters first, the middle last.
          const order = clamp01((1 - weight) * 0.75 + hash(k, 5) * 0.25);
          let char = rampChar(level * 0.8);
          if (order > settled) {
            if (order > settled + 0.15) continue;
            char = noiseChar(k, frame);
          }
          if (char === " ") continue;
          const sparkCell = level > 0.35 && hash(k, Math.floor(t * 1.5)) > 0.9975;
          if (sparkCell) ctx.fillStyle = spark;
          ctx.globalAlpha = sparkCell ? 0.9 : 0.05 + 0.3 * level + 0.25 * near;
          ctx.fillText(char, col * FIELD_W, row * FIELD_H);
          if (sparkCell) ctx.fillStyle = ink;
        }
      }
    },
  });

  return (
    <div
      className="ascii-field"
      aria-hidden="true"
      ref={(element) => {
        // The field lets clicks through, so the pointer is followed on the start screen around it.
        const screen = element?.parentElement;
        if (!screen) return;
        const move = (event: PointerEvent) => {
          const box = element.getBoundingClientRect();
          pointer.current = {
            col: (event.clientX - box.left) / FIELD_W,
            row: (event.clientY - box.top) / FIELD_H,
            at: performance.now(),
          };
        };
        screen.addEventListener("pointermove", move);
        return () => screen.removeEventListener("pointermove", move);
      }}
    >
      <canvas ref={ref} />
    </div>
  );
}
