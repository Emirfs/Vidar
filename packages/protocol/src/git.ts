/**
 * The Git client (Fork-like) of a project's repository: `git_read` answers what the page shows (refs,
 * graph pages, a commit, a diff), `git_run` runs one real Git command in the project's folder on the
 * service computer and answers with its output, `git_cancel` stops a running one. Owner only.
 */
import { z } from "zod";
import { request } from "./request.ts";

/** A full object id (SHA-1 or SHA-256). */
export const GitId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

/**
 * A path inside the repository, as Git prints it: relative, forward slashes, never absolute, never `..`
 * and never starting with `-`, so it cannot become an option or leave the work tree.
 */
export const GitPath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) => !/^[-/]|^[a-z]:|\\|(?:^|\/)\.\.(?:\/|$)|\0/i.test(path),
    "A repository-relative path without '..'.",
  );

/**
 * A branch or tag name (also `origin/main` for a remote branch), by `git check-ref-format`'s rules, and
 * never starting with `-`, so it cannot become an option.
 */
export const GitRefName = z
  .string()
  .min(1)
  .max(255)
  .refine(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what Git forbids in ref names.
    (name) => !/^[-./]|\/[./]|\.\.|[\x00-\x20\x7f~^:?*[\\]|@\{|\.lock(?:\/|$)|[/.]$|^@$/.test(name),
    "A valid branch or tag name.",
  );

export const GitRemoteName = z.string().regex(/^[A-Za-z0-9_][\w.-]*$/, "A valid remote name.");

/** What a revision may be named by: a full id or a ref name. */
const GitRevision = z.union([GitId, GitRefName]);

/** An operation that is stopped half-way, waiting for Continue or Abort. */
export const GitSequence = z.enum(["merge", "rebase", "cherry-pick", "revert"]);
export type GitSequence = z.infer<typeof GitSequence>;

export const GitOverview = z.object({
  kind: z.literal("overview"),
  head: z.object({
    /** The checked-out branch; absent when HEAD is detached. */
    branch: GitRefName.optional(),
    /** Absent before the first commit. */
    commit: GitId.optional(),
  }),
  sequence: GitSequence.optional(),
  branches: z.array(
    z.object({
      name: GitRefName,
      commit: GitId,
      current: z.boolean(),
      upstream: z.string().optional(),
      ahead: z.number().int().nonnegative(),
      behind: z.number().int().nonnegative(),
      /** The upstream was deleted on the remote. */
      gone: z.boolean(),
    }),
  ),
  remotes: z.array(
    z.object({
      name: GitRemoteName,
      /** Full names, `origin/main`. */
      branches: z.array(z.object({ name: GitRefName, commit: GitId })),
    }),
  ),
  /** `commit` is what the tag points at, peeled through annotated tags. */
  tags: z.array(z.object({ name: GitRefName, commit: GitId })),
  stashes: z.array(z.object({ index: z.number().int().nonnegative(), commit: GitId, message: z.string() })),
  worktrees: z.array(
    z.object({
      path: z.string(),
      branch: z.string().optional(),
      commit: GitId.optional(),
      current: z.boolean(),
    }),
  ),
  /** `git status` codes: `index` and `worktree` are one letter each (`?` untracked, `U` conflicted). */
  changes: z.array(
    z.object({ path: GitPath, oldPath: GitPath.optional(), index: z.string(), worktree: z.string() }),
  ),
});
export type GitOverview = z.infer<typeof GitOverview>;

export const GitCommitRow = z.object({
  id: GitId,
  parents: z.array(GitId),
  author: z.string(),
  email: z.string(),
  /** Author time, seconds since the epoch. */
  time: z.number().int(),
  subject: z.string(),
});
export type GitCommitRow = z.infer<typeof GitCommitRow>;

export const GitLogPage = z.object({
  kind: z.literal("log"),
  commits: z.array(GitCommitRow),
  /** More commits follow: ask again with `skip` = the commits loaded so far. */
  more: z.boolean(),
});

export const GitChangedFile = z.object({
  /** `A`, `M`, `D`, `R`, `C`, `T` as `git diff --name-status` prints them. */
  status: z.string(),
  path: GitPath,
  oldPath: GitPath.optional(),
  /** Absent for a binary file. */
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
});
export type GitChangedFile = z.infer<typeof GitChangedFile>;

export const GitCommitDetail = z.object({
  kind: z.literal("commit"),
  id: GitId,
  parents: z.array(GitId),
  author: z.string(),
  authorEmail: z.string(),
  authorDate: z.string(),
  committer: z.string(),
  committerDate: z.string(),
  message: z.string(),
  /** Against the first parent (a merge shows what it brought into the branch). */
  files: z.array(GitChangedFile),
});
export type GitCommitDetail = z.infer<typeof GitCommitDetail>;

export const GitDiffLine = z.object({
  /** `+` added, `-` removed, ` ` context, `\` Git's "No newline at end of file". */
  kind: z.enum(["+", "-", " ", "\\"]),
  text: z.string(),
  old: z.number().int().optional(),
  new: z.number().int().optional(),
});
export type GitDiffLine = z.infer<typeof GitDiffLine>;

export const GitDiff = z.object({
  kind: z.literal("diff"),
  files: z.array(
    z.object({
      path: z.string(),
      binary: z.boolean(),
      /** `new file mode`, `rename from`, … lines between `diff --git` and the first hunk. */
      notes: z.array(z.string()),
      /** `header` is the exact `@@` line: what Stage/Unstage/Discard hunk send back. */
      hunks: z.array(z.object({ header: z.string(), lines: z.array(GitDiffLine) })),
    }),
  ),
});
export type GitDiff = z.infer<typeof GitDiff>;

/** What one `git_run` printed (stdout and stderr together), credentials in URLs masked. */
export const GitRunResult = z.object({ kind: z.literal("run"), output: z.string() });

/** The ack's `git`. */
export const GitReply = z.discriminatedUnion("kind", [
  GitOverview,
  GitLogPage,
  GitCommitDetail,
  GitDiff,
  GitRunResult,
]);
export type GitReply = z.infer<typeof GitReply>;

export const GitQuery = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("overview") }),
  /**
   * One page of the graph: every branch, remote branch and tag plus HEAD, newest first. With `path`, the
   * history of that file from HEAD, following renames.
   */
  z.object({ kind: z.literal("log"), skip: z.number().int().nonnegative(), path: GitPath.optional() }),
  z.object({ kind: z.literal("commit"), commit: GitId }),
  /**
   * One file's diff: in a commit against its first parent (`commit`, `oldPath` for a rename), or a local
   * change: `worktree` the working tree against the index (an untracked file as all new), `index` the
   * index against HEAD.
   */
  z.object({
    kind: z.literal("diff"),
    path: GitPath,
    oldPath: GitPath.optional(),
    commit: GitId.optional(),
    side: z.enum(["worktree", "index"]).optional(),
  }),
]);
export type GitQuery = z.infer<typeof GitQuery>;

const Hunk = { path: GitPath, index: z.number().int().nonnegative(), header: z.string().startsWith("@@") };

/**
 * Everything the Git client changes. Each runs real `git` in the project's folder with the repository's
 * hooks and the user's credentials; nothing is asked of a terminal (no prompts, no editor). Confirmations
 * (discard, amend, delete, hard reset, force push) are the client's.
 */
export const GitAction = z.discriminatedUnion("action", [
  /** Every remote when `remote` is absent; prunes deleted remote branches. */
  z.object({ action: z.literal("fetch"), remote: GitRemoteName.optional() }),
  z.object({ action: z.literal("pull"), rebase: z.boolean() }),
  z.object({
    action: z.literal("push"),
    remote: GitRemoteName,
    branch: GitRefName,
    setUpstream: z.boolean(),
    forceWithLease: z.boolean(),
  }),
  z.object({ action: z.literal("push_tag"), remote: GitRemoteName, tag: GitRefName }),
  /** Deletes `branch` (without the remote's name) on `remote`. */
  z.object({ action: z.literal("remote_branch_delete"), remote: GitRemoteName, branch: GitRefName }),
  z.object({ action: z.literal("checkout"), branch: GitRefName }),
  /** Detaches HEAD at a commit. */
  z.object({ action: z.literal("checkout_commit"), commit: GitId }),
  /** Creates local branch `name` tracking remote branch `remoteBranch` (`origin/x`) and checks it out. */
  z.object({ action: z.literal("checkout_remote"), remoteBranch: GitRefName, name: GitRefName }),
  z.object({
    action: z.literal("branch_create"),
    name: GitRefName,
    from: GitRevision,
    checkout: z.boolean(),
  }),
  z.object({ action: z.literal("branch_rename"), from: GitRefName, to: GitRefName }),
  z.object({ action: z.literal("branch_delete"), name: GitRefName, force: z.boolean() }),
  z.object({ action: z.literal("merge"), from: GitRevision, noFastForward: z.boolean() }),
  z.object({ action: z.literal("rebase"), onto: GitRevision }),
  z.object({ action: z.literal("cherry_pick"), commit: GitId }),
  z.object({ action: z.literal("revert"), commit: GitId }),
  z.object({ action: z.literal("reset"), commit: GitId, mode: z.enum(["soft", "mixed", "hard"]) }),
  z.object({
    action: z.literal("stash_save"),
    message: z.string().trim().max(10_000).optional(),
    includeUntracked: z.boolean(),
  }),
  z.object({ action: z.literal("stash_apply"), index: z.number().int().nonnegative() }),
  z.object({ action: z.literal("stash_pop"), index: z.number().int().nonnegative() }),
  z.object({ action: z.literal("stash_drop"), index: z.number().int().nonnegative() }),
  /** Annotated when `message` is given. */
  z.object({
    action: z.literal("tag_create"),
    name: GitRefName,
    commit: GitId,
    message: z.string().trim().min(1).max(10_000).optional(),
  }),
  z.object({ action: z.literal("tag_delete"), name: GitRefName }),
  /** Continues, skips (rebase only) or aborts the merge, rebase, cherry-pick or revert in progress. */
  z.object({ action: z.literal("sequence"), step: z.enum(["continue", "skip", "abort"]) }),
  /** Throws away working-tree changes of these files (an untracked file is deleted); staged changes stay. */
  z.object({ action: z.literal("discard"), paths: z.array(GitPath).min(1) }),
  z.object({ action: z.literal("discard_hunk"), ...Hunk }),
  /** Replaces the last commit with the staged changes and this message. */
  z.object({ action: z.literal("amend"), message: z.string().trim().min(1).max(10_000) }),
]);
export type GitAction = z.infer<typeof GitAction>;

export const GitRead = request("git_read", { projectId: z.string(), query: GitQuery });
/** `opId` is the client's name for this operation, so `git_cancel` can stop it. */
export const GitRun = request("git_run", {
  projectId: z.string(),
  opId: z.string().min(1).max(100),
  action: GitAction,
});
/** Stops a running `git_run` (its ack then fails with "Cancelled."). */
export const GitCancel = request("git_cancel", { opId: z.string().min(1).max(100) });
