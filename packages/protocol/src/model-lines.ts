/**
 * Model lines: which of a provider's models is the newest version of the same thing. Nothing but a model's
 * id says what replaced what, so only what the id shows is read. "claude-opus-5-5" is version 5.5 of the
 * line "claude-opus", "gpt-5.4-mini" is 5.4 of "gpt-mini", "o3" is 3 of "o": a number between dashes, or one
 * after a single letter, is the version, and the rest of the id is the line. A date ("-20251101",
 * "-2024-05-13", "-04-2026") or a serial ("-001") marks a snapshot of its version, and "preview" a preview of
 * it. An id with no number is a line of its own, so a model this cannot read is never left out.
 *
 * A line's older versions are superseded by its newest: the app's model lists leave them out
 * (`currentModels`), and a start with no model named, or with a remembered one, takes the newest
 * (`newestModel`).
 */

interface ModelLine {
  /** The provider and what is left of the id without its version: "anthropic/claude-opus". */
  line: string;
  version: readonly number[];
  preview: boolean;
  /** The snapshot's date or serial as one number; 0 for the model's own name. */
  snapshot: number;
}

const NUMBER = /^\d+(\.\d+)*$/;
const LETTER_NUMBER = /^([a-z])(\d+(?:\.\d+)*)$/i;
const DAY = /^(19|20)\d{6}$/;
const YEAR = /^20\d{2}$/;
const TWO_DIGITS = /^\d{2}$/;
const SERIAL = /^0\d{2,}$/;

function lineOf(ref: string): ModelLine {
  const slash = ref.indexOf("/");
  const provider = ref.slice(0, slash);
  const rest = ref.slice(slash + 1);
  // A relay's variant of a model ("…:batch", a local model's "…:8b") is another line.
  const colon = rest.indexOf(":");
  const tokens = (colon < 0 ? rest : rest.slice(0, colon)).split("-");
  const words: string[] = [];
  const version: number[] = [];
  let preview = false;
  let snapshot = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    const next = tokens[i + 1] ?? "";
    const lettered = LETTER_NUMBER.exec(token);
    if (DAY.test(token) || SERIAL.test(token)) snapshot = Number(token);
    else if (YEAR.test(token) && TWO_DIGITS.test(next) && TWO_DIGITS.test(tokens[i + 2] ?? "")) {
      snapshot = Number(`${token}${next}${tokens[i + 2]}`);
      i += 2;
    } else if (TWO_DIGITS.test(token) && YEAR.test(next)) {
      snapshot = Number(`${next}${token}00`);
      i += 1;
    } else if (token === "preview") preview = true;
    else if (NUMBER.test(token)) version.push(...token.split(".").map(Number));
    else if (lettered) {
      words.push(lettered[1] ?? "");
      version.push(...(lettered[2] ?? "").split(".").map(Number));
    } else words.push(token);
  }
  return {
    line: `${provider}/${words.join("-")}${colon < 0 ? "" : rest.slice(colon)}`,
    version,
    preview,
    snapshot,
  };
}

/** Above zero when `a` is newer than `b` of the same line: a higher version, then the model before its preview, then its own name before a snapshot, then the later snapshot. */
function newer(a: ModelLine, b: ModelLine): number {
  for (let i = 0; i < Math.max(a.version.length, b.version.length); i++) {
    const difference = (a.version[i] ?? 0) - (b.version[i] ?? 0);
    if (difference !== 0) return difference;
  }
  if (a.preview !== b.preview) return a.preview ? -1 : 1;
  if (a.snapshot === b.snapshot) return 0;
  if (a.snapshot === 0 || b.snapshot === 0) return a.snapshot === 0 ? 1 : -1;
  return a.snapshot - b.snapshot;
}

/** The newest of each line among `models`, by line. */
function newestByLine(models: readonly { ref: string }[]): Map<string, { ref: string; at: ModelLine }> {
  const newest = new Map<string, { ref: string; at: ModelLine }>();
  for (const { ref } of models) {
    const at = lineOf(ref);
    const best = newest.get(at.line);
    if (!best || newer(at, best.at) > 0) newest.set(at.line, { ref, at });
  }
  return newest;
}

/**
 * The models to offer: each line's newest version, in the order given. `keep` (the model chosen now) stays
 * listed whatever it is, so a choice made before a newer version came is still shown as what it is.
 */
export function currentModels<T extends { ref: string }>(models: readonly T[], keep?: string): T[] {
  const newest = newestByLine(models);
  return models.filter((model) => {
    if (model.ref === keep) return true;
    const at = lineOf(model.ref);
    const best = newest.get(at.line);
    return !best || newer(best.at, at) <= 0;
  });
}

/**
 * The newest version of `ref`'s line among `models`: `ref` itself while nothing newer is offered, undefined
 * when `models` has nothing of its line (its provider's accounts are gone).
 */
export function newestModel(models: readonly { ref: string }[], ref: string): string | undefined {
  const at = lineOf(ref);
  const best = newestByLine(models).get(at.line);
  if (!best) return undefined;
  return models.some((model) => model.ref === ref) && newer(best.at, at) <= 0 ? ref : best.ref;
}
