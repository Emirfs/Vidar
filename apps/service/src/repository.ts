import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type Ack, RepositoryPage } from "@cockpit/protocol";

const exec = promisify(execFile);
const PAGE = 30;

/** Do not pass through stderr: remote URLs and credential helpers may include secrets. */
async function command(program: "git" | "gh", args: string[]): Promise<string> {
  const executable = Bun.which(program);
  if (!executable) throw new Error(`${program} is not installed on the service computer.`);
  try {
    return (
      await exec(executable, args, {
        timeout: 25_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0", GH_PAGER: "cat" },
      })
    ).stdout;
  } catch {
    throw new Error(
      program === "git"
        ? "Cannot read this repository. Check its path, ownership and output size."
        : "GitHub is unavailable. Check the service computer's gh login, repository access and rate limit.",
    );
  }
}

/** Only a canonical public host name, never a credential-bearing remote URL, reaches gh or the client. */
function githubSlug(remote: string): string {
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9-]+)\/([\w.-]+?)\/?$/i.exec(
      remote.trim(),
    );
  const name = match?.[2]?.replace(/\.git$/i, "");
  if (!match || !name || name === "." || name === "..")
    throw new Error("Set origin to a GitHub.com HTTPS or SSH repository without embedded credentials.");
  return `${match[1]}/${name}`;
}

export async function inspectRepository(
  folder: string,
  view: "changes" | "history" | "refs" | "github",
  page: number,
): Promise<NonNullable<Ack["repository"]>> {
  const git = (...args: string[]) =>
    command("git", [
      "--no-pager",
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-C",
      folder,
      ...args,
    ]);
  if (view === "github") {
    const slug = githubSlug(await git("remote", "get-url", "origin"));
    const response = await command("gh", [
      "api",
      "--hostname",
      "github.com",
      `repos/${slug}/issues?state=all&per_page=${PAGE}&page=${page + 1}`,
      "--jq",
      'map({label:(if .pull_request then "Pull request" else "Issue" end), title:("#" + (.number | tostring) + " " + .title), detail:.state, url:.html_url})',
    ]);
    const rows: unknown = JSON.parse(response);
    return RepositoryPage.parse({ view, rows, more: Array.isArray(rows) && rows.length === PAGE });
  }
  if (view === "history") {
    const log = await git(
      "log",
      "--all",
      "--date-order",
      "--no-show-signature",
      "-z",
      `--skip=${page * PAGE}`,
      `--max-count=${PAGE + 1}`,
      "--format=%h%x00%s%x00%as%x00%p",
    );
    const parts = log.split("\0");
    const rows = [];
    for (let i = 0; i + 3 < parts.length; i += 4) {
      const label = parts[i];
      const title = parts[i + 1];
      if (label === undefined || title === undefined) throw new Error("Incomplete Git history entry.");
      rows.push({ label, title, detail: `${parts[i + 2]} · ${parts[i + 3] || "root"}` });
    }
    return { view, rows: rows.slice(0, PAGE), more: rows.length > PAGE };
  }
  if (view === "refs") {
    const lines = (
      await git(
        "for-each-ref",
        "--sort=refname",
        "--format=%(refname)%09%(objectname:short)",
        "refs/heads",
        "refs/remotes",
        "refs/tags",
      )
    ).trimEnd();
    const rows = lines
      ? lines.split(/\r?\n/).map((line) => {
          const [ref, sha] = line.split("\t");
          if (!ref || !sha) throw new Error("Incomplete Git reference.");
          const [, kind, ...name] = ref.split("/");
          return {
            label: kind === "heads" ? "Branch" : kind === "tags" ? "Tag" : "Remote",
            title: name.join("/"),
            detail: sha,
          };
        })
      : [];
    return { view, rows: rows.slice(page * PAGE, (page + 1) * PAGE), more: rows.length > (page + 1) * PAGE };
  }
  const fields = (
    await git("status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=dirty")
  ).split("\0");
  const rows = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    const label = entry.slice(0, 2);
    const title = entry.slice(3);
    const previous = /[RC]/.test(label) ? fields[++i] : undefined;
    rows.push({
      label,
      title,
      detail: previous
        ? `From ${previous}`
        : label === "??"
          ? "Untracked"
          : `Index: ${label[0]?.trim() || "unchanged"} · Worktree: ${label[1]?.trim() || "unchanged"}`,
    });
  }
  return { view, rows: rows.slice(page * PAGE, (page + 1) * PAGE), more: rows.length > (page + 1) * PAGE };
}
