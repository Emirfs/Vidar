import type { WorkspaceState } from "@vidar/protocol";
import { type InputHTMLAttributes, type Ref, useId } from "react";
import { t } from "./i18n.tsx";
import { FolderIcon } from "./icons.tsx";
import { matchesQuery, Picker, type PickerOption } from "./Picker.tsx";
import { GitChip } from "./repositories.tsx";
import { useStore } from "./store.tsx";
import { folderLabel } from "./ui.tsx";

/** The folder of the last local run, offered again for agents, never implicitly for a chat. */
const LAST_FOLDER_KEY = "vidar.lastFolder";

export const lastFolder = (): string => localStorage.getItem(LAST_FOLDER_KEY) ?? "~";
export const rememberFolder = (folder: string): void => localStorage.setItem(LAST_FOLDER_KEY, folder);

export interface FolderOption {
  path: string;
  /** Where it came from: Home, Recent, Projects, Repositories. */
  source: string;
  /** A project's name. */
  name?: string;
}

/** A folder source as the list headings say it. */
function sourceLabel(source: string): string {
  switch (source) {
    case "Home":
      return t("Home folder");
    case "Recent":
      return t("Recent");
    case "Projects":
      return t("Projects");
    case "Repositories":
      return t("Repositories");
    default:
      return source;
  }
}

/** The folders worth offering, each once: home, recent run folders, projects, then repositories the service found. */
export function folderOptions(workspace: WorkspaceState | undefined): FolderOption[] {
  const seen = new Set<string>();
  const options: FolderOption[] = [];
  const offer = (option: FolderOption) => {
    const key = option.path.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    options.push(option);
  };
  if (workspace?.homeDir) offer({ path: workspace.homeDir, source: "Home" });
  for (const path of workspace?.recentFolders ?? []) offer({ path, source: "Recent" });
  for (const project of workspace?.projects ?? [])
    offer({ path: project.path, source: "Projects", name: project.name });
  for (const path of workspace?.suggestions ?? []) offer({ path, source: "Repositories" });
  return options;
}

/**
 * Where a run or chat works. Any folder: type a path (`~` is the home folder) or pick one of the recent run
 * folders, projects and repositories the service found. Nothing has to be registered first. Inside the
 * composer's folder picker it is the search field (`suggest` off: the picker lists the folders itself).
 */
export function FolderInput({
  value,
  onChange,
  className,
  suggest = true,
  ...field
}: {
  value: string;
  onChange: (folder: string) => void;
  className?: string;
  /** Offers the known folders as the browser's suggestions. */
  suggest?: boolean;
  ref?: Ref<HTMLInputElement>;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const { workspace } = useStore();
  const listId = useId();
  const home = workspace?.homeDir;

  return (
    <>
      <input
        placeholder={t("~ (home folder)")}
        aria-label={t("Folder")}
        title={t("The folder the agent works in. Any folder works; ~ is your home folder.")}
        {...field}
        className={className}
        value={value}
        list={suggest ? listId : undefined}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
      />
      {suggest && (
        <datalist id={listId}>
          {folderOptions(workspace).map((o) => (
            <option key={o.path} value={folderLabel(o.path, home)}>
              {o.name
                ? t("Project {name}", { name: o.name })
                : o.source === "Repositories"
                  ? t("Repository")
                  : sourceLabel(o.source)}
            </option>
          ))}
        </datalist>
      )}
    </>
  );
}

/** The last part of a folder as typed (`~\GitHub\vidar` → `vidar`); the home folder is "Home folder". */
/** The folder's last part ("Home folder" for the home folder), as a chip shows it. */
export function shortFolder(folder: string): string {
  const trimmed = folder.trim().replace(/[\\/]+$/, "");
  if (trimmed === "" || trimmed === "~") return t("Home folder");
  return trimmed.split(/[\\/]/).at(-1) || trimmed;
}

const TYPED = "typed";

/**
 * The composer's folder chip: its short name, opening a searchable list of the folders `folderOptions`
 * knows. The search field is a `FolderInput`, so typing a path and pressing Enter uses that path, the
 * same as the old field did. While the folder is a git repository a Git chip beside it opens the Git client.
 */
export function FolderPicker({ value, onChange }: { value: string; onChange: (folder: string) => void }) {
  const { workspace } = useStore();
  const home = workspace?.homeDir;
  const label = value.trim() || "~";
  return (
    <>
      <Picker
        label={t("Folder")}
        chip={value.trim() ? shortFolder(label) : t("Folder (optional)")}
        chipTitle={
          value.trim()
            ? t("Works in {folder}", { folder: label })
            : t("Choose a folder, or chat using your home folder")
        }
        icon={<FolderIcon />}
        placeholder={t("Search, or type a path (~ is home)")}
        current={label}
        options={(query) => {
          const typed = query.trim();
          const known: PickerOption[] = folderOptions(workspace)
            .map((option) => {
              const shown = folderLabel(option.path, home);
              return {
                id: `${option.source}:${option.path}`,
                value: shown,
                label: option.name ?? (shown === "~" ? t("Home folder") : shortFolder(shown)),
                ...(shown === "~" ? {} : { hint: shown }),
                group: sourceLabel(option.source === "Home" ? "Recent" : option.source),
              };
            })
            .filter((option) => !typed || matchesQuery(`${option.label} ${option.hint ?? "~"}`, typed));
          const exact = known.some((option) => option.value?.toLowerCase() === typed.toLowerCase());
          if (!typed || exact) return known;
          const use: PickerOption = {
            id: TYPED,
            value: typed,
            label: t("Use {path}", { path: typed }),
            group: t("Type a path"),
          };
          // What looks like a path is offered first, so Enter uses it; a word is a search, so matches come first.
          return /^~|[\\/:]/.test(typed) || known.length === 0 ? [use, ...known] : [...known, use];
        }}
        onPick={(option) => onChange(option.value ?? option.label)}
        renderInput={(field, query, search) => (
          <FolderInput {...field} suggest={false} value={query} onChange={search} />
        )}
      />
      <GitChip folder={label} />
    </>
  );
}
