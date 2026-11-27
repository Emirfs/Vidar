import type {
  ClientRequest,
  GitAction,
  GitCommitRow,
  GitOverview,
  GitQuery,
  GitReply,
  GitSequence,
} from "@cockpit/protocol";
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GitChanges } from "./GitChanges.tsx";
import { GitCommitView } from "./GitCommit.tsx";
import { GitGraph, type RefBadge } from "./GitGraph.tsx";
import { BranchIcon, FetchIcon, PullIcon, PushIcon, StashIcon, SyncIcon } from "./icons.tsx";
import { type MenuEntry, useMenu } from "./menu.tsx";
import { useStore } from "./store.tsx";

type RepositoryChange = Extract<ClientRequest, { type: "project_git" }>["change"];

export interface AskField {
  name: string;
  label: string;
  kind: "text" | "textarea" | "check" | "select";
  value: string | boolean;
  options?: readonly string[];
  /** A text field may be left empty. */
  optional?: boolean;
}

/** A confirmation or a small form; `run` gets the fields' values when the user confirms. */
export interface Ask {
  title: string;
  text?: string;
  fields?: AskField[];
  confirm: string;
  danger?: boolean;
  run: (values: Record<string, string | boolean>) => void;
}

/** What the Git client's parts share: the repository's state, reads, and the one action running at a time. */
export interface GitApi {
  overview: GitOverview | undefined;
  /** An action is running: others wait (Git would refuse them on its index lock anyway). */
  busy: boolean;
  read: (query: GitQuery) => Promise<GitReply>;
  /** Runs one action through `git_run`; resolves whether it succeeded. */
  act: (label: string, action: GitAction) => Promise<boolean>;
  /** Runs inspector changes (stage, unstage, hunks, resolve, commit) one after another through `project_git`. */
  change: (label: string, changes: RepositoryChange[]) => Promise<boolean>;
  ask: (ask: Ask) => void;
}

const SEQUENCE_LABEL: Record<GitSequence, string> = {
  merge: "A merge",
  rebase: "A rebase",
  "cherry-pick": "A cherry-pick",
  revert: "A revert",
};

function GitDialog({ ask, close }: { ask: Ask; close: () => void }) {
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries((ask.fields ?? []).map((field) => [field.name, field.value])),
  );
  const missing = (ask.fields ?? []).some(
    (field) =>
      (field.kind === "text" || field.kind === "textarea") &&
      !field.optional &&
      !String(values[field.name]).trim(),
  );
  return (
    <div className="palette-layer">
      <button type="button" className="palette-backdrop" aria-label="Close" tabIndex={-1} onClick={close} />
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="git-dialog-title">
        <h2 id="git-dialog-title" className="dialog-title">
          {ask.title}
        </h2>
        <form
          className="dialog-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (missing) return;
            close();
            ask.run(values);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
        >
          {ask.text && <p className="git-dialog-text">{ask.text}</p>}
          {(ask.fields ?? []).map((field, position) =>
            field.kind === "check" ? (
              <label key={field.name} className="git-check">
                <input
                  type="checkbox"
                  checked={values[field.name] === true}
                  onChange={(event) => setValues({ ...values, [field.name]: event.target.checked })}
                />
                {field.label}
              </label>
            ) : (
              // biome-ignore lint/a11y/noLabelWithoutControl: the control is the select, textarea or input below.
              <label key={field.name} className="field">
                <span className="field-label">{field.label}</span>
                {field.kind === "select" ? (
                  <select
                    value={String(values[field.name])}
                    onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}
                  >
                    {(field.options ?? []).map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                ) : field.kind === "textarea" ? (
                  <textarea
                    rows={3}
                    value={String(values[field.name])}
                    onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}
                  />
                ) : (
                  <input
                    // biome-ignore lint/a11y/noAutofocus: the dialog opens to be typed into.
                    autoFocus={position === 0}
                    value={String(values[field.name])}
                    onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}
                  />
                )}
              </label>
            ),
          )}
          <div className="dialog-actions">
            <button type="button" className="button button-secondary" onClick={close}>
              Cancel
            </button>
            <button
              type="submit"
              className={`button ${ask.danger ? "button-secondary git-danger" : "button-primary"}`}
              disabled={missing}
              // biome-ignore lint/a11y/noAutofocus: a confirmation without fields is answered with Enter.
              autoFocus={!ask.fields?.length}
            >
              {ask.confirm}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

type Mode = { kind: "graph"; path?: string } | { kind: "changes" };

/**
 * The Git client of one project (Fork-like), shown in a pane: branches, remotes, tags, stashes and
 * worktrees on the side; the commit graph with the selected commit below it, or the local changes.
 * Every action is a real `git` command on the service computer; its output is shown when it ends.
 */
export function GitClient({ projectId }: { projectId: string }) {
  const { request, workspace } = useStore();
  const menu = useMenu();
  const project = workspace?.projects.find((entry) => entry.id === projectId);
  const [overview, setOverview] = useState<GitOverview>();
  const [error, setError] = useState<string>();
  const [mode, setMode] = useState<Mode>({ kind: "graph" });
  const [commits, setCommits] = useState<GitCommitRow[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [running, setRunning] = useState<{ opId: string; label: string }>();
  const [output, setOutput] = useState<{ label: string; ok: boolean; text: string }>();
  const [dialog, setDialog] = useState<Ask>();
  /** Bumped to read the graph again from its first page (after an action, or when refs moved). */
  const [generation, setGeneration] = useState(0);

  const read = useCallback(
    async (query: GitQuery): Promise<GitReply> => {
      const ack = await request({ type: "git_read", projectId, query });
      if (!ack.ok || !ack.git) throw new Error(ack.error ?? "Git could not read this repository.");
      return ack.git;
    },
    [request, projectId],
  );

  const refsKey = useRef("");
  const refresh = useCallback(async () => {
    try {
      const reply = await read({ kind: "overview" });
      if (reply.kind !== "overview") return;
      setOverview(reply);
      setError(undefined);
      // Refs moved outside cockpit (a terminal, another app): the graph is read again.
      const key = JSON.stringify([reply.head, reply.branches, reply.remotes, reply.tags]);
      if (refsKey.current && refsKey.current !== key) setGeneration((count) => count + 1);
      refsKey.current = key;
    } catch (failure) {
      setError((failure as Error).message);
    }
  }, [read]);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const path = mode.kind === "graph" ? mode.path : undefined;
  const graphKey = `${generation}|${path ?? ""}`;
  const currentKey = useRef(graphKey);
  currentKey.current = graphKey;
  const loadPage = useCallback(
    async (skip: number) => {
      const key = currentKey.current;
      setLoading(true);
      try {
        const page = await read({ kind: "log", skip, ...(path ? { path } : {}) });
        if (currentKey.current !== key || page.kind !== "log") return;
        setCommits((loaded) => (skip === 0 ? page.commits : [...loaded, ...page.commits]));
        setMore(page.more);
      } catch (failure) {
        if (currentKey.current !== key) return;
        setError((failure as Error).message);
        setMore(false);
      } finally {
        if (currentKey.current === key) setLoading(false);
      }
    },
    [read, path],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `graphKey` names when the graph starts over.
  useEffect(() => {
    setCommits([]);
    setMore(false);
    void loadPage(0);
  }, [graphKey]);

  const act = useCallback(
    async (label: string, action: GitAction) => {
      const opId = crypto.randomUUID();
      setRunning({ opId, label });
      setOutput(undefined);
      const ack = await request({ type: "git_run", projectId, opId, action });
      setRunning(undefined);
      setOutput({
        label,
        ok: ack.ok,
        text: ack.ok ? (ack.git?.kind === "run" ? ack.git.output : "") : (ack.error ?? "Git failed."),
      });
      await refresh();
      setGeneration((count) => count + 1);
      return ack.ok;
    },
    [request, projectId, refresh],
  );
  const change = useCallback(
    async (label: string, changes: RepositoryChange[]) => {
      setRunning({ opId: "", label });
      setOutput(undefined);
      let failure: string | undefined;
      for (const next of changes) {
        const ack = await request({ type: "project_git", projectId, change: next });
        if (!ack.ok) {
          failure = ack.error ?? "Git refused the change.";
          break;
        }
      }
      setRunning(undefined);
      if (failure) setOutput({ label, ok: false, text: failure });
      await refresh();
      if (changes.some((next) => next.action === "commit")) setGeneration((count) => count + 1);
      return failure === undefined;
    },
    [request, projectId, refresh],
  );
  const api: GitApi = useMemo(
    () => ({ overview, busy: running !== undefined, read, act, change, ask: setDialog }),
    [overview, running, read, act, change],
  );

  const refs = useMemo(() => {
    const map = new Map<string, RefBadge[]>();
    const add = (commit: string, badge: RefBadge) => map.set(commit, [...(map.get(commit) ?? []), badge]);
    if (!overview) return map;
    if (!overview.head.branch && overview.head.commit)
      add(overview.head.commit, { name: "HEAD", kind: "head" });
    for (const branch of overview.branches)
      add(branch.commit, { name: branch.name, kind: branch.current ? "head" : "branch" });
    for (const remote of overview.remotes)
      for (const branch of remote.branches) add(branch.commit, { name: branch.name, kind: "remote" });
    for (const tag of overview.tags) add(tag.commit, { name: tag.name, kind: "tag" });
    return map;
  }, [overview]);

  const current = overview?.branches.find((branch) => branch.current);
  const remoteNames = overview?.remotes.map((remote) => remote.name) ?? [];
  const busy = running !== undefined;
  const target = current?.name ?? "HEAD";

  // ── Dialogs for actions that need a name, a choice or a confirmation ──
  const newBranch = (from: string, label: string) =>
    setDialog({
      title: `New branch from ${label}`,
      fields: [
        { name: "name", label: "Branch name", kind: "text", value: "" },
        { name: "checkout", label: "Check it out", kind: "check", value: true },
      ],
      confirm: "Create branch",
      run: (values) =>
        void act("New branch", {
          action: "branch_create",
          name: String(values.name).trim(),
          from,
          checkout: values.checkout === true,
        }),
    });
  const newTag = (commit: string, label: string) =>
    setDialog({
      title: `New tag at ${label}`,
      fields: [
        { name: "name", label: "Tag name", kind: "text", value: "" },
        {
          name: "message",
          label: "Message (makes an annotated tag)",
          kind: "textarea",
          value: "",
          optional: true,
        },
      ],
      confirm: "Create tag",
      run: (values) => {
        const message = String(values.message).trim();
        void act("New tag", {
          action: "tag_create",
          name: String(values.name).trim(),
          commit,
          ...(message ? { message } : {}),
        });
      },
    });
  const push = (branch = current) => {
    if (!branch) return;
    const upstreamRemote = branch.upstream
      ? remoteNames.find((name) => branch.upstream?.startsWith(`${name}/`))
      : undefined;
    const remote = upstreamRemote ?? (remoteNames.includes("origin") ? "origin" : remoteNames[0]);
    if (!remote) {
      setOutput({ label: "Push", ok: false, text: "This repository has no remote to push to." });
      return;
    }
    setDialog({
      title: `Push ${branch.name}`,
      fields: [
        { name: "remote", label: "Remote", kind: "select", value: remote, options: remoteNames },
        { name: "setUpstream", label: "Track it as upstream", kind: "check", value: !branch.upstream },
        {
          name: "force",
          label: "Force with lease (overwrite the remote branch)",
          kind: "check",
          value: false,
        },
      ],
      confirm: "Push",
      run: (values) => {
        const action: GitAction = {
          action: "push",
          remote: String(values.remote),
          branch: branch.name,
          setUpstream: values.setUpstream === true,
          forceWithLease: values.force === true,
        };
        if (!action.forceWithLease) {
          void act("Push", action);
          return;
        }
        setDialog({
          title: `Force push ${branch.name}?`,
          text: `The branch on ${action.remote} is replaced by yours; commits only it has are lost there. Git refuses if it changed since your last fetch.`,
          confirm: "Force push",
          danger: true,
          run: () => void act("Force push", action),
        });
      },
    });
  };
  const confirm = (title: string, text: string, label: string, action: GitAction) =>
    setDialog({ title, text, confirm: label, danger: true, run: () => void act(label, action) });
  const resetTo = (commit: string, mode: "soft" | "mixed" | "hard") => {
    const action: GitAction = { action: "reset", commit, mode };
    if (mode !== "hard") return void act(`Reset (${mode})`, action);
    confirm(
      `Hard reset ${target} to ${commit.slice(0, 8)}?`,
      "Every uncommitted change is thrown away and the branch moves to this commit. This cannot be undone.",
      "Hard reset",
      action,
    );
  };

  const commitMenu = (commit: GitCommitRow): MenuEntry[] => {
    const short = commit.id.slice(0, 8);
    return [
      {
        label: "Check out this commit (detached)",
        run: () => void act("Checkout", { action: "checkout_commit", commit: commit.id }),
      },
      { label: "New branch here…", run: () => newBranch(commit.id, short) },
      { label: "New tag here…", run: () => newTag(commit.id, short) },
      null,
      {
        label: `Merge into ${target}`,
        run: () => void act("Merge", { action: "merge", from: commit.id, noFastForward: false }),
      },
      {
        label: `Rebase ${target} onto here`,
        run: () => void act("Rebase", { action: "rebase", onto: commit.id }),
      },
      {
        label: `Cherry-pick into ${target}`,
        run: () => void act("Cherry-pick", { action: "cherry_pick", commit: commit.id }),
      },
      { label: "Revert this commit", run: () => void act("Revert", { action: "revert", commit: commit.id }) },
      null,
      { label: `Reset ${target} here (soft)`, run: () => void resetTo(commit.id, "soft") },
      { label: `Reset ${target} here (mixed)`, run: () => void resetTo(commit.id, "mixed") },
      { label: `Reset ${target} here (hard)…`, danger: true, run: () => void resetTo(commit.id, "hard") },
      null,
      { label: "Copy commit id", run: () => void navigator.clipboard.writeText(commit.id) },
    ];
  };

  const show = (commit: string) => {
    setMode({ kind: "graph" });
    setSelected(commit);
  };

  const branchMenu = (branch: GitOverview["branches"][number]): MenuEntry[] => [
    ...(branch.current
      ? []
      : [
          {
            label: "Check out",
            run: () => void act("Checkout", { action: "checkout", branch: branch.name }),
          },
          {
            label: `Merge into ${target}`,
            run: () => void act("Merge", { action: "merge", from: branch.name, noFastForward: false }),
          },
          {
            label: `Rebase ${target} onto ${branch.name}`,
            run: () => void act("Rebase", { action: "rebase", onto: branch.name }),
          },
          null,
        ]),
    { label: "Push…", run: () => push(branch) },
    { label: "New branch from here…", run: () => newBranch(branch.name, branch.name) },
    { label: "New tag here…", run: () => newTag(branch.commit, branch.name) },
    { label: "Show in graph", run: () => show(branch.commit) },
    null,
    {
      label: "Rename…",
      run: () =>
        setDialog({
          title: `Rename ${branch.name}`,
          fields: [{ name: "name", label: "New name", kind: "text", value: branch.name }],
          confirm: "Rename",
          run: (values) =>
            void act("Rename branch", {
              action: "branch_rename",
              from: branch.name,
              to: String(values.name).trim(),
            }),
        }),
    },
    ...(branch.current
      ? []
      : [
          {
            label: "Delete…",
            danger: true,
            run: () =>
              setDialog({
                title: `Delete branch ${branch.name}?`,
                text: "Git refuses to delete a branch whose commits are not merged anywhere unless you force it.",
                fields: [
                  { name: "force", label: "Force (delete even if not merged)", kind: "check", value: false },
                ],
                confirm: "Delete branch",
                danger: true,
                run: (values) =>
                  void act("Delete branch", {
                    action: "branch_delete",
                    name: branch.name,
                    force: values.force === true,
                  }),
              }),
          },
        ]),
  ];

  const remoteBranchMenu = (remote: string, branch: { name: string; commit: string }): MenuEntry[] => {
    const local = branch.name.slice(remote.length + 1);
    const tracking = overview?.branches.find((entry) => entry.upstream === branch.name);
    return [
      tracking
        ? {
            label: `Check out ${tracking.name}`,
            run: () => void act("Checkout", { action: "checkout", branch: tracking.name }),
          }
        : {
            label: "Check out as a tracking branch…",
            run: () =>
              setDialog({
                title: `Check out ${branch.name}`,
                fields: [{ name: "name", label: "Local branch name", kind: "text", value: local }],
                confirm: "Check out",
                run: (values) =>
                  void act("Checkout", {
                    action: "checkout_remote",
                    remoteBranch: branch.name,
                    name: String(values.name).trim(),
                  }),
              }),
          },
      {
        label: `Merge into ${target}`,
        run: () => void act("Merge", { action: "merge", from: branch.name, noFastForward: false }),
      },
      {
        label: `Rebase ${target} onto ${branch.name}`,
        run: () => void act("Rebase", { action: "rebase", onto: branch.name }),
      },
      { label: "New branch from here…", run: () => newBranch(branch.name, branch.name) },
      { label: "Show in graph", run: () => show(branch.commit) },
      null,
      {
        label: `Delete from ${remote}…`,
        danger: true,
        run: () =>
          confirm(
            `Delete ${local} on ${remote}?`,
            `The branch is deleted on the remote ${remote} for everyone. Your local branches stay.`,
            "Delete remote branch",
            { action: "remote_branch_delete", remote, branch: local },
          ),
      },
    ];
  };

  const tagMenu = (tag: { name: string; commit: string }): MenuEntry[] => [
    {
      label: "Check out (detached)",
      run: () => void act("Checkout", { action: "checkout_commit", commit: tag.commit }),
    },
    { label: "Show in graph", run: () => show(tag.commit) },
    ...remoteNames.map((remote) => ({
      label: `Push to ${remote}`,
      run: () => void act("Push tag", { action: "push_tag", remote, tag: tag.name }),
    })),
    null,
    {
      label: "Delete…",
      danger: true,
      run: () =>
        confirm(
          `Delete tag ${tag.name}?`,
          "The tag is deleted here; a pushed copy stays on the remote.",
          "Delete tag",
          {
            action: "tag_delete",
            name: tag.name,
          },
        ),
    },
  ];

  const stashMenu = (stash: GitOverview["stashes"][number]): MenuEntry[] => [
    { label: "Apply", run: () => void act("Apply stash", { action: "stash_apply", index: stash.index }) },
    {
      label: "Pop (apply and drop)",
      run: () => void act("Pop stash", { action: "stash_pop", index: stash.index }),
    },
    { label: "Show changes", run: () => show(stash.commit) },
    null,
    {
      label: "Drop…",
      danger: true,
      run: () =>
        confirm(
          `Drop stash@{${stash.index}}?`,
          `“${stash.message}” is deleted. This cannot be undone.`,
          "Drop stash",
          {
            action: "stash_drop",
            index: stash.index,
          },
        ),
    },
  ];

  const stash = () =>
    setDialog({
      title: "Stash changes",
      fields: [
        { name: "message", label: "Message", kind: "text", value: "", optional: true },
        { name: "untracked", label: "Include untracked files", kind: "check", value: true },
      ],
      confirm: "Stash",
      run: (values) => {
        const message = String(values.message).trim();
        void act("Stash", {
          action: "stash_save",
          includeUntracked: values.untracked === true,
          ...(message ? { message } : {}),
        });
      },
    });

  const row = (
    key: string,
    content: React.ReactNode,
    entries: MenuEntry[],
    onOpen?: () => void,
    active = false,
  ) => (
    <li
      key={key}
      className="git-ref"
      aria-current={active || undefined}
      onContextMenu={menu.onContextMenu(entries)}
    >
      <button type="button" className="git-ref-open" onClick={onOpen} onDoubleClick={undefined}>
        {content}
      </button>
      <button
        type="button"
        className="git-ref-more"
        aria-label="Actions"
        onClick={(event: MouseEvent<HTMLElement>) => menu.below(event, entries)}
      >
        …
      </button>
    </li>
  );

  const changesCount = overview?.changes.length ?? 0;

  if (!project) return <p className="muted git-detail-note">This project no longer exists.</p>;
  return (
    <div className="git-pane">
      <div className="git-client">
        <header className="git-toolbar">
          <span className="git-repo-icon" aria-hidden="true">
            <BranchIcon />
          </span>
          <strong className="git-title">{project.name}</strong>
          <span className="git-head muted">
            {overview?.head.branch
              ? `on ${overview.head.branch}`
              : overview?.head.commit
                ? `detached at ${overview.head.commit.slice(0, 8)}`
                : ""}
            {current &&
              (current.ahead > 0 || current.behind > 0) &&
              ` · ↑${current.ahead} ↓${current.behind}`}
          </span>
          <span className="git-toolbar-actions">
            <button
              type="button"
              className="git-tool"
              disabled={busy}
              onClick={() => void act("Fetch", { action: "fetch" })}
            >
              <FetchIcon />
              <span>Fetch</span>
            </button>
            <button
              type="button"
              className="git-tool"
              disabled={busy || !current?.upstream}
              title={current?.upstream ? `Pull from ${current.upstream}` : "This branch has no upstream"}
              onClick={(event) =>
                menu.below(event, [
                  { label: "Pull (merge)", run: () => void act("Pull", { action: "pull", rebase: false }) },
                  { label: "Pull (rebase)", run: () => void act("Pull", { action: "pull", rebase: true }) },
                ])
              }
            >
              <PullIcon />
              <span>Pull</span>
            </button>
            <button type="button" className="git-tool" disabled={busy || !current} onClick={() => push()}>
              <PushIcon />
              <span>Push</span>
            </button>
            <button
              type="button"
              className="git-tool"
              disabled={busy || !overview?.head.commit}
              onClick={() => overview?.head.commit && newBranch(overview.head.commit, target)}
            >
              <BranchIcon />
              <span>Branch</span>
            </button>
            <button type="button" className="git-tool" disabled={busy || changesCount === 0} onClick={stash}>
              <StashIcon />
              <span>Stash</span>
            </button>
            <button
              type="button"
              className="git-tool"
              onClick={() => {
                void refresh();
                setGeneration((count) => count + 1);
              }}
            >
              <SyncIcon />
              <span>Refresh</span>
            </button>
          </span>
        </header>

        {running && (
          <div className="git-running" role="status">
            <span>Running: {running.label}…</span>
            {running.opId && (
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => void request({ type: "git_cancel", opId: running.opId })}
              >
                Cancel
              </button>
            )}
          </div>
        )}
        {overview?.sequence && (
          <div className="git-sequence" role="status">
            <span>
              {SEQUENCE_LABEL[overview.sequence]} is in progress. Resolve conflicts in Local changes, then
              continue.
            </span>
            <button
              type="button"
              className="button button-primary button-small"
              disabled={busy}
              onClick={() => void act("Continue", { action: "sequence", step: "continue" })}
            >
              Continue
            </button>
            {overview.sequence !== "merge" && (
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => void act("Skip", { action: "sequence", step: "skip" })}
              >
                Skip
              </button>
            )}
            <button
              type="button"
              className="button button-secondary button-small git-danger"
              disabled={busy}
              onClick={() =>
                confirm(
                  `Abort the ${overview.sequence}?`,
                  "The repository goes back to how it was before it started; conflict resolutions so far are lost.",
                  "Abort",
                  { action: "sequence", step: "abort" },
                )
              }
            >
              Abort
            </button>
          </div>
        )}
        {output && (
          <div className="git-output" data-ok={output.ok} role={output.ok ? "status" : "alert"}>
            <div className="git-output-head">
              <strong>
                {output.label}: {output.ok ? "done" : "failed"}
              </strong>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => setOutput(undefined)}
              >
                Dismiss
              </button>
            </div>
            {output.text && <pre>{output.text}</pre>}
          </div>
        )}
        {error && (
          <p className="inline-error git-error" role="alert">
            {error}
          </p>
        )}

        <nav className="git-sidebar" aria-label="Repository">
          <ul className="git-refs">
            <li className="git-ref" aria-current={mode.kind === "changes" || undefined}>
              <button type="button" className="git-ref-open" onClick={() => setMode({ kind: "changes" })}>
                Local changes {changesCount > 0 && <span className="pill">{changesCount}</span>}
              </button>
            </li>
            <li className="git-ref" aria-current={(mode.kind === "graph" && !mode.path) || undefined}>
              <button type="button" className="git-ref-open" onClick={() => setMode({ kind: "graph" })}>
                All commits
              </button>
            </li>
          </ul>
          <details open>
            <summary>Branches ({overview?.branches.length ?? 0})</summary>
            <ul className="git-refs">
              {overview?.branches.map((branch) =>
                row(
                  `b:${branch.name}`,
                  <>
                    <span className="git-ref-name">
                      {branch.current && (
                        <span className="git-current" aria-hidden="true">
                          ●
                        </span>
                      )}
                      {branch.name}
                    </span>
                    {(branch.ahead > 0 || branch.behind > 0 || branch.gone) && (
                      <small className="git-track">
                        {branch.gone ? "upstream gone" : `↑${branch.ahead} ↓${branch.behind}`}
                      </small>
                    )}
                  </>,
                  branchMenu(branch),
                  () => show(branch.commit),
                  branch.current,
                ),
              )}
            </ul>
          </details>
          <details open>
            <summary>Remotes ({overview?.remotes.length ?? 0})</summary>
            {overview?.remotes.map((remote) => (
              <details key={remote.name} className="git-remote">
                {/* biome-ignore lint/a11y/noStaticElementInteractions: right-click is a shortcut; the toolbar's Fetch fetches every remote. */}
                <summary
                  onContextMenu={menu.onContextMenu([
                    {
                      label: `Fetch ${remote.name}`,
                      run: () => void act("Fetch", { action: "fetch", remote: remote.name }),
                    },
                  ])}
                >
                  {remote.name} ({remote.branches.length})
                </summary>
                <ul className="git-refs">
                  {remote.branches.map((branch) =>
                    row(
                      `r:${branch.name}`,
                      <span className="git-ref-name">{branch.name.slice(remote.name.length + 1)}</span>,
                      remoteBranchMenu(remote.name, branch),
                      () => show(branch.commit),
                    ),
                  )}
                </ul>
              </details>
            ))}
          </details>
          <details>
            <summary>Tags ({overview?.tags.length ?? 0})</summary>
            <ul className="git-refs">
              {overview?.tags.map((tag) =>
                row(`t:${tag.name}`, <span className="git-ref-name">{tag.name}</span>, tagMenu(tag), () =>
                  show(tag.commit),
                ),
              )}
            </ul>
          </details>
          <details open={(overview?.stashes.length ?? 0) > 0}>
            <summary>Stashes ({overview?.stashes.length ?? 0})</summary>
            <ul className="git-refs">
              {overview?.stashes.map((entry) =>
                row(
                  `s:${entry.index}`,
                  <span className="git-ref-name" title={entry.message}>
                    {entry.message}
                  </span>,
                  stashMenu(entry),
                  () => show(entry.commit),
                ),
              )}
            </ul>
          </details>
          <details>
            <summary>Worktrees ({overview?.worktrees.length ?? 0})</summary>
            <ul className="git-refs">
              {overview?.worktrees.map((worktree) => (
                <li
                  key={worktree.path}
                  className="git-ref git-worktree"
                  aria-current={worktree.current || undefined}
                >
                  <span className="git-ref-name" title={worktree.path}>
                    {worktree.branch ??
                      (worktree.commit ? `detached ${worktree.commit.slice(0, 8)}` : "bare")}
                  </span>
                  <small className="muted mono">{worktree.path}</small>
                </li>
              ))}
            </ul>
          </details>
        </nav>

        <main className="git-main">
          {mode.kind === "changes" ? (
            <GitChanges api={api} />
          ) : (
            <>
              {mode.path && (
                <div className="git-history-bar">
                  <span>
                    History of <span className="mono">{mode.path}</span>
                  </span>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => setMode({ kind: "graph" })}
                  >
                    All commits
                  </button>
                </div>
              )}
              <GitGraph
                commits={commits}
                lanes={!mode.path}
                refs={refs}
                head={overview?.head.commit}
                selected={selected}
                more={more}
                loading={loading}
                loadMore={() => void loadPage(commits.length)}
                select={(commit) => setSelected(commit.id)}
                menu={(commit, event) => menu.at({ x: event.clientX, y: event.clientY }, commitMenu(commit))}
              />
              <section className="git-detail" aria-label="Selected commit">
                {selected ? (
                  <GitCommitView
                    api={api}
                    commit={selected}
                    openCommit={setSelected}
                    fileHistory={(file) => setMode({ kind: "graph", path: file })}
                  />
                ) : (
                  <p className="muted git-detail-note">
                    Select a commit to see its changes. Right-click it for actions.
                  </p>
                )}
              </section>
            </>
          )}
        </main>
      </div>
      {dialog && <GitDialog ask={dialog} close={() => setDialog(undefined)} />}
    </div>
  );
}
