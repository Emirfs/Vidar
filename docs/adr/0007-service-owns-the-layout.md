# The service owns the tab and pane layout

cockpit's window is a workspace of tabs, each split into panes, after Tern and herdr. Both keep that
structure on their server, not in the window: Tern's daemon owns sessions, tabs and panes, and any number
of windows attach to it; herdr's server keeps workspaces, tabs and panes alive while clients detach.

cockpit does the same. The layout (`Layout` in `packages/protocol/src/layout.ts`) is a list of tabs, each a
binary tree of splits (`row` puts the new pane right, `column` below, with a ratio) whose leaves are panes
showing one view. The service stores it in `ui_state` and sends it in every `state` frame; a window changes
it with `layout_set`. The window applies its own edit at once and adopts the service's copy whenever none of
its edits is still on its way, so the last writer wins.

## Consequences

- The desktop app, a browser tab and later the phone show the same tabs and panes, and they come back after
  the service restarts. Closing a window loses nothing.
- Which tab a window looks at stays in that window (herdr's choice), so two windows can look at different
  tabs. The focused pane is part of the layout and shared.
- Layout changes are pure functions over plain data (`apps/desktop/src/layout.ts`), tested without a DOM.
- The protocol validates every layout (ratios 0.1–0.9, at most 32 tabs, known views), so a broken client
  cannot store a layout no window can draw.
- A browser keeps Ctrl+T and Ctrl+W for itself, so the web build also answers to Alt+T and Alt+W; the
  desktop app gets the Ctrl versions.
