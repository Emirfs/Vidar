# How does a pane go back?

Like a browser tab: every pane remembers the views it showed, and its Back returns to the last one,
scrolled where you left it (ADR 0045, amendment "Home is a page again"). The code is `paneHistory.ts`, used
by `Pane` in `Workspace.tsx`.

## What is remembered

`Pane` calls `noteView(paneId, view, key)` each time its view changes, whatever changed it: a link
(`nav.go`), a place from the sidebar or Ctrl+K landing in this pane, a drop. The view it showed before goes
on the pane's stack with how far its page was scrolled (`noteScroll`, fed by the pane body's scroll
events). Leaving an empty new chat is not a step. The stacks live in memory for this window only: the
layout, which the service keeps and other windows share, never carries them, so a reload starts fresh.

## Going back

The ← at the left of the pane header, Ctrl+[ (the `back` shortcut, rebindable in Appearance) and the
mouse's back button all run the pane's `goBack`. A lone page that heads itself (Home, GitHub, Crew, Boxes)
hides the pane header (`data-bare`), so its own head shows the ← instead (`PageBack`):

1. A page with a step of its own registers it with `usePaneBack(back)` (`nav.tsx`). The Jira page does
   this while an issue is open (`DrawerBack` in `JiraPage.tsx`), so Back closes the issue first.
2. Otherwise `popView` takes the last view off the stack and the pane shows it. When the view arrives,
   `noteView` sees the pane is returning (it does not push again) and hands back the old scroll;
   `restoreScroll` sets it once the page is tall enough, trying for a few seconds while it loads.

The `back` shortcut reaches the focused pane through `paneBacks`, where each pane puts what its Back does
now.

## The Jira page

An open issue has its own ← Back with Esc (`DrawerBack`); Esc works anywhere in the focused pane except in
a field with text in it. In a narrow pane the issue takes the board's place, so the issue's head sticks to
the top while it scrolls and opening an issue scrolls to its top. Closing it scrolls the page back to where
the board was (`useOpenIssue`). The project, "only mine" and the last board read are kept in the module
(`kept`) while the window lives, so coming back from an issue's task page shows the same sprint at once,
and the restored scroll has a page to land on.
