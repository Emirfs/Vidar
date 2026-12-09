import { useEffect, useId, useRef, useState } from "react";
import { insertIntoComposer } from "./Composer.tsx";
import { english, plural, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { rank, unique } from "./paletteMatch.ts";
import { useStore } from "./store.tsx";

export interface Command {
  id: string;
  title: string;
  hint?: string;
  /**
   * What the command opens (`page:spend`, `chat:<id>`, `git:<path>`): commands with the same target show
   * once, the first one listed. Without it the id is the target.
   */
  target?: string;
  /** The thing's own name inside the title (a page, a chat, a project), for ranking a typed query. */
  name?: string;
  /** A sidebar place or a settings page: listed under Places before anything is typed. */
  place?: true;
  run: () => void;
}

const SAVE_LAYOUT_ID = "layout-save";

/**
 * Quick actions and saved layouts, from the workspace state. What is typed can name a layout to save:
 * "Save this layout as “…”" is offered last for any query. Layout snapshots are restored from Settings ›
 * Appearance, not from here: a row per snapshot, named by its time, crowded out everything else.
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
      name: action.title,
      run: () => put(action.text, false),
    });
    // Someone else can change a shared action's text: it is only inserted, never sent unseen.
    if (action.ownerUserId === me)
      list.push({
        id: `qa-send-${action.id}`,
        title: t("Send quick action: {title}", { title: action.title }),
        name: action.title,
        run: () => put(action.text, true),
      });
  }
  for (const template of workspace?.layoutTemplates ?? [])
    list.push({
      id: `layout-apply-${template.id}`,
      title: t("Apply layout: {name}", { name: template.name }),
      name: template.name,
      hint: tabs(template.tabs),
      run: () => void request({ type: "layout_template_apply", templateId: template.id }),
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

/**
 * Ctrl+K / ⌘K palette. Every action in the app is reachable from here, but only once you type: before
 * that it lists the open tabs (Recent) and the places (the sidebar's and the settings pages), so it opens
 * on where you go rather than on every command. Typed, the best matches of the title come first.
 */
export function CommandPalette({
  commands,
  recent,
  onClose,
}: {
  commands: Command[];
  /** The open tabs of this window, other than the one in front. */
  recent: Command[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  const needle = query.trim().toLowerCase();
  const all = unique([...recent, ...commands, ...useWorkspaceCommands(query)]);
  const groups: { label?: string; commands: Command[] }[] = needle
    ? [
        {
          commands: all
            .flatMap((command, order) => {
              // The save entry is named by the query itself: it always matches, and comes last. A title is
              // found by its English too, so "spend" finds the Spend page with the app in Turkish.
              const score =
                command.id === SAVE_LAYOUT_ID
                  ? 9
                  : (rank(command, needle) ?? rank({ ...command, title: english(command.title) }, needle));
              return score === undefined ? [] : [{ command, score, order }];
            })
            .sort((a, b) => a.score - b.score || a.order - b.order)
            .map(({ command }) => command),
        },
      ]
    : [
        { label: t("Recent"), commands: recent },
        // Every place, also one an open tab shows: the list stays the same from one opening to the next.
        { label: t("Places"), commands: unique(commands.filter((command) => command.place)) },
      ].filter((group) => group.commands.length > 0);
  const matches = groups.flatMap((group) => group.commands);
  const active = matches[Math.min(selected, matches.length - 1)];

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => previous?.focus();
  }, []);

  // The selected row stays in view as the arrow keys move it.
  useEffect(() => {
    if (active) document.getElementById(`${listId}-${active.id}`)?.scrollIntoView({ block: "nearest" });
  }, [active, listId]);

  const runCommand = (command: Command | undefined) => {
    if (!command) return;
    onClose();
    command.run();
  };

  const option = (command: Command) => (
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
  );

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
          placeholder={t("Search places, conversations and commands")}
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
            {groups.map((group, index) =>
              group.label ? (
                // biome-ignore lint/a11y/useSemanticElements: a listbox groups its options with role="group"; a fieldset may not sit in it.
                <div key={group.label} role="group" aria-labelledby={`${listId}-group-${index}`}>
                  <div id={`${listId}-group-${index}`} className="palette-group" role="presentation">
                    {group.label}
                  </div>
                  {group.commands.map(option)}
                </div>
              ) : (
                group.commands.map(option)
              ),
            )}
          </div>
        )}
      </div>
    </div>
  );
}
