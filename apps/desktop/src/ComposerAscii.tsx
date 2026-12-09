/**
 * The composer's weather (`asciiArt.ts`): faint fog in characters along the bottom and the right edge of
 * the box, away from the text. Typing sends a ripple out from the caret; sending sweeps a line of decoding
 * characters across the box; while the agent works, a slow light passes along the bottom. Drawn under the
 * box's content in the text colour, so it never covers what is typed. Decoration only.
 */
import { type RefObject, useEffect, useRef } from "react";
import { clamp01, fog, hash, noiseChar, rampChar, smoothstep, useAsciiCanvas } from "./asciiArt.ts";

const CELL_W = 6;
const CELL_H = 9;
/** Seconds a ripple lives, and how far it runs a second (cells). */
const RIPPLE_S = 1.1;
const RIPPLE_SPEED = 34;
const SWEEP_S = 0.9;
/** About how wide one typed character is, in CSS pixels, to place a ripple under the caret. */
const CHAR_PX = 7.6;

/** Seconds, on the clock ripples and sweeps are timed by. */
const now = () => performance.now() / 1000;

interface Ripple {
  col: number;
  row: number;
  born: number;
}

export function ComposerAscii({
  text,
  busy,
  sent,
  box,
}: {
  text: string;
  busy: boolean;
  /** Counts sends: each new value sweeps the box once. */
  sent: number;
  box: RefObject<HTMLTextAreaElement | null>;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const ripples = useRef<Ripple[]>([]);
  const sweep = useRef(Number.NEGATIVE_INFINITY);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const length = useRef(text.length);

  // Typing (the text grew) sends a ripple out from about where the caret is.
  useEffect(() => {
    const grew = text.length > length.current;
    length.current = text.length;
    const area = box.current;
    const canvas = ref.current;
    if (!grew || !area || !canvas) return;
    const before = text.slice(0, area.selectionStart ?? text.length);
    const line = before.slice(before.lastIndexOf("\n") + 1);
    const areaBox = area.getBoundingClientRect();
    const canvasBox = canvas.getBoundingClientRect();
    const width = Math.max(1, areaBox.width - 8);
    const x = areaBox.left - canvasBox.left + 4 + ((line.length * CHAR_PX) % width);
    const y = areaBox.top - canvasBox.top + Math.min(areaBox.height, 24) / 2;
    ripples.current.push({ col: x / CELL_W, row: y / CELL_H, born: now() });
    if (ripples.current.length > 12) ripples.current.shift();
  }, [text, box]);

  useEffect(() => {
    if (sent > 0) sweep.current = now();
  }, [sent]);

  useAsciiCanvas(ref, {
    cellW: CELL_W,
    cellH: CELL_H,
    fps: 8,
    lively: () => ripples.current.length > 0 || now() - sweep.current < SWEEP_S,
    busy: () => busyRef.current,
    paint: ({ ctx, cols, rows, ink, spark, still, t, frame }) => {
      const at = now();
      ripples.current = ripples.current.filter((r) => at - r.born < RIPPLE_S);
      const sweepAge = at - sweep.current;
      const sweepCol = sweepAge < SWEEP_S ? (sweepAge / SWEEP_S) * (cols + 12) - 6 : Number.NaN;
      // While the agent works, a soft light walks along the bottom, back and forth.
      const busyCol = busyRef.current && !still ? ((Math.sin(t * 0.9) + 1) / 2) * cols : Number.NaN;
      ctx.fillStyle = ink;
      for (let row = 0; row < rows; row++) {
        const ny = (row + 0.5) / rows;
        for (let col = 0; col < cols; col++) {
          const nx = (col + 0.5) / cols;
          // At rest the fog keeps to the bottom and the right edge, under the buttons, never under the text.
          const rest = Math.max(smoothstep(0.55, 1, ny) * 0.7, smoothstep(0.75, 1, nx) * 0.4 * ny);
          let boost = 0;
          let decoding = false;
          for (const r of ripples.current) {
            const age = at - r.born;
            const ring = Math.abs(Math.hypot(col - r.col, (row - r.row) * 1.6) - age * RIPPLE_SPEED);
            boost += Math.max(0, 1 - ring / 2.2) * (1 - age / RIPPLE_S) * 0.7;
          }
          if (!Number.isNaN(sweepCol)) {
            const d = sweepCol - col;
            if (d >= 0 && d < 7) {
              boost += (1 - d / 7) * 0.9;
              decoding = d < 2.5;
            }
          }
          if (!Number.isNaN(busyCol)) boost += Math.max(0, 1 - Math.abs(col - busyCol) / 10) * ny * 0.45;
          if (rest < 0.04 && boost < 0.04) continue;
          const drift = fog(col * 0.13 + t * 0.45, row * 0.4 - t * 0.12);
          const level = clamp01(Math.max(0, drift - 0.34) * 2.3 * rest + boost * (0.55 + 0.45 * drift));
          if (level < 0.08) continue;
          const k = row * cols + col;
          const char = decoding && hash(k, frame) > 0.4 ? noiseChar(k, frame) : rampChar(level * 0.85);
          if (char === " ") continue;
          const sparkCell = decoding && hash(k, 11) > 0.9;
          if (sparkCell) ctx.fillStyle = spark;
          ctx.globalAlpha = sparkCell ? 0.6 : Math.min(0.28, 0.04 + 0.26 * level);
          ctx.fillText(char, col * CELL_W, row * CELL_H);
          if (sparkCell) ctx.fillStyle = ink;
        }
      }
    },
  });

  return (
    <div className="composer-ascii" aria-hidden="true">
      <canvas ref={ref} />
    </div>
  );
}
