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
  .regex(/^(?:(?:mod|ctrl|alt|shift)\+){1,3}(?:[a-z0-9\\[\]]|enter|tab|arrow(?:left|right|up|down))$/)
  .refine((combo) => !/^shift\+[^+]+$/.test(combo), "Shift alone types characters; add Ctrl, Alt or mod.");

export const Preferences = z.object({
  version: z.literal(1),
  /** The app's own text; preferences saved before languages existed read as English. */
  language: z.enum(LANGUAGES).default("en"),
  theme: z.enum(["system", "light", "dark"]),
  textScale: z.number().min(TEXT_SCALE_MIN).max(TEXT_SCALE_MAX),
  density: z.enum(["comfortable", "compact"]),
  /** How wide conversations and documents run: about 62, 72 or 92 characters a line. */
  lineLength: z.enum(["narrow", "medium", "wide"]),
  accent: z.enum(ACCENTS),
  /** Preferences saved before palettes existed read as graphite. */
  palette: z.enum(PALETTES).default("graphite"),
  uiFont: z.enum(["geist", "system", "legible", "serif"]),
  codeFont: z.enum(["geist", "system"]),
  /** Replaces the keys of a command, by its id; a command not listed keeps its defaults. */
  shortcuts: z
    .record(z.string().regex(/^[a-z][a-z0-9-]{0,39}$/), KeyCombo)
    .refine((map) => Object.keys(map).length <= 40, "At most 40 shortcut overrides."),
});
export type Preferences = z.infer<typeof Preferences>;

export const DEFAULT_PREFERENCES: Preferences = {
  version: 1,
  language: "en",
  theme: "system",
  textScale: 1,
  density: "comfortable",
  lineLength: "medium",
  accent: "auto",
  palette: "bone",
  uiFont: "geist",
  codeFont: "geist",
  shortcuts: {},
};
