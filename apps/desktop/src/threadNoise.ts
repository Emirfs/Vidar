/**
 * What a thread folds or shortens so the conversation shows: rendering only (ADR 0003), the service stores
 * every line as it came.
 *
 * A device's chat gets a note for each board event worth telling (`deviceEventText` in the service). A board
 * on the bench is plugged in and out, or drops off Wi-Fi and comes back, many times an hour, so a run of
 * those notes of one kind folds into one line with a count and the time span; the lines open under it.
 */

/** Board news a run folds: the USB port, and the board coming online or going offline. */
export type NewsKind = "usb" | "presence";
export type NewsState = "plugged" | "unplugged" | "online" | "offline";

export interface News {
  kind: NewsKind;
  state: NewsState;
}

const USB = /: a computer was (connected to|disconnected from) its USB port\.$/;
const ONLINE = / is online: Wi-Fi /;
const OFFLINE = / is offline: nothing from it for /;

/** The board news a note tells, read from the service's wording; undefined for any other note. */
export function newsOf(text: string): News | undefined {
  const usb = USB.exec(text);
  if (usb) return { kind: "usb", state: usb[1] === "connected to" ? "plugged" : "unplugged" };
  if (ONLINE.test(text)) return { kind: "presence", state: "online" };
  if (OFFLINE.test(text)) return { kind: "presence", state: "offline" };
  return undefined;
}

interface Line {
  role: string;
  text: string;
  at: string;
}

/** Notes of one kind in a row, in order. */
export interface NewsRun<M extends Line> {
  kind: NewsKind;
  lines: readonly M[];
  /** The state of each line, in order. */
  states: readonly NewsState[];
}

export type ThreadItem<M extends Line> =
  | { message: M; run?: undefined }
  | { run: NewsRun<M>; message?: undefined };

/**
 * The thread's shown messages with each run of `min` or more same-kind news notes folded into one item.
 * Any other message (a note of another kind included) ends the run; a shorter run stays as it is.
 */
export function foldNews<M extends Line>(messages: readonly M[], min = 2): ThreadItem<M>[] {
  const items: ThreadItem<M>[] = [];
  let run: { kind: NewsKind; lines: M[]; states: NewsState[] } | undefined;
  const close = () => {
    if (!run) return;
    if (run.lines.length >= min) items.push({ run });
    else for (const message of run.lines) items.push({ message });
    run = undefined;
  };
  for (const message of messages) {
    const news = message.role === "note" ? newsOf(message.text) : undefined;
    if (news && run?.kind === news.kind) {
      run.lines.push(message);
      run.states.push(news.state);
      continue;
    }
    close();
    if (news) run = { kind: news.kind, lines: [message], states: [news.state] };
    else items.push({ message });
  }
  close();
  return items;
}

/** The longest reason a failed tool row shows; the whole output is one click away. */
const REASON_CHARS = 160;
/** Lines of a stderr that say where, not what: a traceback's head, PowerShell's position lines, pip's notices. */
const NOISE =
  /^(Traceback \(most recent call last\):|.*: Traceback \(most recent call last\):|At .+ char:\d+|\+ |\[notice\]|File "|~+$)/;
/** A Python exception line, `TimeoutError: no reply`, the line that names what went wrong. */
const EXCEPTION = /^[A-Za-z_][\w.]*(Error|Exception|Interrupt|Exit)\b(:|$)/;

const shorten = (line: string): string =>
  line.length > REASON_CHARS ? `${line.slice(0, REASON_CHARS - 1).trimEnd()}…` : line;

/**
 * One line that says why a tool call failed, from its output: a stop, the error a stderr ends with, the
 * exit code, or a tool's own error text (`error` of a JSON reply). Undefined when the output says nothing.
 */
export function failureReason(output: string): string | undefined {
  const text = output.trim();
  if (text === "") return undefined;
  // The shell tool's output: stdout, `[stderr]` and its lines, then a bracketed end line (`tools.ts`).
  const stopped = /\[(Stopped[^\]]*)\]\s*$/.exec(text);
  if (stopped) return shorten((stopped[1] as string).replace(/; the output so far is above$/, ""));
  const stderr = /\[stderr\]\r?\n/.exec(text);
  if (stderr) {
    const lines = text
      .slice(stderr.index + stderr[0].length)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !/^\[(Exit code|Full stderr)/.test(line));
    const exception = lines.findLast((line) => EXCEPTION.test(line.replace(/^\w+ : /, "")));
    const said = exception ?? lines.find((line) => !NOISE.test(line));
    if (said) return shorten(said.replace(/^\w+ : /, ""));
  }
  const exit = /\[(Exit code -?\d+)\]\s*$/.exec(text);
  if (exit) return exit[1];
  if (text.startsWith("{")) {
    try {
      const reply = JSON.parse(text) as Record<string, unknown>;
      const said = reply.error ?? reply.message;
      if (typeof said === "string" && said.trim() !== "") return shorten(said.trim());
    } catch {
      // Not JSON after all: its first line below.
    }
  }
  const first = text.split(/\r?\n/, 1)[0]?.trim();
  return first ? shorten(first) : undefined;
}
