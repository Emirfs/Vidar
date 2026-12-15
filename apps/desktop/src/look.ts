/**
 * The glass look (ADR 0046): each palette's colours, and the look preference applied to <html> as data
 * attributes and CSS variables that `styles/look.css` maps to the app's tokens. Only the dark theme wears it.
 */
import type { Look } from "@vidar/protocol";
import { msg } from "./i18n.tsx";

type LookPalette = Look["palette"];

/** w1–w3 light the wallpaper, ground is under them, ink is text on the accent. */
export const LOOK_COLOURS: Record<
  LookPalette,
  { name: string; w1: string; w2: string; w3: string; ground: string; accent: string; ink: string }
> = {
  night: {
    name: msg("Night"),
    w1: "#1b2a5e",
    w2: "#3b1f5c",
    w3: "#0c3b4a",
    ground: "#07080d",
    accent: "#6b9bff",
    ink: "#ffffff",
  },
  aurora: {
    name: msg("Aurora"),
    w1: "#0d4f4c",
    w2: "#2e2a72",
    w3: "#123a66",
    ground: "#060a0d",
    accent: "#4fd1c5",
    ink: "#04201d",
  },
  sunset: {
    name: msg("Sunset"),
    w1: "#6a2338",
    w2: "#7a3e12",
    w3: "#2a1f4f",
    ground: "#0c0708",
    accent: "#ff9f6b",
    ink: "#2a1206",
  },
  forest: {
    name: msg("Forest"),
    w1: "#123b2a",
    w2: "#3a4a14",
    w3: "#0f2d3a",
    ground: "#060a08",
    accent: "#6fd49a",
    ink: "#062014",
  },
  lavender: {
    name: msg("Lavender"),
    w1: "#3a1f6b",
    w2: "#5b1f4f",
    w3: "#1b2550",
    ground: "#09070d",
    accent: "#b49cff",
    ink: "#1a0f33",
  },
  graphite: {
    name: msg("Graphite"),
    w1: "#26262c",
    w2: "#1d1d22",
    w3: "#2c2c33",
    ground: "#0a0a0b",
    accent: "#e4e4e7",
    ink: "#0a0a0b",
  },
};

/** Sets the look on <html>; the CSS keys on `data-look`, which is only set in the dark theme. */
export function applyLook(look: Look, theme: "light" | "dark"): void {
  const root = document.documentElement;
  const colours = LOOK_COLOURS[look.palette];
  if (theme === "dark") root.dataset.look = look.palette;
  else delete root.dataset.look;
  root.dataset.wallpaper = look.wallpaper ? "on" : "off";
  root.dataset.glass = look.glass >= 0.98 ? "solid" : "glass";
  root.dataset.blur = look.blur > 0 ? "on" : "off";
  root.dataset.chatStyle = look.chatStyle;
  root.dataset.thinking = look.thinking;
  root.dataset.sidebarMode = look.sidebar;
  const style = root.style;
  style.setProperty("--w1", colours.w1);
  style.setProperty("--w2", colours.w2);
  style.setProperty("--w3", colours.w3);
  style.setProperty("--look-ground", colours.ground);
  style.setProperty("--look-accent", colours.accent);
  style.setProperty("--look-ink", colours.ink);
  style.setProperty("--look-glass", String(look.glass));
  style.setProperty("--look-blur", `${look.blur}px`);
  style.setProperty("--pane-radius", `${look.corners}px`);
}
