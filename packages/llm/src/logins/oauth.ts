/**
 * Building blocks of the sign-in flows: PKCE, a one-shot local page that receives the browser's redirect, the
 * device-code polling loop, and small form/JSON requests. See `docs/learn/how-cockpit-talks-to-providers.md`.
 */
import type { Credential, Refresh } from "../credentials.ts";
import type { LoginInteraction } from "../types.ts";
import { sleep } from "../wire/http.ts";

/** A provider's sign-in: how to get a credential from the user, and how to keep it fresh. */
export interface OAuthFlow {
  /** What the sign-in is called in the UI, e.g. "Claude Pro/Max". */
  name: string;
  /** Usage counts against a plan, so cost is an estimate. False for flows that mint a billed API key. */
  subscription: boolean;
  /** `accountId` is stable across re-logins of one account. */
  login(interaction: LoginInteraction, accountId: string): Promise<Credential>;
  refresh: Refresh;
}

const REQUEST_TIMEOUT_MS = 30_000;

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** PKCE: the secret `verifier` stays here; the provider sees only its SHA-256 `challenge` until the code exchange. */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken();
  return { verifier, challenge: await pkceChallenge(verifier) };
}

/** The S256 challenge of a verifier: base64url of its SHA-256. */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

function requestSignal(signal: AbortSignal): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
}

async function readJson(response: Response, what: string): Promise<Record<string, unknown>> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error(`${what} failed (HTTP ${response.status}): ${text.slice(0, 300) || response.statusText}`);
  }
  return body as Record<string, unknown>;
}

/** POSTs a form or JSON body and returns the JSON answer; error answers are returned too when `allowError`. */
export async function postFor(
  url: string,
  body: { form: Record<string, string> } | { json: unknown },
  options: { what: string; signal: AbortSignal; headers?: Record<string, string>; allowError?: boolean },
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "form" in body ? "application/x-www-form-urlencoded" : "application/json",
      ...options.headers,
    },
    body: "form" in body ? new URLSearchParams(body.form).toString() : JSON.stringify(body.json),
    signal: requestSignal(options.signal),
  });
  const data = await readJson(response, options.what);
  if (!response.ok && !options.allowError) {
    const detail = data.error_description ?? data.message ?? data.error ?? response.statusText;
    throw new Error(`${options.what} failed (HTTP ${response.status}): ${JSON.stringify(detail)}`);
  }
  return data;
}

export async function getJson(
  url: string,
  options: { what: string; signal: AbortSignal; headers?: Record<string, string> },
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    headers: { accept: "application/json", ...options.headers },
    signal: requestSignal(options.signal),
  });
  const data = await readJson(response, options.what);
  if (!response.ok)
    throw new Error(`${options.what} failed (HTTP ${response.status}): ${JSON.stringify(data)}`);
  return data;
}

/** Token answers as cockpit stores them; the access token expires a little early so no call starts on its last second. */
export function tokensFrom(data: Record<string, unknown>, what: string, marginMs = 5 * 60_000) {
  const access = data.access_token;
  const refresh = data.refresh_token;
  const expiresIn = data.expires_in;
  if (typeof access !== "string" || !access || typeof expiresIn !== "number") {
    throw new Error(`${what} returned no usable token`);
  }
  return {
    type: "oauth" as const,
    access,
    refresh: typeof refresh === "string" ? refresh : "",
    expires: Date.now() + expiresIn * 1000 - marginMs,
  };
}

export interface CallbackServer {
  redirectUri: string;
  /** The redirect's query parameters, once the browser arrives. */
  result: Promise<URLSearchParams>;
  close(): void;
}

/** The page the browser shows after the redirect. Provider error text is escaped: it comes from the address bar. */
function page(title: string): string {
  const escaped = title.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>cockpit</title><body style="font-family:system-ui;padding:3rem"><h2>${escaped}</h2><p>You can close this page and return to cockpit.</p></body>`;
}

/**
 * Listens on 127.0.0.1 for the provider's redirect after the user signs in. Tries `port` first (providers allow
 * only registered redirect addresses) and, when `anyPortFallback`, any free port. Undefined when it cannot listen,
 * so the flow falls back to pasting the redirect address.
 */
export function startCallbackServer(options: {
  port: number;
  path: string;
  /** Host written into the redirect address; some providers register `localhost`, others `127.0.0.1`. */
  redirectHost: string;
  providerName: string;
  /** Validates the redirect; returns an error text to refuse it (e.g. a state mismatch). */
  check?: (params: URLSearchParams) => string | undefined;
  anyPortFallback?: boolean;
}): CallbackServer | undefined {
  const { promise, resolve, reject } = Promise.withResolvers<URLSearchParams>();
  promise.catch(() => undefined);
  let settled = false;
  const html = { "content-type": "text/html; charset=utf-8" };
  const handler = (request: Request): Response => {
    const url = new URL(request.url);
    if (url.pathname !== options.path) return new Response("Not found", { status: 404 });
    if (settled)
      return new Response(page("This sign-in was already handled."), { status: 409, headers: html });
    const error = url.searchParams.get("error");
    if (error) {
      settled = true;
      const description = url.searchParams.get("error_description") ?? error;
      reject(new Error(`${options.providerName} sign-in failed: ${description}`));
      return new Response(page(`${options.providerName} sign-in failed: ${description}`), {
        status: 400,
        headers: html,
      });
    }
    const problem = options.check?.(url.searchParams);
    if (problem) return new Response(page(problem), { status: 400, headers: html });
    settled = true;
    resolve(url.searchParams);
    return new Response(page(`Signed in to ${options.providerName}.`), { headers: html });
  };
  const ports = options.anyPortFallback ? [options.port, 0] : [options.port];
  for (const port of ports) {
    try {
      const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: handler });
      return {
        redirectUri: `http://${options.redirectHost}:${server.port}${options.path}`,
        result: promise,
        close: () => {
          settled = true;
          reject(new Error("The sign-in page closed."));
          // Stop listening now but let the page being sent finish; then drop the spare connections browsers keep
          // open, so a later sign-in on the same port does not get its redirect delivered here.
          server.stop();
          setTimeout(() => server.stop(true), 2000).unref();
        },
      };
    } catch {
      // Port taken; try the next one.
    }
  }
  return undefined;
}

/** Reads `code` and `state` from a pasted redirect address, query string, `code#state`, or bare code. */
export function parsePastedCode(input: string): URLSearchParams {
  const value = input.trim();
  try {
    const url = new URL(value);
    if (url.searchParams.has("code")) return url.searchParams;
  } catch {
    // Not an address.
  }
  if (value.includes("code=")) return new URLSearchParams(value.replace(/^[?#]/, ""));
  const [code = "", state] = value.split("#", 2);
  return new URLSearchParams(state ? { code, state } : { code });
}

/**
 * Waits for the browser's redirect, or for the user to paste the code or address when the browser cannot reach
 * this machine. Whichever comes first wins; the other is withdrawn.
 */
export async function waitForCode(
  interaction: LoginInteraction,
  server: CallbackServer | undefined,
  prompt: { message: string; placeholder?: string },
): Promise<URLSearchParams> {
  const withdraw = new AbortController();
  const pasted = interaction
    .prompt({
      type: "manual_code",
      ...prompt,
      signal: AbortSignal.any([withdraw.signal, interaction.signal]),
    })
    .then(parsePastedCode);
  const cancelled = Promise.withResolvers<never>();
  const onAbort = () => cancelled.reject(new Error("Login cancelled."));
  interaction.signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([pasted, cancelled.promise, ...(server ? [server.result] : [])]);
  } finally {
    interaction.signal.removeEventListener("abort", onAbort);
    withdraw.abort(new Error("The browser finished the sign-in."));
    pasted.catch(() => undefined);
    cancelled.promise.catch(() => undefined);
    server?.close();
  }
}

export type DevicePoll<T> = { done: T } | { pending: true } | { slowDown: true; interval?: number };

/**
 * The device-code loop (RFC 8628): ask every `interval` seconds whether the user has approved the code. `slow_down`
 * means wait 5 seconds longer from now on; the code expires after `expiresIn` seconds.
 */
export async function pollDevice<T>(options: {
  intervalSeconds?: number;
  expiresInSeconds?: number;
  signal: AbortSignal;
  poll: () => Promise<DevicePoll<T>>;
}): Promise<T> {
  let interval = Math.max(1, options.intervalSeconds ?? 5) * 1000;
  const deadline = Date.now() + (options.expiresInSeconds ?? 900) * 1000;
  while (Date.now() < deadline) {
    await sleep(Math.min(interval, Math.max(0, deadline - Date.now())), options.signal);
    const result = await options.poll();
    if ("done" in result) return result.done;
    if ("slowDown" in result) interval = result.interval ? result.interval * 1000 : interval + 5000;
  }
  throw new Error("The code expired before it was approved. Start the login again.");
}

/** A URL from a provider's answer, accepted only over https. */
export function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}
