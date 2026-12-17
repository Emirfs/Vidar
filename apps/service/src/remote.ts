/**
 * Remote access (ADR 0014): a second listener, off by default, for the user's phone and other devices.
 * It serves the web app, the WebSocket (`/ws`) and the webhooks on an address and port the user picks.
 * Every request needs a paired device's token, as an `Authorization: Bearer` header or the HttpOnly
 * cookie the pairing page sets, except three: the pairing endpoint (`/pair`), the worker join endpoint
 * (`/worker/join`; both share a handful of attempts a minute) and the webhooks, whose sender is checked by
 * their own signature. A joined worker (ADR 0016) opens `/worker` with its own token, which opens nothing
 * else, as a device token cannot open `/worker`. The loopback listener the desktop app uses is unchanged.
 */
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  DEFAULT_REMOTE_PORT,
  type DeviceView,
  type RemoteView,
  WORKER_JOIN_PATH,
  WORKER_SOCKET_PATH,
} from "@vidar/protocol";
import type { Server, WebSocketHandler } from "bun";
import QRCode from "qrcode";
import type { ServiceDatabase } from "./db.ts";
import type { Devices } from "./devices.ts";
import { errorText } from "./gateway.ts";
import type { Machines } from "./machines.ts";
import { RequestError } from "./runs.ts";
import type { Connection } from "./server.ts";
import { type TunnelOptions, Tunnels } from "./tunnel.ts";
import { WEB_ROOT } from "./web-app.ts";

const SETTINGS_ID = "remote";
export const PAIR_PATH = "/pair";
export const SOCKET_PATH = "/ws";
/** Tells a signed-in page which device it is; 401 tells the app to pair again. */
export const DEVICE_PATH = "/api/device";
export const TOKEN_COOKIE = "vidar_device";
/** The cookie's name while the product was called `cockpit` (ADR 0030); still accepted until it expires. */
const LEGACY_TOKEN_COOKIE = "cockpit_device";
/** The cookie lives a year; revoking the device ends it sooner. */
const COOKIE_SECONDS = 365 * 24 * 60 * 60;
/** Webhook deliveries and pairing forms are small; nothing else has a body. */
const MAX_BODY_BYTES = 1024 * 1024;

/** Sent with every remote response: no sniffing, no framing, no referrer leaving the page. */
const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
};

export interface RemoteSettings {
  enabled: boolean;
  host: string;
  port: number;
}

export interface RemoteOptions {
  /** The built web app; `apps/desktop/dist` by default. */
  webRoot?: string;
  tunnels?: TunnelOptions;
}

export interface RemoteDeps {
  db: ServiceDatabase;
  devices: Devices;
  machines: Machines;
  /** The service's WebSocket handlers, shared with the loopback listener. */
  websocket: WebSocketHandler<Connection>;
  /** What a WebSocket opened by a device carries. */
  socketData(device: DeviceView): Connection;
  /** What a worker's WebSocket carries. */
  workerSocketData(workerId: string): Connection;
  /** An artifact preview for a paired device's app (`artifacts.ts`), or undefined for other paths. */
  artifacts?(pathname: string): Response | undefined;
  /** A device camera passed through for the owner's paired devices (`camera-feeds.ts`), or undefined. */
  cameras?(pathname: string, userId: string, signal: AbortSignal): Promise<Response> | undefined;
  /** Webhooks reachable without a token: each checks its sender's signature itself. */
  webhook: { path(): string; handle(request: Request): Promise<Response> };
  changed(): void;
  options: RemoteOptions;
}

function readSettings(value: unknown): RemoteSettings {
  const stored = (value ?? {}) as Record<string, unknown>;
  return {
    enabled: stored.enabled === true,
    host: typeof stored.host === "string" && stored.host ? stored.host : "127.0.0.1",
    port: typeof stored.port === "number" ? stored.port : DEFAULT_REMOTE_PORT,
  };
}

/** A program's token: `Authorization: Bearer …`. Workers send theirs only this way. */
function bearerOf(request: Request): string | undefined {
  return /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
}

/** The token of a device's request: `Authorization: Bearer …`, else the pairing cookie. */
function tokenOf(request: Request): string | undefined {
  const bearer = bearerOf(request);
  if (bearer) return bearer;
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === TOKEN_COOKIE || name === LEGACY_TOKEN_COOKIE) return value.join("=");
  }
  return undefined;
}

function respond(
  body: ConstructorParameters<typeof Response>[0],
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, { status, headers: { ...SECURITY_HEADERS, ...headers } });
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

/** The pairing page: a code and a name, posted back here. The code comes from the QR code's `#code=`. */
function pairPage(nonce: string, error?: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Pair with Vidar</title>
<style nonce="${nonce}">
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: Canvas; color: CanvasText; }
  main { width: min(92vw, 380px); display: grid; gap: 14px; }
  h1 { font-size: 20px; margin: 0; }
  p { margin: 0; opacity: 0.75; line-height: 1.45; }
  label { display: grid; gap: 6px; font-size: 14px; }
  input { font: inherit; font-size: 16px; padding: 10px 12px; border-radius: 8px; border: 1px solid GrayText; }
  button { font: inherit; font-size: 16px; padding: 12px; border-radius: 8px; border: 0; background: CanvasText; color: Canvas; }
  .error { color: #c62828; opacity: 1; }
</style>
</head>
<body>
<main>
  <h1>Pair with Vidar</h1>
  <p>Open Remote access in Vidar on your computer, press “Pair a device”, then scan its QR code or type the code here.</p>
  ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
  <form method="post" action="${PAIR_PATH}">
    <label>Pairing code <input name="code" id="code" required autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    <label>Name of this device <input name="name" id="name" maxlength="60" value="Phone"></label>
    <button type="submit">Pair this device</button>
  </form>
</main>
<script nonce="${nonce}">
  const code = new URLSearchParams(location.hash.slice(1)).get("code");
  if (code) {
    document.getElementById("code").value = code;
    history.replaceState(null, "", location.pathname);
  }
  const agent = navigator.userAgent;
  const guess = /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? "Android phone" : "";
  if (guess) document.getElementById("name").value = guess;
</script>
</body>
</html>`;
}

/** The app's pages may load only from here and talk only to this listener. */
function appCsp(host: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    `connect-src 'self' ws://${host} wss://${host}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    // Artifact previews come from this listener and isolate themselves (artifacts.ts).
    "frame-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
}

export class RemoteAccess {
  readonly #deps: RemoteDeps;
  readonly #webRoot: string;
  readonly #tunnels: Tunnels;
  #settings: RemoteSettings;
  #server: Server<Connection> | undefined;
  #error: string | undefined;
  /** The QR code of the open pairing code. */
  #qr: { code: string; url: string; svg?: string } | undefined;
  /** This computer's IPv4 interfaces, read whenever the listener (re)starts. */
  #interfaces: { name: string; address: string; internal: boolean }[] = [];

  constructor(deps: RemoteDeps) {
    this.#deps = deps;
    this.#webRoot = resolve(deps.options.webRoot ?? WEB_ROOT);
    this.#tunnels = new Tunnels(deps.options.tunnels ?? {}, deps.changed);
    this.#settings = readSettings(deps.db.getGatewayConfig(SETTINGS_ID));
  }

  start(): void {
    this.#tunnels.start();
    this.#listen();
  }

  async stop(): Promise<void> {
    this.#tunnels.stop();
    const server = this.#server;
    this.#server = undefined;
    await server?.stop(true);
  }

  /**
   * `local`: for the computer's own app, the only one shown the pairing code. `devicesOf`: only that
   * user's devices (a member or viewer); every device without it.
   */
  view(local: boolean, devicesOf?: string): RemoteView {
    const { enabled, host, port } = this.#settings;
    const pairing = this.#deps.devices.pairing();
    const qr = pairing && this.#qr?.code === pairing.code ? this.#qr : undefined;
    return {
      enabled,
      host,
      port,
      ...(this.#server?.port === undefined ? {} : { listening: this.#server.port }),
      ...(this.#error ? { error: this.#error } : {}),
      interfaces: this.#interfaces.map(({ name, address }) => ({ name, address })),
      addresses: this.#addresses(),
      webApp: this.#hasWebApp,
      ...(local && pairing && qr
        ? { pairing: { ...pairing, url: qr.url, ...(qr.svg ? { qrSvg: qr.svg } : {}) } }
        : {}),
      devices: this.#deps.devices.views(devicesOf),
      tunnels: this.#tunnels.view(this.#target()),
    };
  }

  /** Stores the settings and restarts the listener on them. A running quick tunnel stops with it. */
  async set(settings: RemoteSettings): Promise<void> {
    this.#settings = { ...settings, host: settings.host.trim() };
    this.#deps.db.setGatewayConfig(SETTINGS_ID, this.#settings);
    this.#tunnels.stopCloudflared();
    const old = this.#server;
    this.#server = undefined;
    await old?.stop(true);
    this.#listen();
    this.#deps.changed();
    if (this.#error) throw new RequestError(this.#error);
  }

  /** The address a device or worker should open: `baseUrl`, else the best one. Remote access must be on. */
  baseUrl(baseUrl?: string): string {
    if (!this.#server) throw new RequestError("Turn remote access on first.");
    return (baseUrl ?? this.#addresses()[0] ?? this.#target()).replace(/\/+$/, "");
  }

  /**
   * Opens a pairing code for a device of `userId` (the owner when omitted) and draws the QR code of the
   * pairing page with it at `baseUrl`.
   */
  async pair(baseUrl?: string, userId?: string): Promise<void> {
    const base = this.baseUrl(baseUrl);
    this.#deps.devices.openPairing(userId);
    const code = this.#deps.devices.pairing()?.code;
    if (!code) return;
    const url = `${base}${PAIR_PATH}#code=${encodeURIComponent(code)}`;
    this.#qr = { code, url };
    this.#deps.changed();
    try {
      const svg = await QRCode.toString(url, { type: "svg", margin: 1 });
      if (this.#qr?.code === code) this.#qr = { code, url, svg };
    } catch (error) {
      console.error("Drawing the pairing QR code failed:", error);
    }
    this.#deps.changed();
  }

  tunnel(on: boolean): void {
    if (!on) {
      this.#tunnels.stopCloudflared();
      return;
    }
    if (!this.#server) throw new RequestError("Turn remote access on first.");
    try {
      this.#tunnels.startCloudflared(this.#target());
    } catch (error) {
      throw new RequestError(errorText(error));
    }
  }

  get #hasWebApp(): boolean {
    return existsSync(join(this.#webRoot, "index.html"));
  }

  /** The listener's address from this computer, for tunnels to forward to. */
  #target(): string {
    const { host } = this.#settings;
    const port = this.#server?.port ?? this.#settings.port;
    const local = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host;
    return `http://${local.includes(":") && !local.startsWith("[") ? `[${local}]` : local}:${port}`;
  }

  /** Addresses a device may open, best first: HTTPS through a tunnel, then the listener's own. */
  #addresses(): string[] {
    const port = this.#server?.port;
    const own =
      port === undefined
        ? []
        : this.#settings.host === "0.0.0.0"
          ? this.#interfaces.filter((a) => !a.internal).map((a) => `http://${a.address}:${port}`)
          : [this.#target()];
    return [this.#tunnels.url(), this.#tunnels.tailnetUrl(), ...own].filter((a): a is string => Boolean(a));
  }

  #listen(): void {
    this.#error = undefined;
    this.#interfaces = Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
      (addresses ?? [])
        .filter((a) => a.family === "IPv4")
        .map((a) => ({ name, address: a.address, internal: a.internal })),
    );
    if (!this.#settings.enabled) return;
    const { host, port } = this.#settings;
    try {
      const clients = this.#deps.websocket;
      const { machines } = this.#deps;
      this.#server = Bun.serve<Connection>({
        hostname: host,
        port,
        maxRequestBodySize: MAX_BODY_BYTES,
        fetch: (request, server) => this.#fetch(request, server),
        // A worker's socket speaks the worker protocol; every other socket is a device's.
        websocket: {
          ...clients,
          open: (ws) => (ws.data.workerId === undefined ? clients.open?.(ws) : machines.open(ws)),
          message: (ws, raw) =>
            ws.data.workerId === undefined ? clients.message?.(ws, raw) : machines.message(ws, raw),
          close: (ws, code, reason) =>
            ws.data.workerId === undefined ? clients.close?.(ws, code, reason) : machines.close(ws),
        },
      });
      console.log(`Remote access listening on http://${host}:${this.#server.port}`);
    } catch (error) {
      this.#error = `Remote access could not listen on ${host}:${port}: ${errorText(error)}`;
      console.error(this.#error);
    }
  }

  async #fetch(request: Request, server: Server<Connection>): Promise<Response | undefined> {
    const url = new URL(request.url);
    if (url.pathname === PAIR_PATH) return this.#pairing(request);
    if (url.pathname === WORKER_JOIN_PATH) return this.#join(request);
    if (url.pathname === this.#deps.webhook.path()) {
      const answer = await this.#deps.webhook.handle(request);
      return respond(answer.body, answer.status, Object.fromEntries(answer.headers));
    }
    if (url.pathname === WORKER_SOCKET_PATH) {
      const worker = this.#deps.machines.authenticate(bearerOf(request));
      if (!worker)
        return respond("A joined worker's token is required.", 401, {
          "www-authenticate": 'Bearer realm="vidar-worker"',
          "cache-control": "no-store",
        });
      if (server.upgrade(request, { data: this.#deps.workerSocketData(worker.id) })) return undefined;
      return respond("Connect over WebSocket.", 426);
    }

    const device = this.#deps.devices.authenticate(tokenOf(request));
    if (!device) {
      const page = request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
      return page
        ? respond(null, 303, { location: PAIR_PATH, "cache-control": "no-store" })
        : respond("A paired device's token is required.", 401, {
            "www-authenticate": 'Bearer realm="vidar"',
            "cache-control": "no-store",
          });
    }
    if (url.pathname === SOCKET_PATH) {
      if (server.upgrade(request, { data: this.#deps.socketData(device) })) return undefined;
      return respond("Connect over WebSocket.", 426);
    }
    // Shown in the app's own iframe: the preview's response carries its own policy, not the app's.
    const preview = this.#deps.artifacts?.(url.pathname);
    if (preview) return preview;
    const camera = this.#deps.cameras?.(url.pathname, device.userId, request.signal);
    if (camera) return camera;
    if (url.pathname === DEVICE_PATH)
      return respond(JSON.stringify({ id: device.id, name: device.name }), 200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
    return this.#static(request, url);
  }

  /** GET shows the pairing page; POST trades the open code for a device token. */
  async #pairing(request: Request): Promise<Response> {
    const nonce = crypto.randomUUID().replaceAll("-", "");
    const page = (status: number, error?: string) =>
      respond(pairPage(nonce, error), status, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      });
    if (request.method === "GET" || request.method === "HEAD") return page(200);
    if (request.method !== "POST") return respond("Method not allowed.", 405, { allow: "GET, POST" });

    const json = (request.headers.get("content-type") ?? "").includes("application/json");
    const fail = (status: number, error: string, headers: Record<string, string> = {}) =>
      json
        ? respond(JSON.stringify({ error }), status, {
            "content-type": "application/json",
            "cache-control": "no-store",
            ...headers,
          })
        : page(status, error);

    const wait = this.#deps.devices.attempt();
    if (wait > 0)
      return fail(429, `Too many pairing attempts. Try again in ${wait} seconds.`, {
        "retry-after": String(wait),
      });

    let code = "";
    let name = "";
    try {
      if (json) {
        const body = (await request.json()) as { code?: unknown; name?: unknown };
        code = typeof body.code === "string" ? body.code.trim() : "";
        name = typeof body.name === "string" ? body.name : "";
      } else {
        const form = await request.formData();
        code = String(form.get("code") ?? "").trim();
        name = String(form.get("name") ?? "");
      }
    } catch {
      return fail(400, "The pairing request could not be read.");
    }
    const paired = this.#deps.devices.pair(code, name);
    if (!paired) return fail(401, "That code is wrong or has expired. Open a new one on the computer.");

    const https =
      new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
    const cookie = `${TOKEN_COOKIE}=${paired.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${COOKIE_SECONDS}${https ? "; Secure" : ""}`;
    return json
      ? respond(JSON.stringify({ deviceId: paired.device.id, token: paired.token }), 201, {
          "content-type": "application/json",
          "cache-control": "no-store",
          "set-cookie": cookie,
        })
      : respond(null, 303, { location: "/", "set-cookie": cookie, "cache-control": "no-store" });
  }

  /** POST `{ code, name }` trades the open worker code for a worker token; limited like pairing. */
  async #join(request: Request): Promise<Response> {
    const answer = (status: number, body: object, headers: Record<string, string> = {}) =>
      respond(JSON.stringify(body), status, {
        "content-type": "application/json",
        "cache-control": "no-store",
        ...headers,
      });
    if (request.method !== "POST") return respond("Method not allowed.", 405, { allow: "POST" });
    const wait = this.#deps.devices.attempt();
    if (wait > 0)
      return answer(
        429,
        { error: `Too many join attempts. Try again in ${wait} seconds.` },
        { "retry-after": String(wait) },
      );
    let code = "";
    let name = "";
    try {
      const body = (await request.json()) as { code?: unknown; name?: unknown };
      code = typeof body.code === "string" ? body.code.trim() : "";
      name = typeof body.name === "string" ? body.name : "";
    } catch {
      return answer(400, { error: "The join request could not be read." });
    }
    const joined = this.#deps.machines.join(code, name);
    if (!joined)
      return answer(401, {
        error: "That code is wrong or has expired. Open a new one on the main computer.",
      });
    return answer(201, joined);
  }

  /** The built web app; any path that is not a file gets the app's page, which routes itself. */
  async #static(request: Request, url: URL): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD")
      return respond("Method not allowed.", 405, { allow: "GET" });
    if (!this.#hasWebApp)
      return respond("The web app is not built. Run: bun run --cwd apps/desktop build", 503, {
        "content-type": "text/plain; charset=utf-8",
      });
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return respond("Bad path.", 400);
    }
    if (path.includes("\0")) return respond("Bad path.", 400);
    // Resolved and checked: `..`, encoded backslashes and drive letters cannot leave the web app's folder.
    const target = resolve(this.#webRoot, `.${path}`);
    if (target !== this.#webRoot && !target.startsWith(this.#webRoot + sep))
      return respond("Not found.", 404);
    const isFile = await stat(target).then(
      (s) => s.isFile(),
      () => false,
    );
    const lastSegment = path.split("/").at(-1) ?? "";
    if (!isFile && lastSegment.includes(".")) return respond("Not found.", 404);
    const file = Bun.file(isFile ? target : join(this.#webRoot, "index.html"));
    const html = !isFile || target.endsWith(".html");
    return respond(file, 200, {
      "content-type": file.type,
      // Hashed build files never change; everything else is checked on each load.
      "cache-control": path.startsWith("/assets/") ? "private, max-age=31536000, immutable" : "no-cache",
      ...(html ? { "content-security-policy": appCsp(request.headers.get("host") ?? url.host) } : {}),
    });
  }
}
