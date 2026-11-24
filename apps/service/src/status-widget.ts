/**
 * The status bar widget (F9): a command the owner chose, run by the service every interval in the platform
 * shell (the harness's `runShell`: PowerShell on Windows, `sh` elsewhere) in the home folder. The first
 * non-empty line of its output is what the status bar shows; a failed run keeps the last good line and says
 * why. The setting is a `ui_state` value; only the owner sees the widget.
 */
import { runShell, type ShellResult } from "@cockpit/harness";
import type { StatusWidgetView } from "@cockpit/protocol";
import type { ServiceDatabase } from "./db.ts";

const KEY = "status_widget";
const WIDGET_TIMEOUT_MS = 10_000;
/** The status bar has room for a short line; the rest of a long one is cut. */
const TEXT_CHARS = 120;
const OUTPUT_LIMIT = 8_000;

interface Setting {
  command: string;
  intervalSeconds: number;
}

const firstLine = (output: string) =>
  output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "")
    ?.slice(0, TEXT_CHARS) ?? "";

export class StatusWidget {
  readonly #db: ServiceDatabase;
  readonly #cwd: string;
  readonly #changed: () => void;
  #setting: Setting | undefined;
  #last: { text?: string; error?: string; at?: string } = {};
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Ends the command in progress when the setting changes or the service stops. */
  #abort: AbortController | undefined;
  #running = false;

  constructor(options: { db: ServiceDatabase; cwd: string; changed: () => void }) {
    this.#db = options.db;
    this.#cwd = options.cwd;
    this.#changed = options.changed;
    const stored = options.db.getUiValue(KEY) as Partial<Setting> | undefined;
    if (typeof stored?.command === "string" && stored.command && typeof stored.intervalSeconds === "number")
      this.#setting = { command: stored.command, intervalSeconds: stored.intervalSeconds };
  }

  /** Undefined while the widget is off. */
  view(): StatusWidgetView | undefined {
    return this.#setting && { ...this.#setting, ...this.#last };
  }

  start(): void {
    this.#running = true;
    if (this.#setting) this.#schedule(0);
  }

  stop(): void {
    this.#running = false;
    this.#halt();
  }

  /** An empty command turns the widget off; any change runs the new command at once. */
  set(setting: Setting): void {
    const command = setting.command.trim();
    this.#halt();
    this.#last = {};
    if (command) {
      this.#setting = { command, intervalSeconds: setting.intervalSeconds };
      this.#db.setUiValue(KEY, this.#setting);
      if (this.#running) this.#schedule(0);
    } else {
      this.#setting = undefined;
      this.#db.deleteUiValue(KEY);
    }
    this.#changed();
  }

  #halt(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#abort?.abort();
    this.#abort = undefined;
  }

  #schedule(delayMs: number): void {
    this.#timer = setTimeout(() => void this.#tick(), delayMs);
  }

  async #tick(): Promise<void> {
    const setting = this.#setting;
    if (!setting) return;
    const abort = new AbortController();
    this.#abort = abort;
    let result: ShellResult | undefined;
    let failure: string | undefined;
    try {
      result = await runShell(setting.command, {
        cwd: this.#cwd,
        signal: abort.signal,
        timeoutMs: WIDGET_TIMEOUT_MS,
        outputLimit: OUTPUT_LIMIT,
      });
    } catch (error) {
      failure = `Could not run the command: ${error instanceof Error ? error.message : String(error)}`;
    }
    // Turned off, changed or stopped meanwhile: this result is for a setting that no longer applies.
    if (abort.signal.aborted || this.#abort !== abort) return;
    this.#abort = undefined;
    const at = new Date().toISOString();
    if (result?.timedOut) failure = `Timed out after ${WIDGET_TIMEOUT_MS / 1000} s`;
    else if (result && result.exitCode !== 0) {
      // PowerShell names the temporary script the harness wrote in front of each error.
      const reason = firstLine(result.stderr.replace(/^.*?\.ps1 : /m, "")) || firstLine(result.stdout);
      failure = `Exited with code ${result.exitCode}${reason ? `: ${reason}` : ""}`;
    }
    if (result && failure === undefined) this.#last = { text: firstLine(result.stdout), at };
    else {
      const { text } = this.#last;
      this.#last = { ...(text === undefined ? {} : { text }), error: failure ?? "The command failed.", at };
    }
    this.#changed();
    if (this.#running) this.#schedule(setting.intervalSeconds * 1000);
  }
}
