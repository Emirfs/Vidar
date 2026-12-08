/**
 * The app's own text in the user's language (`Preferences.language`). English is the source: the code
 * writes `t("New chat")` and the English text is the key. Another language is a catalog from English text
 * to its translation (`i18n/tr.ts`); text missing from it shows in English, so nothing ever goes blank.
 * Placeholders are `{name}`: `t("{count} files skipped", { count })`.
 *
 * The language is module state, not a React context, so plain functions (formatters, labels) can call `t`
 * too. The shell remounts everything under it when the language changes (`LanguageScope` in `App.tsx`),
 * which re-renders every text at once.
 */
import type { Language } from "@vidar/protocol";
import { TR } from "./i18n/tr.ts";

const CATALOGS: Record<Language, Readonly<Record<string, string>>> = { en: {}, tr: TR };

/** BCP 47 tags for dates and numbers. */
const LOCALES: Record<Language, string> = { en: "en-GB", tr: "tr-TR" };

const STORAGE_KEY = "vidar.language";

function initial(): Language {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "tr") return saved;
  } catch {
    // Storage blocked: English until the service says otherwise.
  }
  return navigator.language?.toLowerCase().startsWith("tr") ? "tr" : "en";
}

let current: Language = typeof window === "undefined" ? "en" : initial();

export const language = (): Language => current;
export const locale = (): string => LOCALES[current];

/** Switches the language for every later `t`; remembered so the first paint after a restart matches. */
export function setLanguage(next: Language): void {
  current = next;
  if (typeof document !== "undefined") document.documentElement.lang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Not remembered; the service's preferences still carry it.
  }
}

/** Fills `{name}` placeholders; a placeholder without a value stays as written. */
export function fill(text: string, vars?: Readonly<Record<string, string | number>>): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    vars[name] === undefined ? whole : String(vars[name]),
  );
}

/** Marks English text for the catalog where it is defined; `t` translates it where it is shown. */
export const msg = (text: string): string => text;

/** Each language by its own name, as a language picker shows it. */
export const LANGUAGE_NAMES: Record<Language, string> = { en: "English", tr: "Türkçe" };

/** Texts already reported as missing from the catalog, once each. */
const missing = new Set<string>();

/**
 * The text in the current language. A text the catalog lacks shows in English and is reported once in the
 * console: the tester bot reads the console, so text shown through a variable (`t(kind)`) is caught too.
 */
export function t(text: string, vars?: Readonly<Record<string, string | number>>): string {
  const translated = CATALOGS[current][text];
  if (translated === undefined && current !== "en" && text.trim() !== "" && !missing.has(text)) {
    missing.add(text);
    console.warn(`Missing ${LANGUAGE_NAMES[current]} text: "${text}"`);
  }
  return fill(translated ?? text, vars);
}

/** A percentage as the language writes it: "45%" in English, "%45" in Turkish. */
export function percent(value: number): string {
  return current === "tr" ? `%${value}` : `${value}%`;
}

/** One of two texts by a count, each with `{count}` in it: `plural(n, "{count} file", "{count} files")`. */
export function plural(
  count: number,
  one: string,
  other: string,
  vars?: Readonly<Record<string, string | number>>,
): string {
  return t(count === 1 ? one : other, { count, ...vars });
}
