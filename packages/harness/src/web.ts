/**
 * Read-only tools that reach the web: `web_search` (a query to a short list of results) and `fetch` (a
 * URL to readable text). Neither needs approval, so `fetch` refuses addresses on this machine or the local
 * network: a page the model read must not be able to steer it into the user's own services.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ToolError } from "./paths.ts";
import type { HarnessTool, ToolArgs } from "./tools.ts";

const TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const OUTPUT_CHARS = 50_000;
const ERROR_BODY_CHARS = 2000;
const MAX_REDIRECTS = 5;
const SEARCH_DEFAULT_RESULTS = 8;
const SEARCH_MAX_RESULTS = 20;
const SNIPPET_CHARS = 400;
/**
 * A reading shorter than this is suspect: a `<main>` that scripts fill in later, or page chrome markup
 * (`role="navigation"`) wrapped around the whole content. The next, looser reading is tried then.
 */
const MIN_READABLE_CHARS = 300;
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0";

const DUCKDUCKGO_URL = "https://html.duckduckgo.com/html/";
const BRAVE_URL = "https://api.search.brave.com/res/v1/web/search";

/** Where the tools send their requests. Tests point these at a local server. */
export interface WebOptions {
  duckDuckGoUrl?: string;
  braveUrl?: string;
  /** Read for `BRAVE_API_KEY` on every search, so a key set while the service runs is picked up. */
  env?: Record<string, string | undefined>;
  /** Lets `fetch` reach loopback and private addresses. Only for tests. */
  allowPrivateHosts?: boolean;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

// ---------------------------------------------------------------------------------------------------------
// Text helpers

/** Named entities for U+00A0..U+00FF in code point order (the HTML 4 Latin-1 set). */
const LATIN1_ENTITY_NAMES =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 " +
  "acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml " +
  "Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde " +
  "Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig " +
  "ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide " +
  "oslash ugrave uacute ucirc uuml yacute thorn yuml";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  trade: "™",
  euro: "€",
  rarr: "→",
  larr: "←",
  ...Object.fromEntries(
    LATIN1_ENTITY_NAMES.split(" ").map((name, index) => [name, String.fromCharCode(0xa0 + index)]),
  ),
};

/** HTML text and attribute values arrive raw from `HTMLRewriter`; this turns `&amp;` and `&#233;` into characters. */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return Object.hasOwn(NAMED_ENTITIES, name) ? (NAMED_ENTITIES[name] ?? match) : match;
  });
}

const collapse = (text: string): string => text.replace(/\s+/g, " ");

function stripTags(html: string): string {
  return collapse(decodeEntities(html.replace(/<[^>]*>/g, ""))).trim();
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit).trimEnd()}…`;
}

// ---------------------------------------------------------------------------------------------------------
// Network

function isPrivateIPv4(address: string): boolean {
  const [a = 0, b = 0] = address.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPrivateIPv4(address);
  if (family !== 6) return false;
  const lower = address.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped?.[1] !== undefined) return isPrivateIPv4(mapped[1]);
  return lower === "::" || lower === "::1" || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower);
}

/** Refuses URLs the tool must not reach: anything but http(s), and hosts on this machine or the local network. */
async function checkUrl(url: URL, allowPrivate: boolean): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ToolError(`Only http and https URLs can be fetched, not ${url.protocol.slice(0, -1)}.`);
  }
  if (allowPrivate) return;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const refuse = (): never => {
    throw new ToolError(
      `${url.host} is on this machine or the local network; fetch only reaches public sites. ` +
        "Use the shell tool (it asks the user) for local addresses.",
    );
  };
  if (host === "localhost" || host.endsWith(".localhost") || isPrivateAddress(host)) refuse();
  if (isIP(host) !== 0) return;
  // A public-looking name can still point at 127.0.0.1; check what it resolves to.
  const addresses = await lookup(host, { all: true }).catch(() => []);
  if (addresses.some((entry) => isPrivateAddress(entry.address))) refuse();
}

/** The run's signal plus a timeout, so a stuck server never holds the turn. */
function requestSignal(signal: AbortSignal): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
}

function describeFailure(error: unknown, signal: AbortSignal, what: string): ToolError {
  if (error instanceof ToolError) return error;
  if (signal.aborted) return new ToolError(`${what} was stopped.`);
  if (error instanceof Error && error.name === "TimeoutError") {
    return new ToolError(`${what} timed out after ${TIMEOUT_MS / 1000} seconds.`);
  }
  return new ToolError(`${what} failed: ${error instanceof Error ? error.message : String(error)}`);
}

/** Reads at most `limit` bytes of a body and drops the rest, so a huge download cannot fill memory. */
async function readCapped(
  response: Response,
  limit: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (response.body === null) return { bytes: new Uint8Array(), truncated: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > limit) {
      chunks.push(value.subarray(0, limit - size));
      size = limit;
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return { bytes, truncated };
}

function decodeBody(bytes: Uint8Array, contentType: string, isHtml: boolean): string {
  let charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType)?.[1];
  if (charset === undefined && isHtml) {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
    charset = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1];
  }
  // Bun's types name only a few encodings, but its TextDecoder takes every WHATWG label; unknown ones throw.
  const label = (charset ?? "utf-8") as ConstructorParameters<typeof TextDecoder>[0];
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

interface FetchedPage {
  url: string;
  status: number;
  statusText: string;
  contentType: string;
  bytes: Uint8Array;
  truncated: boolean;
}

/** GET with redirects followed by hand, so every hop passes the same URL checks as the first. */
async function getPage(start: URL, signal: AbortSignal, allowPrivate: boolean): Promise<FetchedPage> {
  let url = start;
  for (let hop = 0; ; hop++) {
    await checkUrl(url, allowPrivate);
    const response = await fetch(url, {
      redirect: "manual",
      signal,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5",
        "Accept-Language": "en-US,en;q=0.8",
      },
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      await response.body?.cancel().catch(() => undefined);
      if (hop === MAX_REDIRECTS)
        throw new ToolError(`${start.href} redirected more than ${MAX_REDIRECTS} times.`);
      url = new URL(location, url);
      continue;
    }
    const { bytes, truncated } = await readCapped(response, MAX_BODY_BYTES);
    return {
      url: url.href,
      status: response.status,
      statusText: response.statusText,
      contentType: response.headers.get("content-type") ?? "",
      bytes,
      truncated,
    };
  }
}

// ---------------------------------------------------------------------------------------------------------
// HTML to Markdown

/** Elements whose content is never part of the readable page. */
const SKIP_TAGS: Record<string, true> = {
  head: true,
  script: true,
  style: true,
  noscript: true,
  template: true,
  svg: true,
  math: true,
  canvas: true,
  iframe: true,
  object: true,
  embed: true,
  dialog: true,
  button: true,
  select: true,
  textarea: true,
};
/** Page chrome: skipped in every reading but the loosest. */
const CHROME_TAGS: Record<string, true> = { nav: true, aside: true };
/** More chrome, skipped only when the page has no `<main>` or `<article>` to narrow it down. */
const SKIP_UNSCOPED_TAGS: Record<string, true> = { header: true, footer: true };
const SKIP_ROLES: Record<string, true> = {
  navigation: true,
  banner: true,
  contentinfo: true,
  complementary: true,
  search: true,
  dialog: true,
};
const BLOCK_TAGS: Record<string, true> = {
  p: true,
  div: true,
  section: true,
  article: true,
  main: true,
  header: true,
  footer: true,
  blockquote: true,
  figure: true,
  figcaption: true,
  details: true,
  summary: true,
  address: true,
  form: true,
  fieldset: true,
  dl: true,
};

interface ListLevel {
  ordered: boolean;
  next: number;
}

interface TableState {
  row: number;
  cells: number;
  headerCells: number;
}

/**
 * Streams HTML through `HTMLRewriter` and writes Markdown: headings, paragraphs, lists, links, code blocks
 * and simple tables survive; scripts, styles, navigation and page chrome do not.
 */
class MarkdownWriter {
  out = "";
  title = "";
  private pending = "";
  private skipDepth = 0;
  private scopeDepth = 0;
  private titleDepth = 0;
  private preDepth = 0;
  private fenceOpen = -1;
  private cellDepth = 0;
  private readonly lists: ListLevel[] = [];
  private readonly tables: TableState[] = [];
  private readonly links: { start: number; href: string }[] = [];
  private linkEnd = -1;

  constructor(
    private readonly base: string,
    private readonly scope: "main" | "article" | undefined,
    private readonly skipChrome: boolean,
  ) {}

  private get visible(): boolean {
    return this.skipDepth === 0 && (this.scope === undefined || this.scopeDepth > 0);
  }

  text(chunk: string, last: boolean): void {
    this.pending += chunk;
    if (last) this.flush();
  }

  private flush(): void {
    const raw = this.pending;
    this.pending = "";
    if (raw === "") return;
    if (this.titleDepth > 0) {
      this.title += decodeEntities(raw);
      return;
    }
    if (!this.visible) return;
    let text = decodeEntities(raw);
    if (this.preDepth > 0) {
      // The newline right after <pre> is not content.
      if (this.out.length === this.fenceOpen) text = text.replace(/^\r?\n/, "");
      this.out += text;
      return;
    }
    text = collapse(text);
    if (text.startsWith(" ") && (this.out === "" || /[\s[(]$/.test(this.out))) text = text.slice(1);
    this.out += text;
  }

  private trimTrailingSpaces(): void {
    this.out = this.out.replace(/[ \t]+$/, "");
  }

  /** A paragraph break (`blank`) or a line break; inside lists and table cells breaks shrink to fit. */
  private brk(blank: boolean): void {
    if (this.preDepth > 0) return;
    if (this.cellDepth > 0) {
      if (this.out !== "" && !this.out.endsWith(" ")) this.out += " ";
      return;
    }
    this.trimTrailingSpaces();
    if (this.out === "") return;
    const want = blank && this.lists.length === 0 ? "\n\n" : "\n";
    if (this.out.endsWith(want)) return;
    this.out += this.out.endsWith("\n") ? want.slice(1) : want;
  }

  element(element: HTMLRewriterTypes.Element): void {
    this.flush();
    const closers: (() => void)[] = [];
    this.open(element, closers);
    if (closers.length > 0 && element.canHaveContent && !element.selfClosing) {
      // lol-html keeps one end-tag handler per element, so every closer runs from this one, innermost first.
      element.onEndTag(() => {
        this.flush();
        for (let index = closers.length - 1; index >= 0; index--) closers[index]?.();
      });
    }
  }

  /** Writes what an opening tag means; `closers` collects what its end tag must undo or write. */
  private open(element: HTMLRewriterTypes.Element, closers: (() => void)[]): void {
    const tag = element.tagName.toLowerCase();
    const contained = element.canHaveContent && !element.selfClosing;

    if (tag === "title" && this.titleDepth === 0 && this.title === "" && contained) {
      this.titleDepth++;
      closers.push(() => this.titleDepth--);
      return;
    }
    if (tag === this.scope && contained) {
      this.scopeDepth++;
      closers.push(() => {
        this.scopeDepth--;
        this.brk(true);
      });
    }
    const role = element.getAttribute("role") ?? "";
    const chrome =
      CHROME_TAGS[tag] === true ||
      SKIP_ROLES[role] === true ||
      element.getAttribute("aria-hidden") === "true" ||
      (this.scope === undefined && SKIP_UNSCOPED_TAGS[tag] === true);
    if (
      (SKIP_TAGS[tag] === true || element.hasAttribute("hidden") || (this.skipChrome && chrome)) &&
      tag !== "body" &&
      tag !== "html"
    ) {
      if (contained) {
        this.skipDepth++;
        closers.push(() => this.skipDepth--);
      }
      return;
    }
    if (!this.visible) return;

    const end = (handler: () => void): void => {
      closers.push(() => {
        if (this.visible) handler();
      });
    };

    if (/^h[1-6]$/.test(tag)) {
      this.brk(true);
      this.out += `${"#".repeat(Number(tag[1]))} `;
      end(() => this.brk(true));
      return;
    }
    if (BLOCK_TAGS[tag] === true) {
      this.brk(true);
      end(() => this.brk(true));
      return;
    }
    switch (tag) {
      case "br":
        if (this.preDepth > 0) this.out += "\n";
        else this.brk(false);
        return;
      case "hr":
        this.brk(true);
        this.out += "---";
        this.brk(true);
        return;
      case "ul":
      case "ol":
        if (this.lists.length === 0) this.brk(true);
        this.lists.push({ ordered: tag === "ol", next: Number(element.getAttribute("start") ?? 1) || 1 });
        end(() => {
          this.lists.pop();
          this.brk(this.lists.length === 0);
        });
        return;
      case "li": {
        this.brk(false);
        const level = this.lists.at(-1);
        const indent = "  ".repeat(Math.max(0, this.lists.length - 1));
        this.out += `${indent}${level?.ordered ? `${level.next++}.` : "-"} `;
        end(() => this.brk(false));
        return;
      }
      case "dt":
      case "dd":
        this.brk(false);
        end(() => this.brk(false));
        return;
      case "pre": {
        this.brk(true);
        const language = /(?:lang|language)-([\w+#-]+)/.exec(element.getAttribute("class") ?? "")?.[1] ?? "";
        this.out += `\`\`\`${language}\n`;
        this.preDepth++;
        this.fenceOpen = this.out.length;
        end(() => {
          this.preDepth--;
          if (!this.out.endsWith("\n")) this.out += "\n";
          this.out += "```";
          this.brk(true);
        });
        return;
      }
      case "code": {
        if (this.preDepth > 0) {
          const language = /(?:lang|language)-([\w+#-]+)/.exec(element.getAttribute("class") ?? "")?.[1];
          // `<pre><code class="language-ts">`: the language sits on the inner element.
          if (language !== undefined && this.out.length === this.fenceOpen && this.out.endsWith("```\n")) {
            this.out = `${this.out.slice(0, -1)}${language}\n`;
            this.fenceOpen = this.out.length;
          }
          return;
        }
        this.out += "`";
        end(() => {
          this.out += "`";
        });
        return;
      }
      case "a": {
        const href = decodeEntities(element.getAttribute("href") ?? "").trim();
        if (this.preDepth > 0 || href === "" || /^javascript:/i.test(href)) return;
        // In-page anchors keep their text but lose the link; heading permalinks ("#", "¶") vanish.
        let target = "";
        if (!href.startsWith("#")) {
          try {
            target = new URL(href, this.base).href;
          } catch {
            return;
          }
        }
        // Links written back to back in the HTML (tag lists) would otherwise run together.
        if (this.out.length > 0 && this.out.length === this.linkEnd) this.out += " ";
        this.links.push({ start: this.out.length, href: target });
        this.out += "[";
        end(() => {
          const link = this.links.pop();
          if (link === undefined) return;
          const label = collapse(this.out.slice(link.start + 1)).trim();
          const before = this.out.slice(0, link.start);
          if (label === "" || /^[#¶§🔗]$/u.test(label)) this.out = before;
          else this.out = link.href === "" ? `${before}${label}` : `${before}[${label}](${link.href})`;
          this.linkEnd = this.out.length;
        });
        return;
      }
      case "table":
        this.brk(true);
        this.tables.push({ row: 0, cells: 0, headerCells: 0 });
        end(() => {
          this.tables.pop();
          this.brk(true);
        });
        return;
      case "tr": {
        const table = this.tables.at(-1);
        if (table === undefined) return;
        this.brk(false);
        table.cells = 0;
        table.headerCells = 0;
        this.out += "|";
        end(() => {
          if (table.row === 0 && table.headerCells > 0) this.out += `\n|${" --- |".repeat(table.cells)}`;
          table.row++;
          this.brk(false);
        });
        return;
      }
      case "td":
      case "th": {
        const table = this.tables.at(-1);
        if (table === undefined) return;
        table.cells++;
        if (tag === "th") table.headerCells++;
        this.out += " ";
        this.cellDepth++;
        end(() => {
          this.cellDepth--;
          this.trimTrailingSpaces();
          this.out += " |";
        });
        return;
      }
    }
  }

  finish(): string {
    this.flush();
    const lines: string[] = [];
    let inFence = false;
    let blank = 0;
    for (const line of this.out.split("\n")) {
      if (line.startsWith("```")) inFence = !inFence;
      if (inFence) {
        lines.push(line);
        blank = 0;
        continue;
      }
      const trimmed = line.trimEnd();
      blank = trimmed === "" ? blank + 1 : 0;
      if (blank <= 1) lines.push(trimmed);
    }
    return lines.join("\n").trim();
  }
}

async function convert(
  html: string,
  base: string,
  scope: "main" | "article" | undefined,
  skipChrome: boolean,
): Promise<{ title: string; markdown: string }> {
  const writer = new MarkdownWriter(base, scope, skipChrome);
  await new HTMLRewriter()
    .on("*", { element: (element) => writer.element(element) })
    .onDocument({ text: (chunk) => writer.text(chunk.text, chunk.lastInTextNode) })
    .transform(new Response(html))
    .text();
  return { title: collapse(writer.title).trim(), markdown: writer.finish() };
}

/**
 * The readable part of a page as Markdown, plus its `<title>`. Links are made absolute against `base`.
 * Tries the strictest reading first (only `<main>`/`<article>`, no chrome), then looser ones, and keeps the
 * first that is long enough; when none is, the first that has any text.
 */
export async function htmlToMarkdown(
  html: string,
  base: string,
): Promise<{ title: string; markdown: string }> {
  const scope = /<main[\s>]/i.test(html) ? "main" : /<article[\s>]/i.test(html) ? "article" : undefined;
  const readings: ["main" | "article" | undefined, boolean][] = [
    [undefined, true],
    [undefined, false],
  ];
  if (scope !== undefined) readings.unshift([scope, true]);
  let fallback: { title: string; markdown: string } | undefined;
  for (const [readingScope, skipChrome] of readings) {
    const reading = await convert(html, base, readingScope, skipChrome);
    if (reading.markdown.length >= MIN_READABLE_CHARS) return reading;
    if (fallback === undefined || fallback.markdown === "") fallback = reading;
  }
  return fallback ?? { title: "", markdown: "" };
}

// ---------------------------------------------------------------------------------------------------------
// Search

/** DuckDuckGo wraps result links in a redirect (`//duckduckgo.com/l/?uddg=<target>`); this unwraps it. */
function unwrapDuckDuckGoLink(href: string): string | undefined {
  let url: URL;
  try {
    url = new URL(href, "https://duckduckgo.com/");
  } catch {
    return undefined;
  }
  if (url.hostname.endsWith("duckduckgo.com")) {
    const target = url.searchParams.get("uddg");
    if (target === null) return undefined; // ads go through /y.js and carry no target
    return target;
  }
  return url.href;
}

/** Results from DuckDuckGo's HTML page, ads left out. */
export async function parseDuckDuckGo(html: string): Promise<SearchResult[]> {
  const found: { title: string; href: string; snippet: string; ad: boolean }[] = [];
  const current = () => found.at(-1);
  await new HTMLRewriter()
    .on(".result", {
      element(element) {
        const classes = (element.getAttribute("class") ?? "").split(/\s+/);
        found.push({ title: "", href: "", snippet: "", ad: classes.includes("result--ad") });
      },
    })
    .on(".result__a", {
      element(element) {
        const result = current();
        if (result !== undefined && result.href === "")
          result.href = decodeEntities(element.getAttribute("href") ?? "");
      },
      text(chunk) {
        const result = current();
        if (result !== undefined) result.title += chunk.text;
      },
    })
    .on(".result__snippet", {
      text(chunk) {
        const result = current();
        if (result !== undefined) result.snippet += chunk.text;
      },
    })
    .transform(new Response(html))
    .text();
  const results: SearchResult[] = [];
  for (const entry of found) {
    if (entry.ad) continue;
    const url = unwrapDuckDuckGoLink(entry.href);
    const title = collapse(decodeEntities(entry.title)).trim();
    if (url === undefined || title === "") continue;
    results.push({
      title,
      url,
      snippet: clip(collapse(decodeEntities(entry.snippet)).trim(), SNIPPET_CHARS),
    });
  }
  return results;
}

async function searchDuckDuckGo(
  query: string,
  endpoint: string,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  const response = await fetch(url, {
    signal,
    headers: { "User-Agent": USER_AGENT, Accept: "text/html", "Accept-Language": "en-US,en;q=0.8" },
  });
  const html = await response.text();
  if (!response.ok) throw new ToolError(`DuckDuckGo answered HTTP ${response.status}.`);
  const results = await parseDuckDuckGo(html);
  // DuckDuckGo shows a challenge page instead of results when it thinks the caller is a bot.
  if (results.length === 0 && /anomaly|captcha|challenge/i.test(html)) {
    throw new ToolError(
      "DuckDuckGo refused the search with a bot check. Try again in a minute, or set BRAVE_API_KEY for the Brave Search API.",
    );
  }
  return results;
}

async function searchBrave(
  query: string,
  count: number,
  key: string,
  endpoint: string,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(count));
  const response = await fetch(url, {
    signal,
    headers: { Accept: "application/json", "X-Subscription-Token": key },
  });
  if (!response.ok) {
    const detail = clip(collapse(await response.text().catch(() => "")), 300);
    throw new ToolError(`The Brave Search API answered HTTP ${response.status}. ${detail}`.trim());
  }
  const body = (await response.json()) as {
    web?: { results?: { title?: string; url?: string; description?: string }[] };
  };
  return (body.web?.results ?? []).flatMap((item) =>
    typeof item.url === "string"
      ? [
          {
            title: stripTags(item.title ?? item.url),
            url: item.url,
            snippet: clip(stripTags(item.description ?? ""), SNIPPET_CHARS),
          },
        ]
      : [],
  );
}

function formatResults(results: SearchResult[]): string {
  return results
    .map((result, index) => {
      const lines = [`${index + 1}. ${result.title}`, `   ${result.url}`];
      if (result.snippet !== "") lines.push(`   ${result.snippet}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

// ---------------------------------------------------------------------------------------------------------
// Tools

function optionalInteger(args: ToolArgs, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function webSearchTool(options: WebOptions): HarnessTool {
  return {
    definition: {
      name: "web_search",
      description:
        "Search the web. Returns the top results with title, URL and a snippet. Use fetch to read a result. " +
        "Uses the Brave Search API when BRAVE_API_KEY is set, DuckDuckGo otherwise.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 1, description: "What to search for." },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: SEARCH_MAX_RESULTS,
            description: `How many results to return. Default: ${SEARCH_DEFAULT_RESULTS}.`,
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
    needsApproval: false,
    async prepare(args, { signal }) {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (query === "") throw new ToolError("query is empty.");
      const limit = Math.min(optionalInteger(args, "limit") ?? SEARCH_DEFAULT_RESULTS, SEARCH_MAX_RESULTS);
      return {
        summary: query,
        async run() {
          const env = options.env ?? process.env;
          const key = env.BRAVE_API_KEY?.trim();
          const source = key ? "Brave Search" : "DuckDuckGo";
          const requestAbort = requestSignal(signal);
          let results: SearchResult[];
          try {
            results = key
              ? await searchBrave(query, limit, key, options.braveUrl ?? BRAVE_URL, requestAbort)
              : await searchDuckDuckGo(query, options.duckDuckGoUrl ?? DUCKDUCKGO_URL, requestAbort);
          } catch (error) {
            throw describeFailure(error, signal, `The ${source} search`);
          }
          if (results.length === 0) return { ok: true, output: `${source} found nothing for "${query}".` };
          return { ok: true, output: formatResults(results.slice(0, limit)) };
        },
      };
    },
  };
}

const JSON_TYPE = /^application\/(?:[\w.-]+\+)?json\b/i;
const HTML_TYPE = /^(?:text\/html|application\/xhtml\+xml)\b/i;
const TEXT_TYPE =
  /^(?:text\/|application\/(?:[\w.-]+\+)?(?:xml|javascript|ecmascript|x-sh|x-yaml|yaml|toml|x-www-form-urlencoded)\b)/i;

/** The page as the model should read it: Markdown for HTML, indented JSON, any other text as it is. */
async function readable(page: FetchedPage, raw: boolean): Promise<{ title: string; text: string }> {
  const type = page.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const html =
    HTML_TYPE.test(type) ||
    (type === "" &&
      /^\s*<(?:!doctype html|html)/i.test(new TextDecoder().decode(page.bytes.subarray(0, 256))));
  const json = JSON_TYPE.test(type);
  if (!html && !json && type !== "" && !TEXT_TYPE.test(type)) {
    throw new ToolError(`${page.url} is ${type}, not text; fetch reads web pages, JSON and plain text.`);
  }
  const body = decodeBody(page.bytes, page.contentType, html);
  if (raw) return { title: "", text: body };
  if (html) {
    const { title, markdown } = await htmlToMarkdown(body, page.url);
    return { title, text: markdown };
  }
  if (json) {
    try {
      return { title: "", text: JSON.stringify(JSON.parse(body), null, 2) };
    } catch {
      return { title: "", text: body };
    }
  }
  return { title: "", text: body };
}

function fetchTool(options: WebOptions): HarnessTool {
  return {
    definition: {
      name: "fetch",
      description:
        "Read a web page or file by URL (http or https). HTML comes back as Markdown of the main content " +
        "(headings, links, code blocks; no scripts or navigation), JSON indented, other text as it is. " +
        `Shows up to ${OUTPUT_CHARS} characters; use offset for more. Cannot reach this machine or the local network.`,
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", minLength: 1, description: "The http(s) URL to read." },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Character to start at, for long pages. Default: 0.",
          },
          raw: { type: "boolean", description: "Return the body unconverted (e.g. HTML source)." },
        },
        required: ["url"],
        additionalProperties: false,
      },
    },
    needsApproval: false,
    async prepare(args, { signal }) {
      const input = typeof args.url === "string" ? args.url.trim() : "";
      let url: URL;
      try {
        url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
      } catch {
        throw new ToolError(`"${input}" is not a valid URL.`);
      }
      await checkUrl(url, options.allowPrivateHosts === true);
      const offset = optionalInteger(args, "offset") ?? 0;
      const raw = args.raw === true;
      return {
        summary: url.href,
        async run() {
          let page: FetchedPage;
          let content: { title: string; text: string };
          try {
            page = await getPage(url, requestSignal(signal), options.allowPrivateHosts === true);
            content = await readable(page, raw);
          } catch (error) {
            throw describeFailure(error, signal, `Fetching ${url.href}`);
          }
          if (page.status < 200 || page.status >= 300) {
            const detail = clip(content.text.trim(), ERROR_BODY_CHARS);
            return {
              ok: false,
              output:
                `${page.url} answered HTTP ${page.status} ${page.statusText}`.trim() +
                (detail ? `\n\n${detail}` : ""),
            };
          }
          const header = [`URL: ${page.url}`];
          if (content.title !== "") header.push(`Title: ${content.title}`);
          const text = content.text;
          if (text.trim() === "")
            return { ok: true, output: `${header.join("\n")}\n\n[The page has no readable text.]` };
          if (offset >= text.length) {
            throw new ToolError(`The page has ${text.length} characters; offset ${offset} is past the end.`);
          }
          const end = Math.min(text.length, offset + OUTPUT_CHARS);
          const parts = [header.join("\n"), text.slice(offset, end)];
          if (end < text.length || offset > 0) {
            const more = end < text.length ? ` Fetch again with offset=${end} for more.` : "";
            parts.push(`[Characters ${offset}-${end} of ${text.length}.${more}]`);
          }
          if (page.truncated) parts.push(`[The download stopped at ${MAX_BODY_BYTES} bytes.]`);
          return { ok: true, output: parts.join("\n\n") };
        },
      };
    },
  };
}

/** `web_search` and `fetch`, in that order. */
export function webTools(options: WebOptions = {}): HarnessTool[] {
  return [webSearchTool(options), fetchTool(options)];
}
