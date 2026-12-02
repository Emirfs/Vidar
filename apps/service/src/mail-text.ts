/**
 * Mail text both providers share (ADR 0033): HTML bodies turned into plain text for the agent, and the
 * RFC 5322 messages Vidar writes as drafts (nodemailer's composer), replies threaded with In-Reply-To and
 * References.
 */
import MailComposer from "nodemailer/lib/mail-composer";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  euro: "€",
  zwnj: "",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X"))
      return safeChar(Number.parseInt(name.slice(2), 16), match);
    if (name.startsWith("#")) return safeChar(Number.parseInt(name.slice(1), 10), match);
    return ENTITIES[name.toLowerCase()] ?? match;
  });
}

function safeChar(code: number, fallback: string): string {
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}

/**
 * Plain text of an HTML body: scripts, styles and comments dropped, blocks on their own lines, links as
 * `text (address)`, entities decoded, blank lines squeezed. Good enough to read and summarise a message.
 */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(
      /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi,
      (_, href: string, inner: string) => {
        const label = inner.replace(/<[^>]+>/g, "").trim();
        return href.startsWith("mailto:") || label === "" || label === href
          ? label || href
          : `${label} (${href})`;
      },
    )
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|tr|h[1-6]|li|ul|ol|table|blockquote|section|article|header|footer)\s*>/gi, "\n")
    .replace(/<(p|div|tr|h[1-6]|table|blockquote)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, "\t")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .replace(/[ \t\u00a0]+\n/g, "\n")
    .replace(/[ \u00a0]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** What a draft says; a reply carries the original's Message-ID and References. */
export interface ComposeInput {
  from: string;
  to: string;
  cc?: string;
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string;
}

/** The draft as an RFC 5322 message. */
export async function composeRaw(input: ComposeInput): Promise<Buffer> {
  const composer = new MailComposer({
    from: input.from,
    to: input.to,
    ...(input.cc ? { cc: input.cc } : {}),
    subject: input.subject,
    text: input.text,
    ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
    ...(input.references ? { references: input.references } : {}),
  });
  return composer.compile().build();
}

/** "Re: subject" once, however many replies came before. */
export function replySubject(subject: string): string {
  return /^\s*re\s*:/i.test(subject) ? subject : `Re: ${subject}`;
}

/** The References header of a reply: the original's, then the original itself. */
export function replyReferences(
  references: string | undefined,
  messageId: string | undefined,
): string | undefined {
  const ids = [...(references ?? "").split(/\s+/), messageId ?? ""].filter((id) => id !== "");
  return ids.length > 0 ? [...new Set(ids)].join(" ") : undefined;
}
