import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Ack, type ClientRequest, RepositoryPage } from "@cockpit/protocol";
import { gitArgs, spawnText } from "./git-process.ts";

const PAGE = 30;
/** Diff and blame pages are lines, read in bigger steps than lists. */
const LINE_PAGE = 200;
type Page = NonNullable<Ack["repository"]>;
type Row = Page["rows"][number];
export type InspectQuery = Pick<
  Extract<ClientRequest, { type: "project_inspect" }>,
  "view" | "page" | "pullNumber" | "treeId" | "commit" | "path" | "text" | "side"
>;

/** Rows for a unified diff: one per line, with old and new line numbers from the hunk headers. */
function diffRows(patch: string): Row[] {
  const rows: Row[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  /** Hunks so far; `hunk N` (1-based) in a header row's detail is what Stage hunk sends back as N - 1. */
  let hunks = 0;
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      rows.push({ label: "@@", title: line, detail: `hunk ${++hunks}` });
    } else if (line.startsWith("diff --git ")) {
      inHunk = false;
      rows.push({ label: "file", title: line.slice(11), detail: "" });
    } else if (inHunk && line.startsWith("+")) {
      rows.push({ label: "+", title: line.slice(1), detail: `new ${newLine++}` });
    } else if (inHunk && line.startsWith("-")) {
      rows.push({ label: "-", title: line.slice(1), detail: `old ${oldLine++}` });
    } else if (inHunk && line.startsWith(" ")) {
      rows.push({ label: " ", title: line.slice(1), detail: `${oldLine++} → ${newLine++}` });
    } else {
      rows.push({ label: "info", title: line, detail: "" });
    }
  }
  return rows;
}

/** Rows for `git blame --porcelain`: each line with the commit that last changed it. */
function blameRows(porcelain: string): Row[] {
  const rows: Row[] = [];
  const commits = new Map<string, { author: string; date: string; summary: string }>();
  let current: { sha: string; line: number } | undefined;
  let fields: Record<string, string> = {};
  for (const line of porcelain.split("\n")) {
    const header = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+)/.exec(line);
    if (header?.[1] && header[2]) {
      current = { sha: header[1], line: Number(header[2]) };
      fields = {};
    } else if (line.startsWith("\t") && current) {
      const known = commits.get(current.sha) ?? {
        author: fields.author ?? "Unknown",
        date: fields["author-time"]
          ? new Date(Number(fields["author-time"]) * 1000).toISOString().slice(0, 10)
          : "",
        summary: fields.summary ?? "",
      };
      commits.set(current.sha, known);
      rows.push({
        label: current.sha.slice(0, 8),
        title: line.slice(1),
        detail: `line ${current.line} · ${known.author} · ${known.date} · ${known.summary}`,
        ...(/^0+$/.test(current.sha) ? {} : { commit: current.sha }),
      });
      current = undefined;
    } else if (current) {
      const space = line.indexOf(" ");
      if (space > 0) fields[line.slice(0, space)] = line.slice(space + 1);
    }
  }
  return rows;
}

function need<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}

/**
 * Do not pass through stderr: remote URLs and credential helpers may include secrets. `noMatchExit` is an
 * exit code that means "nothing found" (1 for `git grep`): its empty output is the answer, not an error.
 */
async function command(
  program: "git" | "gh",
  args: string[],
  noMatchExit?: number,
  failure?: string,
): Promise<string> {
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
    if (noMatchExit !== undefined && error instanceof Error && "code" in error && error.code === noMatchExit)
      return "";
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
      failure ??
        (program === "git"
          ? "Cannot read this repository. Check its path, ownership and output size."
          : "GitHub is unavailable. Check the service computer's gh login, repository access and rate limit."),
    );
  }
  throw new Error(
    failure ??
      (program === "git"
        ? "Cannot read this repository. Check its path and ownership."
        : "GitHub is unavailable. Check the service computer's gh login, repository access and rate limit."),
  );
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

export type RepositoryChange = Extract<ClientRequest, { type: "project_git" }>["change"];

/**
 * The diff a hunk is taken from: working tree against index (`worktree`) or index against HEAD (`index`).
 * The inspector shows exactly this output, so a hunk's position means the same on both sides.
 */
export const sideDiff = (side: "worktree" | "index", path: string) => [
  "diff",
  ...(side === "index" ? ["--cached"] : []),
  "--no-color",
  "--no-ext-diff",
  "--",
  path,
];

/**
 * The patch for one hunk of a single-file diff: the file header and that hunk only. Undefined when the
 * hunk at `index` is not the one whose header line the user saw (the file changed in between).
 */
export function hunkPatch(diff: string, index: number, header: string): string | undefined {
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  // A conflicted file shows a combined diff (`diff --cc`, `@@@`): resolve it as a whole instead.
  if (lines[0]?.startsWith("diff --cc")) return undefined;
  const starts = lines.flatMap((line, i) => (/^@@ -\d/.test(line) ? [i] : []));
  const start = starts[index];
  const first = starts[0];
  if (start === undefined || first === undefined || lines[start] !== header) return undefined;
  return [...lines.slice(0, first), ...lines.slice(start, starts[index + 1] ?? lines.length), ""].join("\n");
}

/**
 * Stages or unstages one file or hunk, takes one side of a conflict, or commits what is staged, in the
 * project's own repository. Local only: nothing is fetched, pushed or rewritten, and the repository's
 * hooks run as they would for the user.
 */
export async function changeRepository(folder: string, change: RepositoryChange): Promise<void> {
  const refused =
    "Git refused the change. Check the repository on the service computer (a hook, a conflict, or a missing user.name or user.email).";
  const git = (...args: string[]) => command("git", gitArgs(folder, args), undefined, refused);
  switch (change.action) {
    case "stage":
      await git("add", "--", change.path);
      return;
    case "unstage": {
      // Before the first commit there is no HEAD to restore from: the file just leaves the index.
      const head = await command("git", gitArgs(folder, ["rev-parse", "--verify", "-q", "HEAD"]), 1, refused);
      if (head.trim()) await git("restore", "--staged", "--", change.path);
      else await git("rm", "--cached", "-q", "--", change.path);
      return;
    }
    case "stage_hunk":
    case "unstage_hunk": {
      const staging = change.action === "stage_hunk";
      const patch = hunkPatch(
        await git(...sideDiff(staging ? "worktree" : "index", change.path)),
        change.index,
        change.header,
      );
      if (!patch) throw new Error("The file changed since this hunk was shown. Refresh and try again.");
      // `git apply` reads the patch from a file: no shell, and the patch never becomes an argument.
      const dir = mkdtempSync(join(tmpdir(), "cockpit-hunk-"));
      try {
        const file = join(dir, "hunk.patch");
        writeFileSync(file, patch);
        await git("apply", "--cached", ...(staging ? [] : ["--reverse"]), "--whitespace=nowarn", file);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return;
    }
    case "resolve": {
      const conflicted = (await git("diff", "--name-only", "--diff-filter=U", "-z")).split("\0");
      if (!conflicted.includes(change.path)) throw new Error("This file has no unresolved conflict.");
      await git("checkout", `--${change.side}`, "--", change.path);
      await git("add", "--", change.path);
      return;
    }
    case "commit":
      if (!(await git("diff", "--cached", "--name-only", "-z")))
        throw new Error("Nothing is staged. Stage a change first.");
      await git("commit", "-q", "-m", change.message);
      return;
  }
}

export async function inspectRepository(folder: string, query: InspectQuery): Promise<Page> {
  const { view, page, pullNumber, treeId } = query;
  const git = (...args: string[]) => command("git", gitArgs(folder, args));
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
  if (view === "diff" || view === "commit" || view === "blame") {
    const output =
      view === "diff"
        ? query.side
          ? await git(...sideDiff(query.side, need(query.path, "Select a changed file.")))
          : await git(
              "diff",
              "--no-color",
              "--no-ext-diff",
              "--find-renames",
              "HEAD",
              "--",
              need(query.path, "Select a changed file."),
            )
        : view === "commit"
          ? await git(
              "show",
              "--no-color",
              "--no-ext-diff",
              "--no-show-signature",
              "--find-renames",
              "--format=commit %H%nAuthor: %an%nDate: %aI%n%n%B",
              need(query.commit, "Select a commit from history."),
            )
          : await git(
              "blame",
              "--porcelain",
              need(query.commit, "Select a file from a revision."),
              "--",
              need(query.path, "Select a file from a revision."),
            );
    const rows = view === "blame" ? blameRows(output) : diffRows(output);
    return {
      view,
      rows: rows.slice(page * LINE_PAGE, (page + 1) * LINE_PAGE),
      more: rows.length > (page + 1) * LINE_PAGE,
    };
  }
  if (view === "search") {
    const text = need(query.text, "Type at least two characters to search for.");
    const head = (await git("rev-parse", "--verify", "HEAD^{commit}")).trim();
    const output = await command(
      "git",
      gitArgs(folder, ["grep", "-n", "-I", "-z", "--no-color", "--full-name", "-F", "-e", text, head, "--"]),
      1,
    );
    const rows: Row[] = [];
    for (const record of output.split("\n")) {
      const [location, line, ...content] = record.split("\0");
      if (!location || !line) continue;
      const path = location.slice(head.length + 1);
      rows.push({
        label: `${path}:${line}`,
        title: content.join("\0"),
        detail: `line ${line}`,
        commit: head,
        path,
      });
    }
    return { view, rows: rows.slice(page * PAGE, (page + 1) * PAGE), more: rows.length > (page + 1) * PAGE };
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
      "--format=%H%x00%h%x00%s%x00%as%x00%P%x00%T",
    );
    const parts = log.split("\0");
    const rows: Row[] = [];
    for (let i = 0; i + 5 < parts.length; i += 6) {
      const [commit, label, title, date, parents = "", tree] = parts.slice(i, i + 6);
      if (!commit || !label || title === undefined || !tree) throw new Error("Incomplete Git history entry.");
      const parentIds = parents.split(" ").filter(Boolean);
      rows.push({
        label,
        title,
        detail: `${date} · ${parentIds.map((p) => p.slice(0, label.length)).join(" ") || "root"}`,
        treeId: tree,
        commit,
        parents: parentIds,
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
      path: title,
      detail: previous
        ? `From ${previous}`
        : label === "??"
          ? "Untracked"
          : `Index: ${label[0]?.trim() || "unchanged"} · Worktree: ${label[1]?.trim() || "unchanged"}`,
    });
  }
  return { view, rows: rows.slice(page * PAGE, (page + 1) * PAGE), more: rows.length > (page + 1) * PAGE };
}
