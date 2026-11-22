import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const isWindows = process.platform === "win32";
/** After the shell exits, how long to wait for pipes a surviving grandchild might still hold open. */
const PIPE_DRAIN_MS = 2000;

/** The shell the `shell` tool runs, in words for the system prompt. */
export const SHELL_NAME = isWindows ? "Windows PowerShell (powershell.exe)" : "sh";

export interface ShellResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
}

/** Keeps the head and the tail of a stream within `limit` characters; the tail is where errors usually are. */
class CappedText {
  private head = "";
  private tail = "";
  private dropped = 0;
  private readonly half: number;
  constructor(limit: number) {
    this.half = Math.floor(limit / 2);
  }

  append(text: string): void {
    let rest = text;
    if (this.head.length < this.half) {
      const room = this.half - this.head.length;
      this.head += rest.slice(0, room);
      rest = rest.slice(room);
    }
    if (rest === "") return;
    this.tail += rest;
    if (this.tail.length > this.half) {
      this.dropped += this.tail.length - this.half;
      this.tail = this.tail.slice(-this.half);
    }
  }

  text(): string {
    if (this.dropped === 0) return this.head + this.tail;
    return `${this.head}\n… [${this.dropped} characters omitted] …\n${this.tail}`;
  }
}

async function collect(stream: ReadableStream<Uint8Array>, sink: CappedText): Promise<void> {
  const decoder = new TextDecoder();
  for await (const chunk of stream) sink.append(decoder.decode(chunk, { stream: true }));
  sink.append(decoder.decode());
}

async function killTree(pid: number): Promise<void> {
  if (isWindows) {
    // proc.kill() ends only powershell.exe; taskkill /T also ends everything it started.
    const killer = Bun.spawn(["taskkill", "/pid", String(pid), "/T", "/F"], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    await killer.exited;
  } else {
    try {
      // The shell runs in its own process group (detached), so the negative pid reaches its children.
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
}

/**
 * Runs one command in the project directory. Never rejects for the command's own failures: a non-zero
 * exit, a timeout or an abort come back in the result, after the whole process tree has ended.
 */
export async function runShell(
  command: string,
  options: { cwd: string; signal: AbortSignal; timeoutMs: number; outputLimit: number },
): Promise<ShellResult> {
  let script: string | undefined;
  let argv: string[];
  if (isWindows) {
    // A script file, not -Command/-EncodedCommand: with redirected pipes those print errors as CLIXML.
    script = join(tmpdir(), `cockpit-shell-${crypto.randomUUID()}.ps1`);
    const body = [
      "$ProgressPreference = 'SilentlyContinue'",
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "$OutputEncoding = [System.Text.Encoding]::UTF8",
      command,
      "$__cockpitOk = $?",
      "if (-not $__cockpitOk) { if ($LASTEXITCODE -is [int] -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE } else { exit 1 } }",
    ].join("\n");
    // The BOM makes Windows PowerShell 5.1 read the script as UTF-8 instead of the ANSI code page.
    await Bun.write(script, `\uFEFF${body}`);
    argv = ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];
    argv.push("-File", script);
  } else {
    argv = ["sh", "-c", command];
  }

  try {
    if (options.signal.aborted)
      return { exitCode: null, stdout: "", stderr: "", timedOut: false, aborted: true };
    const proc = Bun.spawn(argv, {
      cwd: options.cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      detached: !isWindows,
    });
    const stdout = new CappedText(options.outputLimit);
    const stderr = new CappedText(options.outputLimit);
    const reading = Promise.all([collect(proc.stdout, stdout), collect(proc.stderr, stderr)]).catch(
      () => undefined,
    );

    let timedOut = false;
    let aborted = false;
    let killing: Promise<void> | undefined;
    const kill = (): void => {
      killing ??= killTree(proc.pid);
    };
    const onAbort = (): void => {
      aborted = true;
      kill();
    };
    options.signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);

    const exitCode = await proc.exited;
    clearTimeout(timer);
    options.signal.removeEventListener("abort", onAbort);
    await killing;
    await Promise.race([reading, Bun.sleep(PIPE_DRAIN_MS)]);
    return {
      exitCode: timedOut || aborted ? null : exitCode,
      stdout: stdout.text(),
      stderr: stderr.text(),
      timedOut,
      aborted,
    };
  } finally {
    if (script !== undefined) await rm(script, { force: true });
  }
}
