/**
 * Talking to GitHub as Vidar's own app (ADR 0034): the app's JWT, installation tokens, REST calls, `git`
 * with a token that only its environment carries, and GitHub's app manifest flow that makes the app.
 */
import { createPrivateKey, createSign } from "node:crypto";
import { type LoginInteraction, randomToken, waitForCode } from "@vidar/llm";

const API = "https://api.github.com";
const REQUEST_TIMEOUT_MS = 30_000;
const GIT_TIMEOUT_MS = 10 * 60_000;
/** Installation tokens live an hour; one is replaced this long before it ends. */
const TOKEN_MARGIN_MS = 5 * 60_000;
/** A clock gap below this is GitHub's `Date` rounding and the way there and back, not a wrong clock. */
const CLOCK_SLACK_MS = 10_000;

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** What the app was made with: its ID and private key (PEM, PKCS#1 or PKCS#8). */
export interface AppKey {
  appId: number;
  privateKey: string;
}

/** Throws when the key cannot sign: a pasted key that is not an RSA private key. */
export function checkPrivateKey(pem: string): void {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "rsa") throw new Error("A GitHub App's private key is an RSA key.");
}

function base64url(data: string | Buffer): string {
  return Buffer.from(data).toString("base64url");
}

/** The app's own token: a JWT signed with its key, good for ten minutes (GitHub's longest). */
export function appJwt(key: AppKey, now = Date.now()): string {
  const seconds = Math.floor(now / 1000);
  // Issued a minute early: GitHub refuses a token from a clock that runs ahead of its own.
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({ iat: seconds - 60, exp: seconds + 9 * 60, iss: String(key.appId) }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${signer.sign(key.privateKey).toString("base64url")}`;
}

/** A refusal from GitHub, with its status; its message never carries a token. */
export class GithubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function explain(status: number, what: string, detail: string): string {
  if (status === 401) return `${what}: GitHub did not accept the app's key. Check Settings › GitHub.`;
  if (status === 403 && /rate limit/i.test(detail))
    return `${what}: GitHub's rate limit is reached; try later.`;
  if (status === 403 || status === 404)
    return `${what}: GitHub refused or found nothing (HTTP ${status}). The app may not be installed on this repository, or lacks the permission.${detail ? ` ${detail}` : ""}`;
  return `${what} failed (HTTP ${status})${detail ? `: ${detail}` : ""}`;
}

export interface GithubCall {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  /** `application/vnd.github.diff` for a pull request's diff as text. */
  accept?: string;
  what: string;
}

/** An installation as GitHub lists it. */
export interface RawInstallation {
  id: number;
  account: { login: string };
  repository_selection: "all" | "selected";
}

/** Calls GitHub as the app (JWT) or as one of its installations (installation token). */
export class GithubClient {
  readonly #fetch: Fetch;
  readonly #now: () => number;
  readonly #tokens = new Map<number, { token: string; until: number }>();
  readonly #minting = new Map<number, Promise<string>>();
  /** GitHub's clock minus this computer's, from the `Date` of its last answer: a JWT is dated by GitHub's. */
  #skew = 0;

  constructor(
    readonly key: AppKey,
    options: { fetch?: Fetch; now?: () => number } = {},
  ) {
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#now = options.now ?? Date.now;
  }

  async #call(auth: string, path: string, call: GithubCall): Promise<unknown> {
    const response = await this.#fetch(path.startsWith("https://") ? path : `${API}${path}`, {
      method: call.method ?? "GET",
      headers: {
        accept: call.accept ?? "application/vnd.github+json",
        authorization: auth,
        "x-github-api-version": "2022-11-28",
        "user-agent": "vidar",
        ...(call.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    this.#learnClock(response);
    const text = await response.text();
    if (!response.ok) {
      let detail = "";
      try {
        const data = JSON.parse(text) as { message?: string; errors?: { message?: string }[] };
        detail = [data.message, ...(data.errors ?? []).map((e) => e.message)].filter(Boolean).join("; ");
      } catch {
        detail = text.slice(0, 200);
      }
      throw new GithubError(response.status, explain(response.status, call.what, detail));
    }
    if (call.accept && !call.accept.includes("json")) return text;
    return text === "" ? undefined : JSON.parse(text);
  }

  /** Keeps how far this computer's clock is from GitHub's; a `Date` has whole seconds, so small gaps stay 0. */
  #learnClock(response: Response): void {
    const at = Date.parse(response.headers?.get?.("date") ?? "");
    if (Number.isNaN(at)) return;
    const skew = at - this.#now();
    this.#skew = Math.abs(skew) < CLOCK_SLACK_MS ? 0 : skew;
  }

  /**
   * A call as the app itself: who it is, where it is installed. The JWT is dated by GitHub's clock as far
   * as it is known; a refusal that came with a different clock is tried once more with it, so a computer
   * whose clock runs minutes ahead or behind still works.
   */
  async app<T>(path: string, call: GithubCall): Promise<T> {
    const send = () => this.#call(`Bearer ${appJwt(this.key, this.#now() + this.#skew)}`, path, call);
    const before = this.#skew;
    try {
      return (await send()) as T;
    } catch (error) {
      if (error instanceof GithubError && error.status === 401 && this.#skew !== before)
        return (await send()) as T;
      throw error;
    }
  }

  /** An installation's token, kept until shortly before it ends. */
  async token(installationId: number): Promise<string> {
    const kept = this.#tokens.get(installationId);
    if (kept && kept.until > this.#now()) return kept.token;
    let minting = this.#minting.get(installationId);
    if (minting === undefined) {
      minting = this.app<{ token: string; expires_at: string }>(
        `/app/installations/${installationId}/access_tokens`,
        { method: "POST", what: "Getting an installation token" },
      )
        .then(({ token, expires_at }) => {
          // `expires_at` is GitHub's time: moved to this computer's clock before comparing with it.
          const until = Date.parse(expires_at) - this.#skew - TOKEN_MARGIN_MS;
          this.#tokens.set(installationId, { token, until });
          return token;
        })
        .finally(() => this.#minting.delete(installationId));
      this.#minting.set(installationId, minting);
    }
    return minting;
  }

  /** A call as an installation. */
  async as<T>(installationId: number, path: string, call: GithubCall): Promise<T> {
    return this.#call(`token ${await this.token(installationId)}`, path, call) as Promise<T>;
  }

  /** Every page of a list call (up to `max` items), as an installation. */
  async pages<T>(
    installationId: number,
    path: string,
    what: string,
    max = 1_000,
    pick?: (page: unknown) => T[],
  ) {
    const items: T[] = [];
    for (let page = 1; items.length < max; page++) {
      const separator = path.includes("?") ? "&" : "?";
      const data = await this.as<unknown>(installationId, `${path}${separator}per_page=100&page=${page}`, {
        what,
      });
      const batch = pick ? pick(data) : (data as T[]);
      items.push(...batch);
      if (batch.length < 100) break;
    }
    return items.slice(0, max);
  }
}

/** The environment that lets one `git` command reach GitHub with a token, never on its command line. */
export function gitAuthEnv(token: string): Record<string, string> {
  return {
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
  };
}

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type Git = (
  args: readonly string[],
  options?: { cwd?: string; env?: Record<string, string> },
) => Promise<GitResult>;

/** Runs `git` without a shell. */
export const runGit: Git = async (args, options = {}) => {
  const child = Bun.spawn(["git", ...args], {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: { ...process.env, ...options.env },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    windowsHide: true,
  });
  const timer = setTimeout(() => child.kill(), GIT_TIMEOUT_MS);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
};

/** What GitHub hands back once the manifest made the app; the key and secrets go to the credential store. */
export interface MadeApp {
  id: number;
  slug: string;
  name: string;
  owner: string;
  htmlUrl: string;
  pem: string;
  clientId?: string;
  clientSecret?: string;
}

/** The permissions the app asks for (ADR 0034): the narrowest that review, triage and contribute. */
export const APP_PERMISSIONS = {
  contents: "write",
  issues: "write",
  pull_requests: "write",
  metadata: "read",
  checks: "read",
  statuses: "read",
  actions: "read",
} as const;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(title: string, body = "You can close this page and return to Vidar."): string {
  return `<!doctype html><meta charset="utf-8"><title>Vidar</title><body style="font-family:system-ui;padding:3rem"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(body)}</p></body>`;
}

/**
 * GitHub's app manifest flow: a page on 127.0.0.1 posts the manifest to github.com, the owner names and
 * confirms the app there, GitHub sends the browser back with a one-time code, and the code becomes the app.
 * If the browser cannot come back to this computer, the address it ends on can be pasted.
 */
export async function createAppFromManifest(
  params: { name: string; organization?: string },
  interaction: LoginInteraction,
  fetcher: Fetch = (input, init) => fetch(input, init),
): Promise<MadeApp> {
  const state = randomToken();
  const { promise, resolve } = Promise.withResolvers<URLSearchParams>();
  let port = 0;
  const target = params.organization
    ? `https://github.com/organizations/${encodeURIComponent(params.organization)}/settings/apps/new`
    : "https://github.com/settings/apps/new";
  const manifest = () =>
    JSON.stringify({
      name: params.name,
      url: "https://github.com",
      description: "Vidar's own identity: reviews, triage and contributions by the owner's bots.",
      hook_attributes: { url: "https://example.invalid/vidar-polls-instead", active: false },
      redirect_url: `http://127.0.0.1:${port}/done`,
      public: false,
      default_permissions: APP_PERMISSIONS,
      default_events: [],
    });
  const html = { "content-type": "text/html; charset=utf-8" };
  let settled = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/")
        return new Response(
          `<!doctype html><meta charset="utf-8"><title>Vidar</title><body style="font-family:system-ui;padding:3rem"><h2>Sending Vidar's app to GitHub…</h2><form id="f" method="post" action="${escapeHtml(`${target}?state=${state}`)}"><input type="hidden" name="manifest" value="${escapeHtml(manifest())}"><button>Continue on GitHub</button></form><script>document.getElementById("f").submit()</script></body>`,
          { headers: html },
        );
      if (url.pathname !== "/done") return new Response("Not found", { status: 404 });
      if (settled) return new Response(page("This was already handled."), { status: 409, headers: html });
      if (url.searchParams.get("state") !== state)
        return new Response(page("The state did not match; start again from Vidar."), {
          status: 400,
          headers: html,
        });
      settled = true;
      resolve(url.searchParams);
      return new Response(
        page("Vidar's app is made.", "Return to Vidar to install it on your repositories."),
        {
          headers: html,
        },
      );
    },
  });
  port = server.port ?? 0;
  const callback = {
    redirectUri: `http://127.0.0.1:${port}/done`,
    result: promise,
    close: () => {
      settled = true;
      server.stop();
      setTimeout(() => server.stop(true), 2000).unref();
    },
  };
  interaction.notify({
    type: "auth_url",
    url: `http://127.0.0.1:${port}/`,
    instructions: `GitHub opens with Vidar's app filled in. Choose a name GitHub accepts (app names are unique on GitHub), then Create GitHub App. ${params.organization ? `An owner of ${params.organization} must confirm it.` : "It belongs to your account."}`,
  });
  const answer = await waitForCode(interaction, callback, {
    message: "Waiting for GitHub, or paste the address the browser ends on:",
    placeholder: callback.redirectUri,
  });
  const code = answer.get("code");
  if (!code || !/^[\w-]+$/.test(code)) throw new Error("GitHub returned no code.");
  if (answer.get("state") !== null && answer.get("state") !== state)
    throw new Error("The state did not match; start again.");
  interaction.notify({ type: "progress", message: "Fetching the app's key from GitHub…" });
  const response = await fetcher(`${API}/app-manifests/${code}/conversions`, {
    method: "POST",
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "vidar",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new Error(`GitHub did not hand over the app (HTTP ${response.status}); start again.`);
  const data = (await response.json()) as {
    id: number;
    slug: string;
    name: string;
    owner?: { login?: string };
    html_url: string;
    pem: string;
    client_id?: string;
    client_secret?: string;
  };
  return {
    id: data.id,
    slug: data.slug,
    name: data.name,
    owner: data.owner?.login ?? "",
    htmlUrl: data.html_url,
    pem: data.pem,
    ...(data.client_id ? { clientId: data.client_id } : {}),
    ...(data.client_secret ? { clientSecret: data.client_secret } : {}),
  };
}
