import { useEffect, useId, useRef, useState } from "react";
import { insertIntoComposer } from "./Composer.tsx";
import { plural, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo } from "./ui.tsx";

export interface Command {
  id: string;
  title: string;
  hint?: string;
  run: () => void;
}

const SAVE_LAYOUT_ID = "layout-save";

/**
 * Quick actions, saved layouts and snapshots, from the workspace state. What is typed can name a layout
 * to save: "Save this layout as “…”" is offered last for any query.
 */
function useWorkspaceCommands(query: string): Command[] {
  const { workspace, request } = useStore();
  const { open } = useNav();
  const put = (text: string, send: boolean) => {
    // No message box on screen: the text waits for the one a new conversation opens.
    if (!insertIntoComposer(text, send)) open({ page: "new" }, "here");
  };
  const tabs = (count: number) => plural(count, "{count} tab", "{count} tabs");
  const list: Command[] = [];
  const me = workspace?.team.me.userId;
  for (const action of workspace?.quickActions ?? []) {
    list.push({
      id: `qa-insert-${action.id}`,
      title: t("Insert quick action: {title}", { title: action.title }),
      run: () => put(action.text, false),
    });
    // Someone else can change a shared action's text: it is only inserted, never sent unseen.
    if (action.ownerUserId === me)
      list.push({
        id: `qa-send-${action.id}`,
        title: t("Send quick action: {title}", { title: action.title }),
        run: () => put(action.text, true),
      });
  }
  for (const template of workspace?.layoutTemplates ?? [])
    list.push({
      id: `layout-apply-${template.id}`,
      title: t("Apply layout: {name}", { name: template.name }),
      hint: tabs(template.tabs),
      run: () => void request({ type: "layout_template_apply", templateId: template.id }),
    });
  for (const snapshot of workspace?.layoutSnapshots ?? [])
    list.push({
      id: `layout-restore-${snapshot.id}`,
      title: t("Restore layout snapshot: {when}", { when: timeAgo(snapshot.at) }),
      hint: tabs(snapshot.tabs),
      run: () => void request({ type: "layout_snapshot_restore", snapshotId: snapshot.id }),
    });
  const name = query.trim().slice(0, 80);
  list.push(
    name
      ? {
          id: SAVE_LAYOUT_ID,
          title: t("Save this layout as “{name}”", { name }),
          run: () => void request({ type: "layout_template_save", name }),
        }
      : {
          id: SAVE_LAYOUT_ID,
          title: t("Save this layout as a template…"),
          hint: t("Type its name"),
          run: () => open({ page: "workspace" }, "here"),
        },
  );
  return list;
}

/** Ctrl+K / ⌘K palette. Every action in the app is meant to be reachable from here. */
export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  const needle = query.trim().toLowerCase();
  const all = [...commands, ...useWorkspaceCommands(query)];
  // The save entry is named by the query itself, so it always matches.
  const matches = needle
    ? all.filter((command) => command.id === SAVE_LAYOUT_ID || command.title.toLowerCase().includes(needle))
    : all;
  const active = matches[Math.min(selected, matches.length - 1)];

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => previous?.focus();
  }, []);

  const runCommand = (command: Command | undefined) => {
    if (!command) return;
    onClose();
    command.run();
  };

  return (
    <div className="palette-layer">
      <button
        type="button"
        className="palette-backdrop"
        aria-label={t("Close command palette")}
        tabIndex={-1}
        onClick={onClose}
      />
      <div className="palette" role="dialog" aria-modal="true" aria-label={t("Command palette")}>
        <input
          ref={input}
          value={query}
          placeholder={t("Type a command")}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={active ? `${listId}-${active.id}` : undefined}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
            else if (event.key === "ArrowDown") {
              event.preventDefault();
              setSelected((index) => Math.min(index + 1, matches.length - 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setSelected((index) => Math.max(index - 1, 0));
            } else if (event.key === "Enter") runCommand(active);
          }}
        />
        {matches.length === 0 ? (
          <p className="palette-empty">{t("No command matches “{query}”.", { query })}</p>
        ) : (
          <div id={listId} role="listbox" className="palette-list">
            {matches.map((command) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard selection goes through the combobox input.
              <div
                key={command.id}
                id={`${listId}-${command.id}`}
                role="option"
                tabIndex={-1}
                aria-selected={command === active}
                onMouseMove={() => setSelected(matches.indexOf(command))}
                onClick={() => runCommand(command)}
              >
                <span>{command.title}</span>
                {command.hint && <span className="muted">{command.hint}</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
