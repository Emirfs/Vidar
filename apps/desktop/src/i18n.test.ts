/**
 * Every English text the code marks for translation (`t("…")`, `msg("…")`, `plural(n, "…", "…")`) has its
 * Turkish line in the catalog, with the same `{placeholders}`, and the catalog holds no line the code no
 * longer uses. Texts are found in the source, so they must be plain string literals.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TR } from "./i18n/tr.ts";
import { english, fill, setLanguage, t } from "./i18n.tsx";

const SRC = import.meta.dir;
const STRING = String.raw`"((?:\\.|[^"\\])*)"`;
const CALL = new RegExp(String.raw`(?<![\w.])(?:t|msg)\(\s*${STRING}`, "g");
const PLURAL = new RegExp(String.raw`(?<![\w.])plural\([^;]*?,\s*${STRING}\s*,\s*${STRING}`, "g");
const TEMPLATE = /(?<![\w.])(?:t|msg)\(\s*`/g;

function sources(): { file: string; text: string }[] {
  return (
    readdirSync(SRC)
      // i18n.tsx itself only shows `t` in its comments.
      .filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".test.ts") && name !== "i18n.tsx")
      .map((name) => ({ file: name, text: readFileSync(join(SRC, name), "utf8") }))
  );
}

const unquote = (literal: string): string => JSON.parse(`"${literal}"`);

function used(): Map<string, string> {
  const texts = new Map<string, string>();
  for (const { file, text } of sources()) {
    for (const match of text.matchAll(CALL)) texts.set(unquote(match[1] as string), file);
    for (const match of text.matchAll(PLURAL)) {
      texts.set(unquote(match[1] as string), file);
      texts.set(unquote(match[2] as string), file);
    }
  }
  return texts;
}

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string).sort();

test("every marked text has a Turkish line", () => {
  const missing = [...used()]
    .filter(([text]) => TR[text] === undefined)
    .map(([text, file]) => `${file}: ${text}`);
  expect(missing).toEqual([]);
});

test("translations keep the placeholders", () => {
  const wrong = Object.entries(TR)
    .filter(([en, tr]) => placeholders(en).join() !== placeholders(tr).join())
    .map(([en]) => en);
  expect(wrong).toEqual([]);
});

test("the catalog holds no unused line", () => {
  const texts = used();
  expect(Object.keys(TR).filter((en) => !texts.has(en))).toEqual([]);
});

test("marked texts are plain literals, not templates", () => {
  const templates = sources().flatMap(({ file, text }) => (TEMPLATE.test(text) ? [file] : []));
  expect(templates).toEqual([]);
});

test("placeholders fill by name", () => {
  expect(fill("{count} of {total}", { count: 2, total: 5 })).toBe("2 of 5");
  expect(fill("{missing} stays", {})).toBe("{missing} stays");
});

test("a shown text goes back to its English for search", () => {
  setLanguage("tr");
  try {
    const title = t("Open {label}", { label: t("Usage") });
    expect(title).toBe("Kullanım sayfasını aç");
    expect(english(title)).toBe("Open Usage");
    expect(english("Kullanım")).toBe("Usage");
    expect(english("a path/that is no text")).toBe("a path/that is no text");
  } finally {
    setLanguage("en");
  }
});
