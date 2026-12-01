/**
 * The new conversation's opening picture: Vidar's fang V drawn in characters. On first paint the characters
 * settle out of noise from the middle outwards; afterwards fog drifts slowly around the mark and its densest
 * characters flicker. Everything is in the text colour of the theme (and a few sparks in the signal colour),
 * so it reads in light and dark. Decoration only: hidden from assistive technology, static when the user
 * asks for reduced motion, paused while the window is hidden.
 */
import { useEffect, useRef } from "react";
import { VIDAR_MARK_PATHS } from "./icons.tsx";

/** One character cell in CSS pixels; the font is sized to fill it. */
const CELL_W = 6;
const CELL_H = 9;
const ROWS = 20;
/** From empty to full. */
const RAMP = " .'`^,:;-~+=*ox#%@";
const NOISE_CHARS = "!<>-_\\/[]{}=+*^?#%@01";
const SETTLE_MS = 1300;
const IDLE_FPS = 10;

function hash(a: number, b: number): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in 0..1, two octaves: enough for fog. */
function fog(x: number, y: number): number {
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

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let cols = 0;
    let coverage: Float32Array = new Float32Array(0);
    let frame = 0;
    let lastPaint = 0;
    const start = performance.now();

    const layout = () => {
      const width = canvas.parentElement?.clientWidth ?? 560;
      cols = Math.max(24, Math.min(84, Math.floor(width / CELL_W)));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.style.width = `${cols * CELL_W}px`;
      canvas.style.height = `${ROWS * CELL_H}px`;
      canvas.width = cols * CELL_W * dpr;
      canvas.height = ROWS * CELL_H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      coverage = markCoverage(cols, ROWS);
    };

    const paint = (now: number) => {
      const t = (now - start) / 1000;
      const settled = still ? 1 : Math.min(1, (now - start) / SETTLE_MS);
      const style = getComputedStyle(canvas);
      const ink = style.color;
      const spark = style.getPropertyValue("--signal").trim() || ink;
      ctx.clearRect(0, 0, cols * CELL_W, ROWS * CELL_H);
      ctx.font = `${CELL_H - 1}px "Geist Mono Variable", ui-monospace, Consolas, monospace`;
      ctx.textBaseline = "top";
      const last = RAMP.length - 1;
      for (let row = 0; row < ROWS; row++)
        for (let col = 0; col < cols; col++) {
          const k = row * cols + col;
          const mark = coverage[k] ?? 0;
          const drift = fog(col * 0.11 + t * 0.35, row * 0.3 - t * 0.08);
          const mist = Math.max(0, drift - 0.5) * 0.9 * (0.4 + (0.6 * row) / ROWS);
          let level = Math.max(mark, mist * (1 - mark));
          if (!still && mark > 0.6 && settled === 1) level += (hash(k, frame) - 0.5) * 0.14;
          level = Math.min(1, Math.max(0, level));
          let char = RAMP[Math.round(level * last)] ?? " ";
          // Settling: cells near the middle find their character first.
          const dx = (col - cols / 2) / (cols / 2);
          const dy = (row - ROWS / 2) / (ROWS / 2);
          const order = Math.min(1, Math.hypot(dx, dy) * 0.7 + hash(k, 3) * 0.3);
          if (order > settled) {
            if (order > settled + 0.2 || level < 0.05) continue;
            char = NOISE_CHARS[Math.floor(hash(k, frame) * NOISE_CHARS.length)] ?? "?";
          }
          if (char === " ") continue;
          const sparkCell = mark > 0.35 && mark < 0.75 && hash(k, Math.floor(t * 2)) > 0.985;
          ctx.fillStyle = sparkCell ? spark : ink;
          ctx.globalAlpha = sparkCell ? 1 : mark > 0.05 ? 0.45 + 0.55 * level : 0.18 + 0.5 * level;
          ctx.fillText(char, col * CELL_W, row * CELL_H);
        }
      ctx.globalAlpha = 1;
    };

    let raf = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      const settling = now - start < SETTLE_MS;
      if (!settling && now - lastPaint < 1000 / IDLE_FPS) return;
      lastPaint = now;
      frame++;
      paint(now);
    };

    layout();
    if (still) paint(performance.now());
    else raf = requestAnimationFrame(loop);
    const resize = new ResizeObserver(() => {
      layout();
      if (still) paint(performance.now());
    });
    if (canvas.parentElement) resize.observe(canvas.parentElement);
    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
    };
  }, []);

  return (
    <div aria-hidden="true">
      <canvas ref={ref} className="ascii-intro" />
    </div>
  );
}
