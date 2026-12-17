/**
 * The service's log: whatever it prints goes to stdout and stderr, which the sign-in launcher appends to
 * `service.log` in the data folder (`autostart.ts`). Every line starts with the local time, and every failed
 * chat turn, run turn, bot turn and model call writes one `failure` line, so a service that "stopped" can be
 * read back afterwards. The failure line never carries prompt text, and secrets in an error message are masked.
 * Whoever listens (`onFailure`, the service's Health) hears each failure as it is written.
 */
import type { FailureClass } from "@vidar/protocol";

/** `2026-12-15T14:03:07.123+03:00`: the local wall clock with its offset, sortable like ISO 8601. */
export function timestamp(date: Date): string {
  const pad = (n: number, width = 2) => String(Math.abs(n)).padStart(width, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}` +
    `${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`
  );
}

type ConsoleMethod = "log" | "info" | "warn" | "error" | "debug";
const METHODS: ConsoleMethod[] = ["log", "info", "warn", "error", "debug"];
const installed = new WeakSet<object>();

/**
 * Puts the time in front of every console line. The original methods still write, so the output keeps going
 * to stdout and stderr and the launcher's `>> service.log` redirect keeps working.
 */
export function installTimestamps(
  target: Pick<Console, ConsoleMethod> = console,
  now: () => Date = () => new Date(),
): void {
  if (installed.has(target)) return;
  installed.add(target);
  for (const method of METHODS) {
    const original = target[method].bind(target);
    target[method] = (...args: unknown[]) => {
      const stamp = timestamp(now());
      // A string first argument keeps its place, so format specifiers (`%s`) still apply to what follows.
      if (typeof args[0] === "string") original(`${stamp} ${args[0]}`, ...args.slice(1));
      else original(stamp, ...args);
    };
  }
}

/** Longest message a failure line keeps; a provider's error page should not fill the log. */
const MAX_MESSAGE = 500;

const SECRETS: [RegExp, string][] = [
  // `Authorization: Bearer …`, `Basic …`
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 ***"],
  // `api_key=…`, `"token": "…"`, `x-api-key: …`, `password=…`
  [
    /\b((?:x-)?api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi,
    "$1$2***",
  ],
  // Provider keys: `sk-ant-…`, `sk-proj-…`, `xoxb-…`, `ghp_…`
  [/\b(?:sk|xox[abp]|gh[pousr])[-_][A-Za-z0-9_-]{8,}/g, "***"],
  // JSON Web Tokens and any other long opaque run (a Telegram bot token's tail, a session id).
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, "***"],
  [/[A-Za-z0-9_+/-]{32,}={0,2}/g, "***"],
];

/** The error message as one short line, with anything that looks like a credential masked. */
export function redact(message: string): string {
  let text = message.replace(/\s+/g, " ").trim();
  for (const [pattern, replacement] of SECRETS) text = text.replace(pattern, replacement);
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE - 1)}…` : text;
}

/** One failure, as the log line names it. */
export interface FailureLog {
  /** What failed: a chat's turn, a run's turn, a bot's turn, or a single model call. */
  kind: "chat" | "run" | "bot" | "model";
  /** The chat, run or bot id; a model call's session id. */
  id: string;
  engine?: string;
  /** A `provider/model` reference, or a bare model id when `provider` is given. */
  model?: string;
  provider?: string;
  class: FailureClass;
  message: string;
  /** Anything else worth reading in one word (`retrying`, `attempt=2`, `gave-up`). */
  note?: string;
}

/** `failure kind=run id=r1 engine=vidar provider=anthropic model=claude-x class=auth message="…"` */
export function failureLine(failure: FailureLog): string {
  let { provider, model } = failure;
  if (provider === undefined && model !== undefined) {
    const slash = model.indexOf("/");
    if (slash > 0) {
      provider = model.slice(0, slash);
      model = model.slice(slash + 1);
    }
  }
  const fields: [string, string | undefined][] = [
    ["kind", failure.kind],
    ["id", failure.id],
    ["engine", failure.engine],
    ["provider", provider],
    ["model", model],
    ["class", failure.class],
  ];
  const head = fields
    .filter((field): field is [string, string] => field[1] !== undefined && field[1] !== "")
    .map(([key, value]) => `${key}=${value.replace(/\s+/g, "_")}`)
    .join(" ");
  const note = failure.note ? ` ${failure.note}` : "";
  return `failure ${head}${note} message=${JSON.stringify(redact(failure.message))}`;
}

type FailureListener = (failure: FailureLog) => void;
const failureListeners = new Set<FailureListener>();

/** Hears every failure `logFailure` writes from now on; the returned function stops it. */
export function onFailure(listener: FailureListener): () => void {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}

/** Writes the failure's line to stderr (time in front once `installTimestamps` ran) and tells the listeners. */
export function logFailure(failure: FailureLog, write: (line: string) => void = console.error): void {
  write(failureLine(failure));
  for (const listener of failureListeners) listener(failure);
}
