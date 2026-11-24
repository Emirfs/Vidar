/**
 * The Git client of a project (Fork-like): reads refs, graph pages, commits and diffs, and runs the
 * actions the page offers as real `git` commands in the project's folder. Hooks run as for the user, Git
 * may use the user's credential helper, and nothing is ever asked of a terminal: no prompt, no editor
 * (`GIT_EDITOR=:` keeps Git's prepared message). No timeout: a slow fetch is stopped by `cancel`.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  GitAction,
  GitChangedFile,
  GitCommitDetail,
  GitCommitRow,
  GitDiff,
  GitOverview,
  GitQuery,
  GitReply,
  GitSequence,
} from "@cockpit/protocol";
import { gitArgs, redact, spawnText } from "./git-process.ts";
import { hunkPatch, sideDiff } from "./repository.ts";

/** Commits per graph page; the client asks for the next page as the user scrolls. */
export const LOG_PAGE = 200;

const READ_ENV = { GIT_TERMINAL_PROMPT: "0" };
const RUN_ENV = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_EDITOR: ":",
  GIT_SEQUENCE_EDITOR: ":",
  GIT_MERGE_AUTOEDIT: "no",
};
const FIELD = "\x1f";

/** Reads from the repository; `ok` lists exit codes that are answers rather than failures. */
async function read(folder: string, args: string[], ok: readonly number[] = [0]): Promise<string> {
  const result = await spawnText("git", gitArgs(folder, args), { env: READ_ENV });
  if (ok.includes(result.code)) return result.stdout;
  throw new Error(redact(result.stderr.trim()) || `git ${args[0]} failed (exit ${result.code}).`);
}

/** The operation stopped half-way in this work tree, from the files Git keeps while it waits. */
function sequenceIn(gitDir: string): GitSequence | undefined {
  if (existsSync(join(gitDir, "rebase-merge")) || existsSync(join(gitDir, "rebase-apply"))) return "rebase";
  if (existsSync(join(gitDir, "MERGE_HEAD"))) return "merge";
  if (existsSync(join(gitDir, "CHERRY_PICK_HEAD"))) return "cherry-pick";
  if (existsSync(join(gitDir, "REVERT_HEAD"))) return "revert";
  return undefined;
}

const records = (text: string) => text.split("\n").filter(Boolean);

async function overview(folder: string): Promise<GitOverview> {
  const [
    branch,
    head,
    gitDir,
    top,
    heads,
    remoteRefs,
    remoteNames,
    tagRefs,
    stashList,
    worktreeList,
    status,
  ] = await Promise.all([
    read(folder, ["symbolic-ref", "-q", "--short", "HEAD"], [0, 1]),
    read(folder, ["rev-parse", "--verify", "-q", "HEAD^{commit}"], [0, 1]),
    read(folder, ["rev-parse", "--absolute-git-dir"]),
    read(folder, ["rev-parse", "--show-toplevel"], [0, 128]),
    read(folder, [
      "for-each-ref",
      "--format=%(refname)%00%(objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(HEAD)",
      "refs/heads",
    ]),
    read(folder, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", "refs/remotes"]),
    read(folder, ["remote"]),
    read(folder, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(*objectname)", "refs/tags"]),
    read(folder, ["stash", "list", "-z", `--format=%gd${FIELD}%H${FIELD}%gs`]),
    read(folder, ["worktree", "list", "--porcelain", "-z"]),
    read(folder, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
  ]);

  const branches = records(heads).map((line) => {
    const [ref = "", commit = "", upstream = "", track = "", current = ""] = line.split("\0");
    return {
      name: ref.replace(/^refs\/heads\//, ""),
      commit,
      current: current === "*",
      ...(upstream ? { upstream } : {}),
      ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
      behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
      gone: track === "gone",
    };
  });

  // A remote's name may hold `/`: the longest remote that prefixes a ref owns it.
  const names = records(remoteNames)
    .map((name) => name.trim())
    .sort((a, b) => b.length - a.length);
  const remotes = new Map(names.map((name) => [name, [] as { name: string; commit: string }[]]));
  for (const line of records(remoteRefs)) {
    const [ref = "", commit = "", symref = ""] = line.split("\0");
    if (symref) continue;
    const name = ref.replace(/^refs\/remotes\//, "");
    const owner = names.find((remote) => name.startsWith(`${remote}/`));
    if (owner) remotes.get(owner)?.push({ name, commit });
  }

  const tags = records(tagRefs).map((line) => {
    const [ref = "", object = "", peeled = ""] = line.split("\0");
    return { name: ref.replace(/^refs\/tags\//, ""), commit: peeled || object };
  });

  const stashes = stashList
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const [name = "", commit = "", message = ""] = record.split(FIELD);
      return { index: Number(/\{(\d+)\}/.exec(name)?.[1] ?? 0), commit, message };
    });

  // Git prints forward slashes; the top level may differ only in slashes and, on Windows, case.
  const normalize = (path: string) => path.replaceAll("\\", "/").replace(/\/$/, "").toLowerCase();
  const here = top.trim() ? normalize(top.trim()) : undefined;
  const worktrees = worktreeList
    .split("\0\0")
    .filter(Boolean)
    .map((record) => {
      const fields = record.split("\0");
      const path = fields[0]?.replace(/^worktree /, "") ?? "";
      const branchName = fields.find((field) => field.startsWith("branch "))?.slice(7);
      const commit = fields.find((field) => field.startsWith("HEAD "))?.slice(5);
      return {
        path,
        ...(branchName ? { branch: branchName.replace(/^refs\/heads\//, "") } : {}),
        ...(commit && !/^0+$/.test(commit) ? { commit } : {}),
        current: normalize(path) === here,
      };
    });

  const changes: GitOverview["changes"] = [];
  const fields = status.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    const code = entry.slice(0, 2);
    const oldPath = /[RC]/.test(code) ? fields[++i] : undefined;
    changes.push({
      path: entry.slice(3),
      ...(oldPath ? { oldPath } : {}),
      index: code[0] ?? " ",
      worktree: code[1] ?? " ",
    });
  }

  const sequence = sequenceIn(gitDir.trim());
  return {
    kind: "overview",
    head: {
      ...(branch.trim() ? { branch: branch.trim() } : {}),
      ...(head.trim() ? { commit: head.trim() } : {}),
    },
    ...(sequence ? { sequence } : {}),
    branches,
    remotes: names
      .slice()
      .sort()
      .map((name) => ({ name, branches: remotes.get(name) ?? [] })),
    tags,
    stashes,
    worktrees,
    changes,
  };
}

const LOG_FORMAT = `--format=%H${FIELD}%P${FIELD}%an${FIELD}%ae${FIELD}%at${FIELD}%s`;

function logRows(output: string): GitCommitRow[] {
  return output
    .split("\0")
    .filter((record) => record.trim())
    .map((record) => {
      const [id = "", parents = "", author = "", email = "", time = "0", subject = ""] = record
        .replace(/^\n/, "")
        .split(FIELD);
      return { id, parents: parents.split(" ").filter(Boolean), author, email, time: Number(time), subject };
    });
}

async function log(folder: string, skip: number, path?: string): Promise<GitReply> {
  const page = [`--skip=${skip}`, `--max-count=${LOG_PAGE + 1}`, "-z", "--no-show-signature", LOG_FORMAT];
  let args: string[];
  if (path) {
    args = ["log", "--follow", ...page, "HEAD", "--", path];
  } else {
    const [head, anyRef] = await Promise.all([
      read(folder, ["rev-parse", "--verify", "-q", "HEAD^{commit}"], [0, 1]),
      read(folder, [
        "for-each-ref",
        "--count=1",
        "--format=%(refname)",
        "refs/heads",
        "refs/remotes",
        "refs/tags",
      ]),
    ]);
    // Without any commit `git log` fails; an empty graph is the answer.
    if (!head.trim() && !anyRef.trim()) return { kind: "log", commits: [], more: false };
    args = [
      "log",
      "--branches",
      "--remotes",
      "--tags",
      ...(head.trim() ? ["HEAD"] : []),
      // Children always come before their parents: what the graph's lanes rely on.
      "--date-order",
      ...page,
    ];
  }
  const commits = logRows(await read(folder, args));
  return { kind: "log", commits: commits.slice(0, LOG_PAGE), more: commits.length > LOG_PAGE };
}

/** `diff-tree` arguments comparing a commit with its first parent (or with nothing, for a root commit). */
const againstParent = (id: string, parents: readonly string[]) =>
  parents[0] ? [parents[0], id] : ["--root", id];

async function commit(folder: string, id: string): Promise<GitCommitDetail> {
  const raw = await read(folder, [
    "log",
    "-1",
    "--no-show-signature",
    `--format=%H${FIELD}%P${FIELD}%an${FIELD}%ae${FIELD}%aI${FIELD}%cn${FIELD}%cI${FIELD}%B`,
    id,
  ]);
  const [
    full = id,
    parentList = "",
    author = "",
    authorEmail = "",
    authorDate = "",
    committer = "",
    committerDate = "",
    ...message
  ] = raw.split(FIELD);
  const parents = parentList.split(" ").filter(Boolean);
  const base = againstParent(full, parents);
  const [names, numbers] = await Promise.all([
    read(folder, ["diff-tree", "-r", "-M", "--no-commit-id", "-z", "--name-status", ...base]),
    read(folder, ["diff-tree", "-r", "-M", "--no-commit-id", "-z", "--numstat", ...base]),
  ]);
  const counts = new Map<string, { additions?: number; deletions?: number }>();
  const numberFields = numbers.split("\0");
  for (let i = 0; i < numberFields.length; i++) {
    const [added, deleted, path] = (numberFields[i] ?? "").split("\t");
    if (added === undefined || deleted === undefined || path === undefined) continue;
    // A rename prints an empty path, then the old and the new path.
    let target: string | undefined = path;
    if (path === "") {
      i += 2;
      target = numberFields[i];
    }
    if (target === undefined) continue;
    counts.set(target, added === "-" ? {} : { additions: Number(added), deletions: Number(deleted) });
  }
  const files: GitChangedFile[] = [];
  const nameFields = names.split("\0");
  for (let i = 0; i < nameFields.length; i++) {
    const status = nameFields[i];
    if (!status) continue;
    const renamed = /^[RC]/.test(status);
    const oldPath = renamed ? nameFields[++i] : undefined;
    const path = nameFields[++i];
    if (!path) continue;
    files.push({ status: status[0] ?? "M", path, ...(oldPath ? { oldPath } : {}), ...counts.get(path) });
  }
  return {
    kind: "commit",
    id: full,
    parents,
    author,
    authorEmail,
    authorDate,
    committer,
    committerDate,
    message: message.join(FIELD).trimEnd(),
    files,
  };
}

/** Splits a unified (or combined, `@@@`) diff into files, hunks and numbered lines. */
export function parseDiff(patch: string): GitDiff["files"] {
  const files: GitDiff["files"] = [];
  let file: GitDiff["files"][number] | undefined;
  let hunk: GitDiff["files"][number]["hunks"][number] | undefined;
  let oldLine = 0;
  let newLine = 0;
  let width = 1;
  for (const line of patch.split("\n")) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("diff --cc ") ||
      line.startsWith("diff --combined ")
    ) {
      const header = line.replace(/^diff --(?:git|cc|combined) /, "");
      const split = header.startsWith("a/") ? header.indexOf(" b/") : -1;
      file = { path: split > 0 ? header.slice(split + 3) : header, binary: false, notes: [], hunks: [] };
      files.push(file);
      hunk = undefined;
      continue;
    }
    if (!file) continue;
    const at = /^(@@+) /.exec(line);
    if (at?.[1]) {
      width = at[1].length - 1;
      const numbers = /^@@+ -(\d+)(?:,\d+)?(?: -\d+(?:,\d+)?)* \+(\d+)/.exec(line);
      oldLine = Number(numbers?.[1] ?? 0);
      newLine = Number(numbers?.[2] ?? 0);
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      if (line.startsWith("Binary files ") || line === "GIT binary patch") file.binary = true;
      else if (line.startsWith("+++ ") && line !== "+++ /dev/null")
        file.path = line.slice(4).replace(/^b\//, "");
      else if (line.startsWith("rename to ")) file.path = line.slice(10);
      if (line && !line.startsWith("--- ") && !line.startsWith("+++ ")) file.notes.push(line);
      continue;
    }
    if (line.startsWith("\\")) {
      hunk.lines.push({ kind: "\\", text: line.slice(2) });
      continue;
    }
    if (line.length === 0) continue;
    const prefix = line.slice(0, width);
    const text = line.slice(width).replace(/\r$/, "");
    if (width === 1) {
      if (prefix === "+") hunk.lines.push({ kind: "+", text, new: newLine++ });
      else if (prefix === "-") hunk.lines.push({ kind: "-", text, old: oldLine++ });
      else hunk.lines.push({ kind: " ", text, old: oldLine++, new: newLine++ });
    } else {
      // A combined diff has one column per parent; only the result's line numbers are meaningful.
      const kind = prefix.includes("+") ? "+" : prefix.includes("-") ? "-" : " ";
      hunk.lines.push(kind === "-" ? { kind, text } : { kind, text, new: newLine++ });
    }
  }
  return files;
}

async function diff(folder: string, query: Extract<GitQuery, { kind: "diff" }>): Promise<GitDiff> {
  const { path } = query;
  let patch: string;
  if (query.commit) {
    const [id = query.commit, ...parents] = (
      await read(folder, ["rev-list", "--parents", "-n", "1", query.commit])
    )
      .trim()
      .split(" ");
    const paths = query.oldPath && query.oldPath !== path ? [query.oldPath, path] : [path];
    patch = await read(folder, [
      "diff-tree",
      "-p",
      "-M",
      "--no-color",
      "--no-commit-id",
      ...againstParent(id, parents),
      "--",
      ...paths,
    ]);
  } else if (query.side === "index") {
    patch = await read(folder, sideDiff("index", path));
  } else {
    patch = await read(folder, sideDiff("worktree", path));
    // An untracked file has no diff against the index: it is shown as entirely new.
    if (
      !patch.trim() &&
      (await read(folder, ["ls-files", "--others", "--exclude-standard", "-z", "--", path]))
    )
      patch = await read(
        folder,
        ["diff", "--no-index", "--no-color", "--no-ext-diff", "--", "/dev/null", path],
        [0, 1],
      );
  }
  return { kind: "diff", files: parseDiff(patch) };
}

export async function readGit(folder: string, query: GitQuery): Promise<GitReply> {
  switch (query.kind) {
    case "overview":
      return overview(folder);
    case "log":
      return log(folder, query.skip, query.path);
    case "commit":
      return commit(folder, query.commit);
    case "diff":
      return diff(folder, query);
  }
}

/** The commands one action runs, in order; each sees the repository as the previous one left it. */
async function perform(action: GitAction, git: (...args: string[]) => Promise<string>): Promise<void> {
  switch (action.action) {
    case "fetch":
      await git("fetch", "--prune", action.remote ?? "--all");
      return;
    case "pull":
      await git("pull", action.rebase ? "--rebase" : "--no-rebase", "--no-edit");
      return;
    case "push": {
      const ref = `refs/heads/${action.branch}`;
      await git(
        "push",
        ...(action.setUpstream ? ["--set-upstream"] : []),
        ...(action.forceWithLease ? ["--force-with-lease"] : []),
        action.remote,
        `${ref}:${ref}`,
      );
      return;
    }
    case "push_tag":
      await git("push", action.remote, `refs/tags/${action.tag}`);
      return;
    case "remote_branch_delete":
      await git("push", action.remote, "--delete", `refs/heads/${action.branch}`);
      return;
    case "checkout":
      await git("switch", "--no-guess", "--end-of-options", action.branch);
      return;
    case "checkout_commit":
      await git("switch", "--detach", action.commit);
      return;
    case "checkout_remote":
      await git("switch", "--track", "-c", action.name, "--end-of-options", action.remoteBranch);
      return;
    case "branch_create":
      if (action.checkout) await git("switch", "-c", action.name, "--end-of-options", action.from);
      else await git("branch", "--end-of-options", action.name, action.from);
      return;
    case "branch_rename":
      await git("branch", "-m", "--end-of-options", action.from, action.to);
      return;
    case "branch_delete":
      await git("branch", action.force ? "-D" : "-d", "--end-of-options", action.name);
      return;
    case "merge":
      await git(
        "merge",
        "--no-edit",
        ...(action.noFastForward ? ["--no-ff"] : []),
        "--end-of-options",
        action.from,
      );
      return;
    case "rebase":
      await git("rebase", "--end-of-options", action.onto);
      return;
    case "cherry_pick":
    case "revert": {
      // A merge commit is applied against its first parent, the branch it was merged into.
      const parents =
        (await git("rev-list", "--parents", "-n", "1", action.commit)).trim().split(" ").length - 1;
      const mainline = parents > 1 ? ["-m", "1"] : [];
      if (action.action === "cherry_pick") await git("cherry-pick", ...mainline, action.commit);
      else await git("revert", "--no-edit", ...mainline, action.commit);
      return;
    }
    case "reset":
      await git("reset", `--${action.mode}`, action.commit);
      return;
    case "stash_save":
      await git(
        "stash",
        "push",
        ...(action.includeUntracked ? ["--include-untracked"] : []),
        ...(action.message ? ["-m", action.message] : []),
      );
      return;
    case "stash_apply":
    case "stash_pop":
    case "stash_drop":
      await git("stash", action.action.slice(6), `stash@{${action.index}}`);
      return;
    case "tag_create":
      await git(
        "tag",
        ...(action.message ? ["-a", "-m", action.message] : []),
        "--end-of-options",
        action.name,
        action.commit,
      );
      return;
    case "tag_delete":
      await git("tag", "-d", "--end-of-options", action.name);
      return;
    case "sequence": {
      const sequence = sequenceIn((await git("rev-parse", "--absolute-git-dir")).trim());
      if (!sequence) throw new Error("No merge, rebase, cherry-pick or revert is in progress.");
      if (action.step === "skip" && sequence === "merge") throw new Error("A merge cannot be skipped.");
      await git(sequence, `--${action.step}`);
      return;
    }
    case "discard": {
      const status = await git(
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--",
        ...action.paths,
      );
      const untracked = new Set(
        status
          .split("\0")
          .filter((entry) => entry.startsWith("?? "))
          .map((entry) => entry.slice(3)),
      );
      const tracked = action.paths.filter((path) => !untracked.has(path));
      const deleted = action.paths.filter((path) => untracked.has(path));
      if (tracked.length > 0) await git("restore", "--worktree", "--", ...tracked);
      if (deleted.length > 0) await git("clean", "-f", "-q", "--", ...deleted);
      return;
    }
    case "discard_hunk": {
      const patch = hunkPatch(await git(...sideDiff("worktree", action.path)), action.index, action.header);
      if (!patch) throw new Error("The file changed since this hunk was shown. Refresh and try again.");
      // `git apply` reads the patch from a file: no shell, and the patch never becomes an argument.
      const dir = mkdtempSync(join(tmpdir(), "cockpit-hunk-"));
      try {
        const file = join(dir, "hunk.patch");
        writeFileSync(file, patch);
        await git("apply", "--reverse", "--whitespace=nowarn", file);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return;
    }
    case "amend":
      await git("commit", "--amend", "-m", action.message);
      return;
  }
}

/** Runs the Git client's actions and stops them on request, by the client's operation id. */
export class GitOperations {
  readonly #running = new Map<string, AbortController>();

  /** Resolves with what Git printed; rejects with it (or "Cancelled.") when a command fails. */
  async run(folder: string, opId: string, action: GitAction): Promise<string> {
    if (this.#running.has(opId)) throw new Error("This operation is already running.");
    const controller = new AbortController();
    this.#running.set(opId, controller);
    const output: string[] = [];
    const git = async (...args: string[]) => {
      const result = await spawnText("git", ["--no-pager", "-C", folder, ...args], {
        env: RUN_ENV,
        signal: controller.signal,
      });
      if (result.cancelled) throw new Error("Cancelled.");
      const printed = redact(`${result.stdout}${result.stderr}`.trim());
      if (printed) output.push(printed);
      if (result.code !== 0)
        throw new Error(output.join("\n") || `git ${args[0]} failed (exit ${result.code}).`);
      return result.stdout;
    };
    try {
      await perform(action, git);
      return output.join("\n");
    } finally {
      this.#running.delete(opId);
    }
  }

  /** Stops the operation if it is still running; a finished one is left as it ended. */
  cancel(opId: string): void {
    this.#running.get(opId)?.abort();
  }

  /** Stops every running operation (the service is stopping). */
  cancelAll(): void {
    for (const controller of this.#running.values()) controller.abort();
  }
}
