/**
 * The git repositories the owner can open in the Git client: the projects, and the repositories the
 * service found on the computer. A found repository becomes a project the first time it is opened, since
 * the Git client works on projects.
 */
import type { WorkspaceState } from "@vidar/protocol";
import { useCallback } from "react";
import { t } from "./i18n.tsx";
import { BranchIcon } from "./icons.tsx";
import { type OpenModifiers, type Placement, useNav } from "./nav.tsx";
import { matchesQuery, Picker, type PickerOption } from "./Picker.tsx";
import { useStore } from "./store.tsx";
import { folderLabel } from "./ui.tsx";

export interface KnownRepository {
  path: string;
  name: string;
  /** Set when it is already a project. */
  projectId?: string;
}

const lastPart = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .at(-1) || path;

/** Projects first, then the repositories found on the computer; the owner's only (the Git client is). */
export function knownRepositories(workspace: WorkspaceState | undefined): KnownRepository[] {
  if (workspace?.team.me.role !== "owner") return [];
  return [
    ...workspace.projects.map((p) => ({ path: p.path, name: p.name, projectId: p.id })),
    ...workspace.suggestions.map((path) => ({ path, name: lastPart(path) })),
  ];
}

/**
 * The repository a folder field points at, as typed (`~\GitHub\vidar`, a full path, either slash). Only
 * the repository's own folder counts, not a folder inside it.
 */
export function repositoryAt(
  folder: string,
  workspace: WorkspaceState | undefined,
): KnownRepository | undefined {
  const typed = folder.trim().replace(/[\\/]+$/, "");
  if (!typed) return undefined;
  const home = workspace?.homeDir;
  const windows = /^[a-z]:[\\/]/i.test(home ?? "");
  const key = (path: string) => {
    const slashes = path.replace(/\\/g, "/");
    return windows ? slashes.toLowerCase() : slashes;
  };
  const wanted = key(typed);
  return knownRepositories(workspace).find(
    (repo) => key(repo.path) === wanted || key(folderLabel(repo.path, home)) === wanted,
  );
}

/** Opens a repository in the Git client, adding a found one as a project first. Resolves to an error or undefined. */
export function useOpenRepository(): (
  repo: KnownRepository,
  how?: OpenModifiers | Placement,
) => Promise<string | undefined> {
  const { request } = useStore();
  const { open } = useNav();
  return useCallback(
    async (repo, how) => {
      let projectId = repo.projectId;
      if (!projectId) {
        const ack = await request({ type: "project_add", path: repo.path });
        if (!ack.ok || !ack.createdId) return ack.error ?? t("This folder could not be added.");
        projectId = ack.createdId;
      }
      open({ page: "git", projectId }, how);
      return undefined;
    },
    [request, open],
  );
}

/** The composer's Git chip, beside the folder chip while the folder is a repository: opens it in the Git client. */
export function GitChip({ folder }: { folder: string }) {
  const { workspace } = useStore();
  const openRepository = useOpenRepository();
  const repo = repositoryAt(folder, workspace);
  if (!repo) return null;
  return (
    <button
      type="button"
      className="chip chip-picker git-chip"
      title={t("Open {name} in the Git client: branches, commits and changes (Shift+click: beside)", {
        name: repo.name,
      })}
      onClick={(event) => void openRepository(repo, event.shiftKey || event.ctrlKey ? event : "right")}
    >
      <BranchIcon />
      <span className="chip-label">Git</span>
    </button>
  );
}

/**
 * The Git client's title: the repository's name, opening a searchable list of every known repository so
 * another one opens in the same pane, as Fork's repository switcher does.
 */
export function RepositorySwitcher({ projectId, name }: { projectId: string; name: string }) {
  const { workspace } = useStore();
  const { go, view } = useNav();
  const openRepository = useOpenRepository();
  const home = workspace?.homeDir;
  const repos = knownRepositories(workspace);
  return (
    <Picker
      label={t("Repository")}
      chip={name}
      chipTitle={t("Switch repository")}
      placeholder={t("Search repositories")}
      emptyMessage={t("No repository matches.")}
      current={projectId}
      options={(query) =>
        repos
          .map(
            (repo): PickerOption => ({
              id: repo.projectId ?? `found:${repo.path}`,
              value: repo.projectId ?? `found:${repo.path}`,
              label: repo.name,
              hint: folderLabel(repo.path, home),
              group: repo.projectId ? t("Projects") : t("Found on this computer"),
            }),
          )
          .filter((option) => !query.trim() || matchesQuery(`${option.label} ${option.hint}`, query))
      }
      onPick={(option) => {
        const repo = repos.find((entry) => (entry.projectId ?? `found:${entry.path}`) === option.id);
        if (!repo) return;
        if (repo.projectId) {
          if (view.page !== "git" || view.projectId !== repo.projectId)
            go({ page: "git", projectId: repo.projectId });
          return;
        }
        void openRepository(repo, "here");
      }}
    />
  );
}
