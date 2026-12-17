/**
 * How one user wants the app to look and respond: language, theme, text size, density, reading width,
 * accent, typefaces and shortcut overrides. The service keeps them per user, so every window and device of that
 * user gets the same; they are plain choices from fixed lists, never CSS or scripts.
 */
import { z } from "zod";

/** auto: the palette's own accent. */
export const ACCENTS = ["auto", "blue", "green", "violet", "orange", "rose", "graphite"] as const;
/** The colours of every surface: Vidar's black and bone, neutral graphite, blue slate, true black, warm sand. */
export const PALETTES = ["bone", "graphite", "slate", "black", "sand"] as const;
/**
 * The glass look's colours (ADR 0046), dark only: each is a ground, three lights of a wallpaper behind the
 * panes and an accent. The colour values live in the desktop app (`apps/desktop/src/look.ts`).
 */
export const LOOK_PALETTES = ["night", "aurora", "sunset", "forest", "lavender", "graphite"] as const;
export const GLASS_MIN = 0.2;
export const BLUR_MAX = 60;
/** A place's id on the sidebar's rail (`home`, `crew`, `field` …); the desktop app lists them. */
export const RailPlaceId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

/**
 * The glass look (ADR 0046), applied in the dark theme: panes as tinted glass over a coloured wallpaper.
 * glass is how opaque a pane is (1 = solid); blur 0 turns the backdrop blur off, for a weak graphics card.
 */
export const Look = z.object({
  /**
   * The Crisp look (ADR 0046, amended 2026-12-17), in both themes: solid near-black or near-white panes split
   * by hairlines, one restrained accent, no wallpaper and no blur. Off, the dark theme wears `palette` as
   * glass and the light theme `Preferences.palette`. Looks saved before Crisp existed read as Crisp, the
   * new default.
   */
  crisp: z.boolean().default(true),
  palette: z.enum(LOOK_PALETTES),
  glass: z.number().min(GLASS_MIN).max(1),
  blur: z.number().int().min(0).max(BLUR_MAX),
  /** The coloured wallpaper behind the panes; off leaves the palette's flat ground. */
  wallpaper: z.boolean(),
  /** reader: the owner's bubbles on the right; spine: a line joins a turn's parts; console: monospace prompts. */
  chatStyle: z.enum(["reader", "spine", "console"]),
  /** How the agent's thinking shows in a conversation: folded, open, or not at all. */
  thinking: z.enum(["fold", "open", "hidden"]),
  /** full: icons and the chats; rail: icons only; none: hidden until shown again. */
  sidebar: z.enum(["full", "rail", "none"]),
  /** The pane and card corner radius in pixels. */
  corners: z.union([z.literal(6), z.literal(12), z.literal(18)]),
  /**
   * Places shown on (true) or taken off (false) the sidebar's rail, by id; a place not listed keeps the
   * app's default for it. A place off the rail still opens from Ctrl+K and links.
   */
  places: z
    .record(RailPlaceId, z.boolean())
    .refine((map) => Object.keys(map).length <= 40, "At most 40 rail places.")
    .default({}),
});
export type Look = z.infer<typeof Look>;

/** Crisp, solid and still: the glass options only matter once a glass palette is chosen. */
export const DEFAULT_LOOK: Look = {
  crisp: true,
  palette: "night",
  glass: 1,
  blur: 0,
  wallpaper: false,
  chatStyle: "reader",
  thinking: "fold",
  sidebar: "full",
  corners: 12,
  places: {},
};

/** The languages the app's own text comes in. */
export const LANGUAGES = ["en", "tr"] as const;
export type Language = (typeof LANGUAGES)[number];
export const TEXT_SCALE_MIN = 0.85;
export const TEXT_SCALE_MAX = 1.5;

/**
 * A key combo as `keys.tsx` writes it, with at least one modifier so an override never takes a key away
 * from typing: `mod+shift+d`, `alt+arrowleft`, `ctrl+tab`.
 */
export const KeyCombo = z
  .string()
  .regex(/^(?:(?:mod|ctrl|alt|shift)\+){1,3}(?:[a-z0-9\\[\].]|enter|tab|arrow(?:left|right|up|down))$/)
  .refine((combo) => !/^shift\+[^+]+$/.test(combo), "Shift alone types characters; add Ctrl, Alt or mod.");

export const Preferences = z.object({
  version: z.literal(1),
  /** The app's own text; preferences saved before languages existed read as English. */
  language: z.enum(LANGUAGES).default("en"),
  theme: z.enum(["system", "light", "dark"]),
  textScale: z.number().min(TEXT_SCALE_MIN).max(TEXT_SCALE_MAX),
  density: z.enum(["compact", "comfortable", "roomy"]),
  /** How wide conversations and documents run: about 62, 72 or 92 characters a line. */
  lineLength: z.enum(["narrow", "medium", "wide"]),
  accent: z.enum(ACCENTS),
  /** Preferences saved before palettes existed read as graphite. */
  palette: z.enum(PALETTES).default("graphite"),
  uiFont: z.enum(["geist", "system", "legible", "serif"]),
  codeFont: z.enum(["geist", "system"]),
  /** Preferences saved before the glass look existed read as its defaults. */
  look: Look.default(DEFAULT_LOOK),
  /** Replaces the keys of a command, by its id; a command not listed keeps its defaults. */
  shortcuts: z
    .record(z.string().regex(/^[a-z][a-z0-9-]{0,39}$/), KeyCombo)
    .refine((map) => Object.keys(map).length <= 40, "At most 40 shortcut overrides."),
});
export type Preferences = z.infer<typeof Preferences>;

export const DEFAULT_PREFERENCES: Preferences = {
  version: 1,
  language: "en",
  theme: "dark",
  textScale: 1,
  density: "comfortable",
  lineLength: "medium",
  accent: "auto",
  palette: "bone",
  uiFont: "geist",
  codeFont: "geist",
  look: DEFAULT_LOOK,
  shortcuts: {},
};
