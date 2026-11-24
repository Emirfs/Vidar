/**
 * Runs `git` (and `gh`) for the repository inspector and the Git client: an argument array, never a
 * shell string, and no timeout or output limit (the user's rule: their work is never cut short). A caller
 * that may stop a command passes an `AbortSignal`.
 */

export interface Finished {
  code: number;
  stdout: string;
  stderr: string;
  /** The signal stopped it; `code` is then whatever the killed process returned. */
  cancelled: boolean;
}

/** Ends a process and, on Windows, the programs it started (`git fetch` runs `git-remote-https`, ssh). */
function stop(child: Bun.Subprocess): void {
  if (process.platform === "win32")
    Bun.spawn(["taskkill", "/pid", String(child.pid), "/t", "/f"], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
  child.kill();
}

export async function spawnText(
  program: "git" | "gh",
  args: string[],
  options: { env?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<Finished> {
  const executable = Bun.which(program);
  if (!executable) throw new Error(`${program} is not installed on the service computer.`);
  const { signal } = options;
  if (signal?.aborted) return { code: -1, stdout: "", stderr: "", cancelled: true };
  const child = Bun.spawn([executable, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    env: { ...process.env, ...options.env },
  });
  let cancelled = false;
  const onAbort = () => {
    cancelled = true;
    stop(child);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr, cancelled };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Options every read of a repository gets: no pager, no lock taken for a refresh, paths printed as-is. */
export const gitArgs = (folder: string, args: string[]) => [
  "--no-pager",
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.quotePath=false",
  "-C",
  folder,
  ...args,
];

/** Masks the credentials of `scheme://user:secret@host` URLs in Git's output before anyone sees it. */
export const redact = (text: string) => text.replace(/\b([a-z][\w+.-]*:\/\/)[^\s/@]+@/gi, "$1***@");
