/**
 * The preview proxy (ADR 0026). The preview pane shows a web interface being worked on (a dev server, any
 * address) through a loopback server of the service's, one per previewed origin. It forwards everything to
 * that origin as it is (requests, redirects, WebSocket upgrades with their sub-protocol, so hot reload keeps
 * working) and adds the bridge (`ui-bridge.ts`) to every HTML page, which lets the pane reach inside it.
 *
 * A path prefix on the service's own port was not taken: dev servers use absolute paths (`/@vite/client`,
 * `/_next/…`) that a prefix breaks. The proxy drops the upstream's frame and script policies, which would
 * stop the frame and the bridge, and names the app's origins as the only pages that may frame it.
 */
import type { Server, ServerWebSocket } from "bun";
import { bridgeScript } from "./ui-bridge.ts";

export const BRIDGE_PATH = "/__cockpit/bridge.js";
const BRIDGE_TAG = `<script src="${BRIDGE_PATH}"></script>`;

/** Response headers that would stop the frame or the bridge, or no longer describe the body. */
const DROPPED = [
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
  "strict-transport-security",
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
];
/** Request headers that belong to the hop to the proxy, not to the upstream. */
const HOP = ["host", "connection", "keep-alive", "upgrade", "proxy-connection", "te", "trailer"];

interface Socket {
  target: string;
  protocols: string[];
  upstream?: WebSocket;
  queue: (string | Buffer)[];
}

interface Proxy {
  upstream: string;
  origin: string;
  server: Server<Socket>;
}

/** Puts the bridge at the top of `<head>`, before the page's own scripts; a page without one gets it first. */
export function injectBridge(html: string): string {
  if (html.includes(BRIDGE_TAG)) return html;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head)
    return html.slice(0, head.index + head[0].length) + BRIDGE_TAG + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return doctype[0] + BRIDGE_TAG + html.slice(doctype[0].length);
  return BRIDGE_TAG + html;
}

/** A cookie the upstream set, as the proxy's plain-HTTP loopback origin can keep it. */
export function localCookie(cookie: string): string {
  return cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => !/^(domain|secure|partitioned)(=|$)/i.test(part))
    .map((part) => (/^samesite=none$/i.test(part) ? "SameSite=Lax" : part))
    .join("; ");
}

/** An address on the upstream, as the same address on the proxy; others are left as they are. */
export function toProxy(value: string, upstream: string, origin: string): string {
  return value === upstream || value.startsWith(`${upstream}/`)
    ? origin + value.slice(upstream.length)
    : value;
}

export class UiPreviews {
  readonly #frameOrigins: readonly string[];
  readonly #proxies = new Map<string, Proxy>();
  readonly #script: string;
  readonly #direct: (url: URL) => boolean;

  /**
   * `frameOrigins`: the app's own origins, the only pages that may frame a preview and talk to its bridge.
   * `direct`: addresses shown as they are, never through a proxy: the service's own artifact pages, which
   * carry the bridge themselves and must keep their sandbox (phase 4).
   */
  constructor(frameOrigins: readonly string[], direct: (url: URL) => boolean = () => false) {
    this.#frameOrigins = frameOrigins;
    this.#script = bridgeScript(frameOrigins);
    this.#direct = direct;
  }

  /** The bridge, for pages the service serves itself. */
  get bridge(): string {
    return this.#script;
  }

  /**
   * The address to load in the pane for `address`: the same path on the proxy of its origin, started the
   * first time. An address already on a proxy stays as it is.
   */
  open(address: string): string {
    const url = new URL(address);
    if (url.protocol !== "http:" && url.protocol !== "https:")
      throw new Error("A preview shows http and https addresses only.");
    if (this.#direct(url)) return url.href;
    for (const proxy of this.#proxies.values()) if (proxy.origin === url.origin) return url.href;
    const proxy = this.#proxies.get(url.origin) ?? this.#start(url.origin);
    return proxy.origin + url.pathname + url.search + url.hash;
  }

  /** The upstream address a proxy address stands for, or undefined when it is not on a proxy. */
  upstreamOf(address: string): string | undefined {
    const url = new URL(address);
    for (const proxy of this.#proxies.values())
      if (proxy.origin === url.origin) return proxy.upstream + url.pathname + url.search + url.hash;
    return undefined;
  }

  /** The origins of proxies whose upstream is one of `upstreams` (cockpit's own dev UI, for its WebSocket). */
  originsOf(upstreams: ReadonlySet<string>): Set<string> {
    const found = new Set<string>();
    for (const proxy of this.#proxies.values()) if (upstreams.has(proxy.upstream)) found.add(proxy.origin);
    return found;
  }

  stop(): void {
    for (const proxy of this.#proxies.values()) proxy.server.stop(true);
    this.#proxies.clear();
  }

  #start(upstream: string): Proxy {
    const self = this;
    const server = Bun.serve<Socket>({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, server) {
        return self.#fetch(proxy, request, server);
      },
      websocket: {
        open(ws) {
          self.#openUpstream(ws);
        },
        message(ws, message) {
          const up = ws.data.upstream;
          if (up?.readyState === WebSocket.OPEN) up.send(message);
          else ws.data.queue.push(message);
        },
        close(ws) {
          const up = ws.data.upstream;
          if (up && up.readyState <= WebSocket.OPEN) up.close();
        },
      },
    });
    const proxy: Proxy = { upstream, origin: `http://127.0.0.1:${server.port}`, server };
    this.#proxies.set(upstream, proxy);
    return proxy;
  }

  async #fetch(proxy: Proxy, request: Request, server: Server<Socket>): Promise<Response | undefined> {
    const url = new URL(request.url);
    if (url.pathname === BRIDGE_PATH)
      return new Response(this.#script, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });

    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
        .split(",")
        .map((protocol) => protocol.trim())
        .filter(Boolean);
      const target = `${proxy.upstream.replace(/^http/, "ws")}${url.pathname}${url.search}`;
      const upgraded = server.upgrade(request, {
        data: { target, protocols, queue: [] },
        ...(protocols[0] ? { headers: { "sec-websocket-protocol": protocols[0] } } : {}),
      });
      return upgraded ? undefined : new Response("The WebSocket could not be opened.", { status: 400 });
    }

    const headers = new Headers(request.headers);
    for (const name of HOP) headers.delete(name);
    headers.set("accept-encoding", "identity");
    for (const name of ["origin", "referer"]) {
      const value = headers.get(name);
      if (value) headers.set(name, toProxy(value, proxy.origin, proxy.upstream));
    }
    let response: Response;
    try {
      response = await fetch(proxy.upstream + url.pathname + url.search, {
        method: request.method,
        headers,
        redirect: "manual",
        ...(request.method === "GET" || request.method === "HEAD"
          ? {}
          : { body: await request.arrayBuffer() }),
      });
    } catch (error) {
      return this.#unreachable(proxy.upstream, error);
    }

    const out = new Headers(response.headers);
    for (const name of DROPPED) out.delete(name);
    out.delete("set-cookie");
    for (const cookie of response.headers.getSetCookie()) out.append("set-cookie", localCookie(cookie));
    const location = out.get("location");
    if (location) out.set("location", toProxy(location, proxy.upstream, proxy.origin));
    out.set("content-security-policy", `frame-ancestors ${this.#frameOrigins.join(" ")}`);

    const html = (out.get("content-type") ?? "").includes("text/html");
    if (!html || request.method === "HEAD" || response.status === 204 || response.status === 304)
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: out,
      });
    return new Response(injectBridge(await response.text()), {
      status: response.status,
      statusText: response.statusText,
      headers: out,
    });
  }

  /** Nothing answers at the upstream: a page that says so, with the bridge, so Reload in the pane works. */
  #unreachable(upstream: string, error: unknown): Response {
    const reason = error instanceof Error ? error.message : String(error);
    const escapeHtml = (text: string) =>
      text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
    const page = `<!doctype html><html><head>${BRIDGE_TAG}<meta charset="utf-8"><title>Not reachable</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;color:#555;background:#faf9f5}
main{max-width:30rem;padding:1.5rem}code{background:#eee;padding:.1em .3em;border-radius:4px}</style></head>
<body><main><h1 style="font-size:1.1rem;color:#222">Nothing answers at <code>${escapeHtml(upstream)}</code></h1>
<p>Start the dev server (or check the address), then reload.</p><p style="font-size:.85rem">${escapeHtml(reason)}</p></main></body></html>`;
    return new Response(page, {
      status: 502,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": `frame-ancestors ${this.#frameOrigins.join(" ")}`,
      },
    });
  }

  #openUpstream(ws: ServerWebSocket<Socket>): void {
    const { target, protocols } = ws.data;
    let up: WebSocket;
    try {
      up = new WebSocket(target, protocols);
    } catch {
      ws.close(1011, "The upstream could not be reached.");
      return;
    }
    up.binaryType = "arraybuffer";
    ws.data.upstream = up;
    up.addEventListener("open", () => {
      for (const message of ws.data.queue.splice(0)) up.send(message);
    });
    up.addEventListener("message", (event) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const data = event.data;
      ws.send(typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer));
    });
    up.addEventListener("close", (event) => {
      // 1005 and 1006 only describe a close; they cannot be sent.
      const code = event.code === 1005 || event.code === 1006 ? 1000 : event.code;
      if (ws.readyState === WebSocket.OPEN) ws.close(code, event.reason);
    });
    up.addEventListener("error", () => {
      if (ws.readyState === WebSocket.OPEN) ws.close(1011, "The upstream closed.");
    });
  }
}
