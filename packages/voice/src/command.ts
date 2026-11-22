/**
 * Running the programs voice depends on (ffmpeg, whisper.cpp, PowerShell). A command is an argument list
 * whose first entries name the program, so tests can swap a program for `bun stub.ts`.
 */

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type RunCommand = (
  argv: readonly string[],
  options?: { timeoutMs?: number },
) => Promise<CommandResult>;

/** Runs a program without a console window and collects its output. */
export const runCommand: RunCommand = async (argv, options = {}) => {
  const proc = Bun.spawn([...argv], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    ...(options.timeoutMs === undefined ? {} : { timeout: options.timeoutMs, killSignal: "SIGKILL" }),
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
};

export class VoiceError extends Error {}

/** Runs `argv` and throws with the program's last words when it fails. */
export async function mustRun(
  run: RunCommand,
  argv: readonly string[],
  what: string,
  timeoutMs: number,
): Promise<CommandResult> {
  let result: CommandResult;
  try {
    result = await run(argv, { timeoutMs });
  } catch (error) {
    throw new VoiceError(
      `${what} could not start: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (result.code !== 0) {
    const last = (result.stderr.trim() || result.stdout.trim()).split(/\r?\n/).at(-1) ?? "";
    throw new VoiceError(`${what} failed (exit ${result.code})${last ? `: ${last}` : "."}`);
  }
  return result;
}
