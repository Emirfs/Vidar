/**
 * Artifacts on the service side: the isolated documents that preview them, and the list behind the
 * Artifacts page. An artifact itself is an `artifact` run event stored with its conversation (chat rows or
 * run events); nothing here keeps it apart from that.
 *
 * A page an agent wrote may run scripts, so the app never shows it in its own document: the client hands
 * the page to `artifact_preview`, which keeps it in memory under a random token, and an iframe loads it
 * from `/artifacts/<token>`. The response is sandboxed by its own policy (an opaque origin, no network but
 * the script CDNs, no forms, no top navigation), so a page cannot read cockpit or send what it shows.
 */
import { ARTIFACT_CHARS, type ArtifactSummary, type RunEvent } from "@cockpit/protocol";

/** Previews kept at once; the oldest goes first. */
const MAX_PREVIEWS = 64;
/** Characters kept over all previews together. */
const MAX_PREVIEW_CHARS = 16_000_000;
export const ARTIFACT_PATH = "/artifacts/";
const TOKEN = /^[0-9a-f]{32}$/;

/** Script CDNs a page may load from, as Claude's artifacts allow. */
const SCRIPT_HOSTS = "https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com";

/** The policy of a preview document: scripts run in an opaque origin and reach nothing but the CDNs. */
export function previewCsp(frameAncestors: string): string {
  return [
    "sandbox allow-scripts allow-modals allow-downloads",
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' ${SCRIPT_HOSTS}`,
    `style-src 'unsafe-inline' ${SCRIPT_HOSTS} https://fonts.googleapis.com`,
    "font-src data: https://fonts.gstatic.com",
    "img-src data: blob:",
    "media-src data: blob:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");
}

export class ArtifactPreviews {
  readonly #pages = new Map<string, string>();
  #chars = 0;

  /** Keeps a page and returns the token of its address. */
  add(html: string): string {
    if (html.length > ARTIFACT_CHARS + 10_000) throw new Error("This artifact is too large to preview.");
    const token = crypto.randomUUID().replaceAll("-", "");
    this.#pages.set(token, html);
    this.#chars += html.length;
    for (const [old, page] of this.#pages) {
      if (this.#pages.size <= MAX_PREVIEWS && this.#chars <= MAX_PREVIEW_CHARS) break;
      this.#pages.delete(old);
      this.#chars -= page.length;
    }
    return token;
  }

  /**
   * The response for a preview address, or undefined when the path is not one. `frameAncestors` names
   * the pages that may show it: the app's own origins. `bridge`, when given, is the preview pane's bridge
   * script (ADR 0026, phase 4), put inline at the top of the page: the page stays sandboxed as always, and
   * the bridge talks to the pane from its opaque origin.
   */
  serve(pathname: string, frameAncestors: string, bridge?: string): Response | undefined {
    if (!pathname.startsWith(ARTIFACT_PATH)) return undefined;
    const token = pathname.slice(ARTIFACT_PATH.length);
    const page = TOKEN.test(token) ? this.#pages.get(token) : undefined;
    if (page === undefined)
      return new Response("This preview has expired. Open the artifact again.", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    const body = bridge === undefined ? page : inlineScript(page, bridge);
    return new Response(body, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": previewCsp(frameAncestors),
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "cross-origin-resource-policy": "cross-origin",
      },
    });
  }
}

/** Puts a script inline at the top of a page's `<head>` (or first, when it has none). */
export function inlineScript(page: string, script: string): string {
  // Nothing in the script may close its element early.
  const tag = `<script>${script.replaceAll("</", "<\\/")}</script>`;
  const head = /<head(\s[^>]*)?>/i.exec(page);
  if (head) return page.slice(0, head.index + head[0].length) + tag + page.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(page);
  if (doctype) return doctype[0] + tag + page.slice(doctype[0].length);
  return tag + page;
}

/** One stored `artifact` event and the conversation it belongs to. */
export interface StoredArtifact {
  source: "chat" | "run";
  conversationId: string;
  conversationTitle: string;
  ownerUserId: string;
  at: string;
  event: RunEvent;
}

const EXCERPT_CHARS = 240;

/** The latest version of each artifact, by conversation and id, newest first. */
export function summarizeArtifacts(stored: readonly StoredArtifact[]): ArtifactSummary[] {
  const latest = new Map<string, ArtifactSummary>();
  for (const item of stored) {
    const { event } = item;
    if (event.kind !== "artifact") continue;
    const key = `${item.source}:${item.conversationId}:${event.artifactId}`;
    const versions = (latest.get(key)?.versions ?? 0) + 1;
    latest.set(key, {
      artifactId: event.artifactId,
      title: event.title,
      type: event.type,
      ...(event.language === undefined ? {} : { language: event.language }),
      versions,
      conversation: { kind: item.source, id: item.conversationId, title: item.conversationTitle },
      updatedAt: item.at,
      excerpt: event.content.slice(0, EXCERPT_CHARS),
    });
  }
  return [...latest.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
