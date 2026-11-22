import { useId } from "react";
import { useStore } from "./store.tsx";
import { folderLabel } from "./ui.tsx";

/** The folder the last run or chat started in, offered first next time, like a terminal opening where you left it. */
const LAST_FOLDER_KEY = "cockpit.lastFolder";

export const lastFolder = (): string => localStorage.getItem(LAST_FOLDER_KEY) ?? "~";
export const rememberFolder = (folder: string): void => localStorage.setItem(LAST_FOLDER_KEY, folder);

/**
 * Where a run or chat works. Any folder: type a path (`~` is the home folder) or pick one of the recent run
 * folders, projects and repositories the service found. Nothing has to be registered first.
 */
export function FolderInput({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (folder: string) => void;
  className?: string;
}) {
  const { workspace } = useStore();
  const listId = useId();
  const home = workspace?.homeDir;
  const seen = new Set<string>();
  const options: { path: string; hint: string }[] = [];
  const offer = (path: string, hint: string) => {
    const key = path.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    options.push({ path, hint });
  };
  if (home) offer(home, "Home");
  for (const path of workspace?.recentFolders ?? []) offer(path, "Recent");
  for (const project of workspace?.projects ?? []) offer(project.path, `Project ${project.name}`);
  for (const path of workspace?.suggestions ?? []) offer(path, "Repository");

  return (
    <>
      <input
        className={className}
        value={value}
        list={listId}
        spellCheck={false}
        placeholder="~ (home folder)"
        aria-label="Folder"
        title="The folder the agent works in. Any folder works; ~ is your home folder."
        onChange={(event) => onChange(event.target.value)}
      />
      <datalist id={listId}>
        {options.map((o) => (
          <option key={o.path} value={folderLabel(o.path, home)}>
            {o.hint}
          </option>
        ))}
      </datalist>
    </>
  );
}
