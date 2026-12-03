import type {
  ClientRequest,
  GitAction,
  GitCommitRow,
  GitOverview,
  GitQuery,
  GitReply,
  GitSequence,
} from "@vidar/protocol";
import {
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GitChanges } from "./GitChanges.tsx";
import { GitCommitView } from "./GitCommit.tsx";
import { colorOf, GitGraph, type RefBadge } from "./GitGraph.tsx";
import { graphRows } from "./GitLanes.ts";
import { msg, t } from "./i18n.tsx";
import {
  BranchIcon,
  CloseIcon,
  FetchIcon,
  PullIcon,
  PushIcon,
  SidebarIcon,
  StashIcon,
  SyncIcon,
} from "./icons.tsx";
import { type MenuEntry, useMenu } from "./menu.tsx";
import { RepositorySwitcher } from "./repositories.tsx";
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

/** Below this pane width the refs open as a drawer over the graph instead of beside it. */
const NARROW = 760;
const REFS_KEY = "vidar.git.refs";
const DETAIL_KEY = "vidar.git.detailShare";

const readLocal = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const writeLocal = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};

/** Branches grouped by their first folder (`feature/login` under `feature`), as Fork lists them. */
function branchFolders<T extends { name: string }>(
  branches: readonly T[],
): { folder?: string; branches: T[] }[] {
  const loose: T[] = [];
  const folders = new Map<string, T[]>();
  for (const branch of branches) {
    const slash = branch.name.indexOf("/");
    if (slash < 0) loose.push(branch);
    else {
      const folder = branch.name.slice(0, slash);
      folders.set(folder, [...(folders.get(folder) ?? []), branch]);
    }
  }
  return [
    ...(loose.length > 0 ? [{ branches: loose }] : []),
    ...[...folders].map(([folder, list]) => ({ folder, branches: list })),
  ];
}

const SEQUENCE_LABEL: Record<GitSequence, string> = {
  merge: msg("A merge"),
  rebase: msg("A rebase"),
  "cherry-pick": msg("A cherry-pick"),
  revert: msg("A revert"),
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
      <button
        type="button"
        className="palette-backdrop"
        aria-label={t("Close")}
        tabIndex={-1}
        onClick={close}
      />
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
              {t("Cancel")}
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
      if (!ack.ok || !ack.git) throw new Error(ack.error ?? t("Git could not read this repository."));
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
      // Refs moved outside Vidar (a terminal, another app): the graph is read again.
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
        text: ack.ok ? (ack.git?.kind === "run" ? ack.git.output : "") : (ack.error ?? t("Git failed.")),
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
          failure = ack.error ?? t("Git refused the change.");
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
    // A remote branch level with the local branch that tracks it is folded into that branch's badge.
    const folded = new Set<string>();
    const remoteCommit = new Map(
      overview.remotes.flatMap((remote) => remote.branches.map((branch) => [branch.name, branch.commit])),
    );
    for (const branch of overview.branches) {
      const level = branch.upstream !== undefined && remoteCommit.get(branch.upstream) === branch.commit;
      if (level && branch.upstream) folded.add(branch.upstream);
      const remote = level ? branch.upstream?.split("/")[0] : undefined;
      add(branch.commit, {
        name: branch.name,
        kind: branch.current ? "head" : "branch",
        ...(remote ? { synced: remote } : {}),
      });
    }
    for (const remote of overview.remotes)
      for (const branch of remote.branches)
        if (!folded.has(branch.name)) add(branch.commit, { name: branch.name, kind: "remote" });
    for (const tag of overview.tags) add(tag.commit, { name: tag.name, kind: "tag" });
    return map;
  }, [overview]);

  const current = overview?.branches.find((branch) => branch.current);
  const remoteNames = overview?.remotes.map((remote) => remote.name) ?? [];
  const busy = running !== undefined;
  const target = current?.name ?? "HEAD";

  // ── Lanes: computed here so the sidebar's branches show the colour of their line in the graph ──
  const rows = useMemo(() => (path ? [] : graphRows(commits)), [commits, path]);
  const laneColor = useMemo(() => {
    const map = new Map<string, string>();
    commits.forEach((commit, index) => {
      const row = rows[index];
      if (row) map.set(commit.id, colorOf(row.color) ?? "");
    });
    return map;
  }, [commits, rows]);

  // ── Layout: the graph has the pane; refs and the selected commit come and go ──
  const paneRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const element = paneRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setNarrow(element.clientWidth < NARROW));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [refsWide, setRefsWide] = useState(() => readLocal(REFS_KEY) !== "closed");
  const [refsDrawer, setRefsDrawer] = useState(false);
  const refsOpen = narrow ? refsDrawer : refsWide;
  const toggleRefs = () => {
    if (narrow) setRefsDrawer((open) => !open);
    else
      setRefsWide((open) => {
        writeLocal(REFS_KEY, open ? "closed" : "open");
        return !open;
      });
  };
  const [detailShare, setDetailShare] = useState(() => {
    const stored = Number(readLocal(DETAIL_KEY));
    return stored > 0.15 && stored < 0.85 ? stored : 0.5;
  });
  const resize = (event: PointerEvent<HTMLElement>) => {
    const main = mainRef.current;
    if (!main) return;
    event.preventDefault();
    const box = main.getBoundingClientRect();
    let share = detailShare;
    const move = (next: globalThis.PointerEvent) => {
      share = Math.min(0.85, Math.max(0.15, (box.bottom - next.clientY) / box.height));
      setDetailShare(share);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      writeLocal(DETAIL_KEY, String(share));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // ── Dialogs for actions that need a name, a choice or a confirmation ──
  const newBranch = (from: string, label: string) =>
    setDialog({
      title: t("New branch from {from}", { from: label }),
      fields: [
        { name: "name", label: t("Branch name"), kind: "text", value: "" },
        { name: "checkout", label: t("Check it out"), kind: "check", value: true },
      ],
      confirm: t("Create branch"),
      run: (values) =>
        void act(t("New branch"), {
          action: "branch_create",
          name: String(values.name).trim(),
          from,
          checkout: values.checkout === true,
        }),
    });
  const newTag = (commit: string, label: string) =>
    setDialog({
      title: t("New tag at {at}", { at: label }),
      fields: [
        { name: "name", label: t("Tag name"), kind: "text", value: "" },
        {
          name: "message",
          label: t("Message (makes an annotated tag)"),
          kind: "textarea",
          value: "",
          optional: true,
        },
      ],
      confirm: t("Create tag"),
      run: (values) => {
        const message = String(values.message).trim();
        void act(t("New tag"), {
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
      setOutput({ label: t("Push"), ok: false, text: t("This repository has no remote to push to.") });
      return;
    }
    setDialog({
      title: t("Push {name}", { name: branch.name }),
      fields: [
        { name: "remote", label: t("Remote"), kind: "select", value: remote, options: remoteNames },
        { name: "setUpstream", label: t("Track it as upstream"), kind: "check", value: !branch.upstream },
        {
          name: "force",
          label: t("Force with lease (overwrite the remote branch)"),
          kind: "check",
          value: false,
        },
      ],
      confirm: t("Push"),
      run: (values) => {
        const action: GitAction = {
          action: "push",
          remote: String(values.remote),
          branch: branch.name,
          setUpstream: values.setUpstream === true,
          forceWithLease: values.force === true,
        };
        if (!action.forceWithLease) {
          void act(t("Push"), action);
          return;
        }
        setDialog({
          title: t("Force push {name}?", { name: branch.name }),
          text: t(
            "The branch on {remote} is replaced by yours; commits only it has are lost there. Git refuses if it changed since your last fetch.",
            { remote: action.remote },
          ),
          confirm: t("Force push"),
          danger: true,
          run: () => void act(t("Force push"), action),
        });
      },
    });
  };
  const confirm = (title: string, text: string, label: string, action: GitAction) =>
    setDialog({ title, text, confirm: label, danger: true, run: () => void act(label, action) });
  const resetTo = (commit: string, mode: "soft" | "mixed" | "hard") => {
    const action: GitAction = { action: "reset", commit, mode };
    if (mode !== "hard") return void act(t("Reset ({mode})", { mode }), action);
    confirm(
      t("Hard reset {target} to {commit}?", { target, commit: commit.slice(0, 8) }),
      t(
        "Every uncommitted change is thrown away and the branch moves to this commit. This cannot be undone.",
      ),
      t("Hard reset"),
      action,
    );
  };

  const commitMenu = (commit: GitCommitRow): MenuEntry[] => {
    const short = commit.id.slice(0, 8);
    return [
      {
        label: t("Check out this commit (detached)"),
        run: () => void act(t("Checkout"), { action: "checkout_commit", commit: commit.id }),
      },
      { label: t("New branch here…"), run: () => newBranch(commit.id, short) },
      { label: t("New tag here…"), run: () => newTag(commit.id, short) },
      null,
      {
        label: t("Merge into {target}", { target }),
        run: () => void act(t("Merge"), { action: "merge", from: commit.id, noFastForward: false }),
      },
      {
        label: t("Rebase {target} onto here", { target }),
        run: () => void act(t("Rebase"), { action: "rebase", onto: commit.id }),
      },
      {
        label: t("Cherry-pick into {target}", { target }),
        run: () => void act(t("Cherry-pick"), { action: "cherry_pick", commit: commit.id }),
      },
      {
        label: t("Revert this commit"),
        run: () => void act(t("Revert"), { action: "revert", commit: commit.id }),
      },
      null,
      { label: t("Reset {target} here (soft)", { target }), run: () => void resetTo(commit.id, "soft") },
      { label: t("Reset {target} here (mixed)", { target }), run: () => void resetTo(commit.id, "mixed") },
      {
        label: t("Reset {target} here (hard)…", { target }),
        danger: true,
        run: () => void resetTo(commit.id, "hard"),
      },
      null,
      { label: t("Copy commit id"), run: () => void navigator.clipboard.writeText(commit.id) },
    ];
  };

  const show = (commit: string) => {
    setMode({ kind: "graph" });
    setSelected(commit);
    setRefsDrawer(false);
  };

  const branchMenu = (branch: GitOverview["branches"][number]): MenuEntry[] => [
    ...(branch.current
      ? []
      : [
          {
            label: t("Check out"),
            run: () => void act(t("Checkout"), { action: "checkout", branch: branch.name }),
          },
          {
            label: t("Merge into {target}", { target }),
            run: () => void act(t("Merge"), { action: "merge", from: branch.name, noFastForward: false }),
          },
          {
            label: t("Rebase {target} onto {name}", { target, name: branch.name }),
            run: () => void act(t("Rebase"), { action: "rebase", onto: branch.name }),
          },
          null,
        ]),
    { label: t("Push…"), run: () => push(branch) },
    { label: t("New branch from here…"), run: () => newBranch(branch.name, branch.name) },
    { label: t("New tag here…"), run: () => newTag(branch.commit, branch.name) },
    { label: t("Show in graph"), run: () => show(branch.commit) },
    null,
    {
      label: t("Rename…"),
      run: () =>
        setDialog({
          title: t("Rename {name}", { name: branch.name }),
          fields: [{ name: "name", label: t("New name"), kind: "text", value: branch.name }],
          confirm: t("Rename"),
          run: (values) =>
            void act(t("Rename branch"), {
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
            label: t("Delete…"),
            danger: true,
            run: () =>
              setDialog({
                title: t("Delete branch {name}?", { name: branch.name }),
                text: t(
                  "Git refuses to delete a branch whose commits are not merged anywhere unless you force it.",
                ),
                fields: [
                  {
                    name: "force",
                    label: t("Force (delete even if not merged)"),
                    kind: "check",
                    value: false,
                  },
                ],
                confirm: t("Delete branch"),
                danger: true,
                run: (values) =>
                  void act(t("Delete branch"), {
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
            label: t("Check out {name}", { name: tracking.name }),
            run: () => void act(t("Checkout"), { action: "checkout", branch: tracking.name }),
          }
        : {
            label: t("Check out as a tracking branch…"),
            run: () =>
              setDialog({
                title: t("Check out {name}", { name: branch.name }),
                fields: [{ name: "name", label: t("Local branch name"), kind: "text", value: local }],
                confirm: t("Check out"),
                run: (values) =>
                  void act(t("Checkout"), {
                    action: "checkout_remote",
                    remoteBranch: branch.name,
                    name: String(values.name).trim(),
                  }),
              }),
          },
      {
        label: t("Merge into {target}", { target }),
        run: () => void act(t("Merge"), { action: "merge", from: branch.name, noFastForward: false }),
      },
      {
        label: t("Rebase {target} onto {name}", { target, name: branch.name }),
        run: () => void act(t("Rebase"), { action: "rebase", onto: branch.name }),
      },
      { label: t("New branch from here…"), run: () => newBranch(branch.name, branch.name) },
      { label: t("Show in graph"), run: () => show(branch.commit) },
      null,
      {
        label: t("Delete from {remote}…", { remote }),
        danger: true,
        run: () =>
          confirm(
            t("Delete {name} on {remote}?", { name: local, remote }),
            t("The branch is deleted on the remote {remote} for everyone. Your local branches stay.", {
              remote,
            }),
            t("Delete remote branch"),
            { action: "remote_branch_delete", remote, branch: local },
          ),
      },
    ];
  };

  const tagMenu = (tag: { name: string; commit: string }): MenuEntry[] => [
    {
      label: t("Check out (detached)"),
      run: () => void act(t("Checkout"), { action: "checkout_commit", commit: tag.commit }),
    },
    { label: t("Show in graph"), run: () => show(tag.commit) },
    ...remoteNames.map((remote) => ({
      label: t("Push to {remote}", { remote }),
      run: () => void act(t("Push tag"), { action: "push_tag", remote, tag: tag.name }),
    })),
    null,
    {
      label: t("Delete…"),
      danger: true,
      run: () =>
        confirm(
          t("Delete tag {name}?", { name: tag.name }),
          t("The tag is deleted here; a pushed copy stays on the remote."),
          t("Delete tag"),
          {
            action: "tag_delete",
            name: tag.name,
          },
        ),
    },
  ];

  const stashMenu = (stash: GitOverview["stashes"][number]): MenuEntry[] => [
    {
      label: t("Apply"),
      run: () => void act(t("Apply stash"), { action: "stash_apply", index: stash.index }),
    },
    {
      label: t("Pop (apply and drop)"),
      run: () => void act(t("Pop stash"), { action: "stash_pop", index: stash.index }),
    },
    { label: t("Show changes"), run: () => show(stash.commit) },
    null,
    {
      label: t("Drop…"),
      danger: true,
      run: () =>
        confirm(
          t("Drop {stash}?", { stash: `stash@{${stash.index}}` }),
          t("“{message}” is deleted. This cannot be undone.", { message: stash.message }),
          t("Drop stash"),
          {
            action: "stash_drop",
            index: stash.index,
          },
        ),
    },
  ];

  const stash = () =>
    setDialog({
      title: t("Stash changes"),
      fields: [
        { name: "message", label: t("Message"), kind: "text", value: "", optional: true },
        { name: "untracked", label: t("Include untracked files"), kind: "check", value: true },
      ],
      confirm: t("Stash"),
      run: (values) => {
        const message = String(values.message).trim();
        void act(t("Stash"), {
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
        aria-label={t("Actions")}
        onClick={(event: MouseEvent<HTMLElement>) => menu.below(event, entries)}
      >
        …
      </button>
    </li>
  );

  const changesCount = overview?.changes.length ?? 0;
  const sequence = overview?.sequence;

  if (!project) return <p className="muted git-detail-note">{t("This project no longer exists.")}</p>;
  return (
    <div className="git-pane" ref={paneRef}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the drawer or the commit; both have buttons too. */}
      <div
        className="git-client"
        data-refs={refsOpen ? "open" : "closed"}
        data-narrow={narrow || undefined}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || dialog) return;
          if (refsDrawer && narrow) setRefsDrawer(false);
          else if (selected) setSelected(undefined);
          else return;
          event.stopPropagation();
        }}
      >
        <header className="git-toolbar">
          <button
            type="button"
            className="git-refs-toggle"
            aria-pressed={refsOpen}
            aria-label={refsOpen ? t("Hide branches") : t("Show branches")}
            title={refsOpen ? t("Hide branches") : t("Show branches")}
            onClick={toggleRefs}
          >
            <SidebarIcon />
          </button>
          <span className="git-title">
            <RepositorySwitcher projectId={project.id} name={project.name} />
          </span>
          <span className="git-head muted">
            {overview?.head.branch
              ? t("on {branch}", { branch: overview.head.branch })
              : overview?.head.commit
                ? t("detached at {commit}", { commit: overview.head.commit.slice(0, 8) })
                : ""}
            {current &&
              (current.ahead > 0 || current.behind > 0) &&
              ` · ↑${current.ahead} ↓${current.behind}`}
          </span>
          <fieldset className="git-modes" aria-label={t("View")}>
            <button
              type="button"
              aria-pressed={mode.kind === "graph"}
              onClick={() => setMode({ kind: "graph" })}
            >
              {t("History")}
            </button>
            <button
              type="button"
              aria-pressed={mode.kind === "changes"}
              onClick={() => setMode({ kind: "changes" })}
            >
              {t("Local changes")}
              {changesCount > 0 && <span className="git-modes-count">{changesCount}</span>}
            </button>
          </fieldset>
          <span className="git-toolbar-actions">
            <button
              type="button"
              className="git-tool"
              disabled={busy}
              title={t("Fetch")}
              onClick={() => void act(t("Fetch"), { action: "fetch" })}
            >
              <FetchIcon />
              <span>{t("Fetch")}</span>
            </button>
            <button
              type="button"
              className="git-tool"
              disabled={busy || !current?.upstream}
              title={
                current?.upstream
                  ? t("Pull from {upstream}", { upstream: current.upstream })
                  : t("This branch has no upstream")
              }
              onClick={(event) =>
                menu.below(event, [
                  {
                    label: t("Pull (merge)"),
                    run: () => void act(t("Pull"), { action: "pull", rebase: false }),
                  },
                  {
                    label: t("Pull (rebase)"),
                    run: () => void act(t("Pull"), { action: "pull", rebase: true }),
                  },
                ])
              }
            >
              <PullIcon />
              <span>{t("Pull")}</span>
            </button>
            <button
              type="button"
              className="git-tool"
              disabled={busy || !current}
              title={t("Push")}
              onClick={() => push()}
            >
              <PushIcon />
              <span>{t("Push")}</span>
            </button>
            <button
              type="button"
              className="git-tool"
              disabled={busy || !overview?.head.commit}
              title={t("Branch")}
              onClick={() => overview?.head.commit && newBranch(overview.head.commit, target)}
            >
              <BranchIcon />
              <span>{t("Branch")}</span>
            </button>
            <button
              type="button"
              className="git-tool"
              disabled={busy || changesCount === 0}
              title={t("Stash")}
              onClick={stash}
            >
              <StashIcon />
              <span>{t("Stash")}</span>
            </button>
            <button
              type="button"
              className="git-tool"
              title={t("Refresh")}
              onClick={() => {
                void refresh();
                setGeneration((count) => count + 1);
              }}
            >
              <SyncIcon />
              <span>{t("Refresh")}</span>
            </button>
          </span>
        </header>

        {running && (
          <div className="git-running" role="status">
            <span>{t("Running: {label}…", { label: running.label })}</span>
            {running.opId && (
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => void request({ type: "git_cancel", opId: running.opId })}
              >
                {t("Cancel")}
              </button>
            )}
          </div>
        )}
        {sequence && (
          <div className="git-sequence" role="status">
            <span>
              {t("{operation} is in progress. Resolve conflicts in Local changes, then continue.", {
                operation: t(SEQUENCE_LABEL[sequence]),
              })}
            </span>
            <button
              type="button"
              className="button button-primary button-small"
              disabled={busy}
              onClick={() => void act(t("Continue"), { action: "sequence", step: "continue" })}
            >
              {t("Continue")}
            </button>
            {sequence !== "merge" && (
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => void act(t("Skip"), { action: "sequence", step: "skip" })}
              >
                {t("Skip")}
              </button>
            )}
            <button
              type="button"
              className="button button-secondary button-small git-danger"
              disabled={busy}
              onClick={() =>
                confirm(
                  t("Abort the {operation}?", { operation: t(SEQUENCE_LABEL[sequence]) }),
                  t(
                    "The repository goes back to how it was before it started; conflict resolutions so far are lost.",
                  ),
                  t("Abort"),
                  { action: "sequence", step: "abort" },
                )
              }
            >
              {t("Abort")}
            </button>
          </div>
        )}
        {output && (
          <div className="git-output" data-ok={output.ok} role={output.ok ? "status" : "alert"}>
            <div className="git-output-head">
              <strong>
                {output.ok
                  ? t("{label}: done", { label: output.label })
                  : t("{label}: failed", { label: output.label })}
              </strong>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => setOutput(undefined)}
              >
                {t("Dismiss")}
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

        {refsOpen && narrow && (
          <button
            type="button"
            className="git-scrim"
            aria-label={t("Hide branches")}
            onClick={() => setRefsDrawer(false)}
          />
        )}
        {refsOpen && (
          <nav className="git-sidebar" aria-label={t("Repository")}>
            <details open>
              <summary>{t("Branches ({count})", { count: overview?.branches.length ?? 0 })}</summary>
              {branchFolders(overview?.branches ?? []).map(({ folder, branches }) => {
                const list = (
                  <ul className="git-refs">
                    {branches.map((branch) =>
                      row(
                        `b:${branch.name}`,
                        <>
                          <span
                            className="git-lane-dot"
                            aria-hidden="true"
                            style={
                              { "--lane": laneColor.get(branch.commit) ?? "var(--muted)" } as CSSProperties
                            }
                          />
                          <span
                            className="git-ref-name"
                            title={
                              branch.upstream
                                ? t("{branch} tracks {upstream}", {
                                    branch: branch.name,
                                    upstream: branch.upstream,
                                  })
                                : branch.name
                            }
                          >
                            {folder ? branch.name.slice(folder.length + 1) : branch.name}
                          </span>
                          {branch.current && <span className="git-here">{t("current")}</span>}
                          {branch.gone ? (
                            <small className="git-track" data-gone>
                              {t("upstream gone")}
                            </small>
                          ) : (
                            <>
                              {branch.ahead > 0 && (
                                <small
                                  className="git-track"
                                  data-dir="ahead"
                                  title={t("{count} commits to push", { count: branch.ahead })}
                                >
                                  ↑{branch.ahead}
                                </small>
                              )}
                              {branch.behind > 0 && (
                                <small
                                  className="git-track"
                                  data-dir="behind"
                                  title={t("{count} commits to pull", { count: branch.behind })}
                                >
                                  ↓{branch.behind}
                                </small>
                              )}
                            </>
                          )}
                        </>,
                        branchMenu(branch),
                        () => show(branch.commit),
                        branch.current,
                      ),
                    )}
                  </ul>
                );
                if (!folder) return <div key="">{list}</div>;
                const holdsCurrent = branches.some((branch) => branch.current);
                return (
                  <details
                    key={folder}
                    className="git-folder"
                    open={holdsCurrent || (overview?.branches.length ?? 0) <= 12}
                  >
                    <summary>
                      {folder} <span className="git-folder-count">{branches.length}</span>
                    </summary>
                    {list}
                  </details>
                );
              })}
            </details>
            <details open>
              <summary>{t("Remotes ({count})", { count: overview?.remotes.length ?? 0 })}</summary>
              {overview?.remotes.map((remote) => (
                <details key={remote.name} className="git-remote">
                  {/* biome-ignore lint/a11y/noStaticElementInteractions: right-click is a shortcut; the toolbar's Fetch fetches every remote. */}
                  <summary
                    onContextMenu={menu.onContextMenu([
                      {
                        label: t("Fetch {name}", { name: remote.name }),
                        run: () => void act(t("Fetch"), { action: "fetch", remote: remote.name }),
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
              <summary>{t("Tags ({count})", { count: overview?.tags.length ?? 0 })}</summary>
              <ul className="git-refs">
                {overview?.tags.map((tag) =>
                  row(`t:${tag.name}`, <span className="git-ref-name">{tag.name}</span>, tagMenu(tag), () =>
                    show(tag.commit),
                  ),
                )}
              </ul>
            </details>
            <details open={(overview?.stashes.length ?? 0) > 0}>
              <summary>{t("Stashes ({count})", { count: overview?.stashes.length ?? 0 })}</summary>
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
              <summary>{t("Worktrees ({count})", { count: overview?.worktrees.length ?? 0 })}</summary>
              <ul className="git-refs">
                {overview?.worktrees.map((worktree) => (
                  <li
                    key={worktree.path}
                    className="git-ref git-worktree"
                    aria-current={worktree.current || undefined}
                  >
                    <span className="git-ref-name" title={worktree.path}>
                      {worktree.branch ??
                        (worktree.commit
                          ? t("detached {commit}", { commit: worktree.commit.slice(0, 8) })
                          : t("bare"))}
                    </span>
                    <small className="muted mono">{worktree.path}</small>
                  </li>
                ))}
              </ul>
            </details>
          </nav>
        )}

        <main className="git-main" ref={mainRef}>
          {mode.kind === "changes" ? (
            <GitChanges api={api} />
          ) : (
            <>
              {mode.path && (
                <div className="git-history-bar">
                  <span>
                    {t("History of")} <span className="mono">{mode.path}</span>
                  </span>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => setMode({ kind: "graph" })}
                  >
                    {t("All commits")}
                  </button>
                </div>
              )}
              <GitGraph
                commits={commits}
                rows={rows}
                refs={refs}
                head={overview?.head.commit}
                selected={selected}
                more={more}
                loading={loading}
                loadMore={() => void loadPage(commits.length)}
                select={(commit) => setSelected(commit.id)}
                menu={(commit, event) => menu.at({ x: event.clientX, y: event.clientY }, commitMenu(commit))}
              />
              {selected ? (
                <section
                  className="git-detail"
                  aria-label={t("Selected commit")}
                  style={{ flexBasis: `${detailShare * 100}%` }}
                >
                  <div className="git-detail-bar">
                    <button
                      type="button"
                      className="git-detail-grip"
                      aria-label={t("Drag to resize")}
                      title={t("Drag to resize")}
                      onPointerDown={resize}
                    />
                    <button
                      type="button"
                      className="git-detail-close"
                      aria-label={t("Close the commit")}
                      title={t("Close the commit (Esc)")}
                      onClick={() => setSelected(undefined)}
                    >
                      <CloseIcon />
                    </button>
                  </div>
                  <GitCommitView
                    api={api}
                    commit={selected}
                    openCommit={setSelected}
                    fileHistory={(file) => setMode({ kind: "graph", path: file })}
                  />
                </section>
              ) : (
                <p className="muted git-graph-hint">
                  {t("Select a commit to see its changes. Right-click it for actions.")}
                </p>
              )}
            </>
          )}
        </main>
      </div>
      {dialog && <GitDialog ask={dialog} close={() => setDialog(undefined)} />}
    </div>
  );
}
