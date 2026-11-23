import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type Ack, RepositoryPage } from "@cockpit/protocol";

const exec = promisify(execFile);
const PAGE = 30;
type Page = NonNullable<Ack["repository"]>;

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
  } catch (error) {
    if (program === "gh" && error instanceof Error && "stderr" in error && typeof error.stderr === "string") {
      const stderr = error.stderr;
      if (/rate limit/i.test(stderr))
        throw new Error("GitHub API rate limit reached. Check API quota before retrying.");
      if (/HTTP 401|gh auth login|GH_TOKEN/i.test(stderr))
        throw new Error("Sign in to gh on the service computer.");
      if (/HTTP (403|404)/i.test(stderr))
        throw new Error("GitHub denied access or could not find this resource.");
      if (/connect|resolve host|network|timeout/i.test(stderr))
        throw new Error("Cannot reach GitHub. Check the service computer's network.");
    }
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
  view: Page["view"],
  page: number,
  pullNumber?: number,
  treeId?: string,
): Promise<Page> {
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
  if (view === "tree") {
    if (!treeId || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(treeId))
      throw new Error("Select a folder from repository history.");
    const fields = (await git("ls-tree", "-z", treeId)).split("\0");
    if (fields.at(-1) === "") fields.pop();
    const rows = fields.slice(page * PAGE, (page + 1) * PAGE).map((field) => {
      const tab = field.indexOf("\t");
      const [mode, type, id] = field.slice(0, tab).split(" ");
      if (tab < 0 || !mode || !type || !id) throw new Error("Incomplete Git tree entry.");
      return {
        label:
          type === "tree"
            ? "folder"
            : mode === "120000"
              ? "symlink"
              : type === "commit"
                ? "submodule"
                : "file",
        title: field.slice(tab + 1),
        detail: `${mode} · ${id}`,
        ...(type === "tree" ? { treeId: id } : {}),
      };
    });
    return { view, rows, more: fields.length > (page + 1) * PAGE };
  }
  if (view === "worktrees") {
    const records = (await git("worktree", "list", "--porcelain", "-z")).split("\0\0").filter(Boolean);
    const rows = records.slice(page * PAGE, (page + 1) * PAGE).map((record) => {
      const [location, ...fields] = record.split("\0");
      if (!location?.startsWith("worktree ")) throw new Error("Incomplete Git worktree record.");
      const branch = fields
        .find((field) => field.startsWith("branch "))
        ?.slice(7)
        .replace(/^refs\/heads\//, "");
      const sha = fields.find((field) => field.startsWith("HEAD "))?.slice(5, 17);
      const detail = [
        branch,
        sha && !/^0+$/.test(sha) ? sha : undefined,
        ...fields.filter((field) => /^(locked|prunable)( |$)/.test(field)),
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        label: fields.includes("bare") ? "Bare" : branch ? "Branch" : "Detached",
        title: location.slice(9),
        detail,
      };
    });
    return { view, rows, more: records.length > (page + 1) * PAGE };
  }
  if (view === "stashes" || view === "reflog") {
    const fields = (
      await git(
        ...(view === "stashes" ? ["stash", "list"] : ["reflog", "show", "--all"]),
        `--skip=${page * PAGE}`,
        `--max-count=${PAGE + 1}`,
        "--no-show-signature",
        "-z",
        "--format=%gd%x00%gs%x00%h",
      )
    ).split("\0");
    const rows = [];
    for (let i = 0; i + 2 < fields.length; i += 3) {
      const [label, subject, detail] = [fields[i], fields[i + 1], fields[i + 2]];
      if (!label || subject === undefined || !detail) throw new Error("Incomplete Git reference update.");
      // A clone or fetch reflog message can include the original remote URL.
      const title =
        view === "reflog" && /^(?:clone|fetch|pull)(?=[: ])/i.test(subject)
          ? (subject.split(/[: ]/, 1)[0] ?? "Remote update")
          : subject;
      rows.push({ label, title, detail });
    }
    return { view, rows: rows.slice(0, PAGE), more: rows.length > PAGE };
  }
  if (view !== "changes" && view !== "history" && view !== "refs") {
    const slug = githubSlug(await git("remote", "get-url", "origin"));
    const api = (path: string, filter: string) =>
      command("gh", ["api", "--hostname", "github.com", path, "--jq", filter]);
    const pagination = `per_page=${PAGE}&page=${page + 1}`;
    const root = `repos/${slug}`;
    let response: string;
    if (view === "apiQuota") {
      response = await api(
        "rate_limit",
        '.resources | to_entries | map({label:"API", title:.key, detail:("\\(.value.remaining) of \\(.value.limit) requests remaining · reset \\(.value.reset | todateiso8601)")})',
      );
    } else if (view === "github") {
      response = await api(
        `${root}/issues?state=all&${pagination}`,
        'map({label:(if .pull_request then "Pull request" else "Issue" end), title:("#" + (.number | tostring) + " " + .title), detail:.state, url:.html_url} + (if .pull_request then {pullNumber:.number} else {} end))',
      );
    } else {
      if (!Number.isSafeInteger(pullNumber) || !pullNumber || pullNumber <= 0)
        throw new Error("Select a pull request first.");
      const pr = `${root}/pulls/${pullNumber}`;
      if (view === "files") {
        response = await api(
          `${pr}/files?${pagination}`,
          'map({label:.status,title:.filename,detail:("+\\(.additions) / -\\(.deletions)" + (if .previous_filename then " · from " + .previous_filename else "" end))})',
        );
      } else if (view === "reviews") {
        response = await api(
          `${pr}/reviews?${pagination}`,
          'map({label:.state,title:(.user.login // "Deleted account"),detail:((.submitted_at // "Pending") + (if .body != "" and .body != null then " · " + .body[0:400] else "" end))})',
        );
      } else {
        const sha = (await api(pr, ".head.sha")).trim();
        if (!/^[a-f0-9]{40}$/i.test(sha)) throw new Error("GitHub did not return the pull request head.");
        response =
          view === "checks"
            ? await api(
                `${root}/commits/${sha}/check-runs?${pagination}`,
                '.check_runs | map({label:(.conclusion // .status),title:.name,detail:((.app.name // "Check") + " · " + (.completed_at // .started_at // "Queued"))})',
              )
            : await api(
                `${root}/commits/${sha}/statuses?${pagination}`,
                "map({label:.state,title:.context,detail:(.description // .updated_at)})",
              );
      }
    }
    const rows: unknown = JSON.parse(response);
    return RepositoryPage.parse({
      view,
      rows,
      more: view !== "apiQuota" && Array.isArray(rows) && rows.length === PAGE,
    });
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
      "--format=%h%x00%s%x00%as%x00%p%x00%T",
    );
    const parts = log.split("\0");
    const rows = [];
    for (let i = 0; i + 4 < parts.length; i += 5) {
      const label = parts[i];
      const title = parts[i + 1];
      if (label === undefined || title === undefined) throw new Error("Incomplete Git history entry.");
      rows.push({
        label,
        title,
        detail: `${parts[i + 2]} · ${parts[i + 3] || "root"}`,
        treeId: parts[i + 4],
      });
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
    await git("status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=none")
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
