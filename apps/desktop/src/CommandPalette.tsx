import { useEffect, useId, useRef, useState } from "react";

export interface Command {
  id: string;
  title: string;
  hint?: string;
  run: () => void;
}

/** Ctrl+K / ⌘K palette. Every action in the app is meant to be reachable from here. */
export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  const needle = query.trim().toLowerCase();
  const matches = needle
    ? commands.filter((command) => command.title.toLowerCase().includes(needle))
    : commands;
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
        aria-label="Close command palette"
        tabIndex={-1}
        onClick={onClose}
      />
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <input
          ref={input}
          value={query}
          placeholder="Type a command"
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
          <p className="palette-empty">No command matches “{query}”.</p>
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
