/**
 * Look-only Vidar (ADR 0042 §3B): the service's own built web app, served on loopback under a token, whose
 * WebSocket the service marks read-only. The tester bot opens it through the preview proxy to look at the
 * owner's real Vidar, with real data, without being able to change anything. The token is new at every
 * start and only the owner's app and the tester get the address.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

export const LOOK_PATH = "/look/";

export class LookPages {
  readonly #webRoot: string;
  readonly #token = randomUUID();

  constructor(webRoot: string) {
    this.#webRoot = resolve(webRoot);
  }

  /** Whether the app is built, so the look-only page can be served. */
  get available(): boolean {
    return existsSync(join(this.#webRoot, "index.html"));
  }

  /** The look-only page on the loopback listener at `port`. */
  url(port: number): string {
    return `http://127.0.0.1:${port}${LOOK_PATH}${this.#token}/`;
  }

  /** The look-only page's WebSocket path: a connection made through it is read-only. */
  isSocket(pathname: string): boolean {
    return pathname === `${LOOK_PATH}${this.#token}/ws`;
  }

  /**
   * The page, or a build file: `/look/<token>/…` gives the app's page (with where its read-only socket is),
   * and `/assets/…` the build's hashed files, which the page asks for from the root. Undefined for
   * anything else, which the caller handles as before.
   */
  async serve(request: Request, pathname: string): Promise<Response | undefined> {
    if (request.method !== "GET" && request.method !== "HEAD") return undefined;
    if (pathname.startsWith("/assets/")) return this.#asset(pathname);
    if (!pathname.startsWith(`${LOOK_PATH}${this.#token}/`)) {
      return pathname.startsWith(LOOK_PATH) ? new Response("Not found.", { status: 404 }) : undefined;
    }
    if (!this.available)
      return new Response("The web app is not built. Run: bun run --cwd apps/desktop build", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    const html = await Bun.file(join(this.#webRoot, "index.html")).text();
    const socket = `${LOOK_PATH}${this.#token}/ws`;
    // Before the app's own scripts: the page reads it to find its socket and to keep its layout to itself.
    const marked = html.replace(
      "<head>",
      `<head><script>window.__vidarLook=${JSON.stringify(socket)};</script>`,
    );
    return new Response(marked, {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  }

  async #asset(pathname: string): Promise<Response | undefined> {
    let path: string;
    try {
      path = decodeURIComponent(pathname);
    } catch {
      return undefined;
    }
    if (path.includes("\0")) return undefined;
    const target = resolve(this.#webRoot, `.${path}`);
    if (!target.startsWith(join(this.#webRoot, "assets") + sep)) return undefined;
    const isFile = await stat(target).then(
      (s) => s.isFile(),
      () => false,
    );
    if (!isFile) return undefined;
    const file = Bun.file(target);
    return new Response(file, {
      headers: { "content-type": file.type, "cache-control": "private, max-age=31536000, immutable" },
    });
  }
}
