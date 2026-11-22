/**
 * Text for Telegram. cockpit sends plain text (no `parse_mode`), so nothing a model writes can break a
 * message's formatting or be refused as bad Markdown; only the length needs care.
 */
import { MESSAGE_LIMIT } from "./api.ts";

/**
 * Splits text into parts of at most `limit` UTF-16 units (Telegram's measure), preferring a paragraph
 * break, then a line break, then a space, and never cutting a surrogate pair in half.
 */
export function splitText(text: string, limit: number = MESSAGE_LIMIT): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = window.lastIndexOf("\n\n");
    if (cut < limit / 2) cut = window.lastIndexOf("\n");
    if (cut < limit / 2) cut = window.lastIndexOf(" ");
    if (cut < limit / 2) {
      cut = limit;
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut--;
    }
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  if (rest.length > 0 || parts.length === 0) parts.push(rest);
  return parts;
}

/** The start of a long text, cut at a word and marked, for notifications. */
export function excerpt(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.lastIndexOf(" ", max - 1);
  return `${trimmed.slice(0, cut > max / 2 ? cut : max - 1).trimEnd()}…`;
}
