# How does the right panel show what a chat changed?

The right panel (`RightPanel.tsx`) belongs to the window, not to a conversation. It is a viewer: it is on
screen only while something is open in it, and it has no tabs. A conversation has three things it can show
there, its views: **changes**, **document** and **flow**. This note follows how a chat's files, artifacts
and plan get there, and how the diff is made without asking the service for anything new.

## 1. Every conversation on screen offers its views
`panelViews.ts` is the panel's store, read with `useSyncExternalStore`. Whoever owns something to show
calls `publishPanelViews(owner, views, front)` while it is on screen and takes the views away again when
it leaves. A chat (`Conversations.tsx`) or a run (`RunView.tsx`) calls `useConversationPanel`
(`ConversationPanel.tsx`) with its events, and the hook offers the conversation's views under the
conversation's own name (`chat:<id>` or `run:<id>`). A view is on offer only while it has something to
show: changed files, artifacts, a plan.

A view's id is `<scope>/<name>`, so a chat's document is `chat:<id>/doc` (`conversationViewId` in
`conversationViews.ts`). Two chats side by side each offer their own views, and one chat's document never
opens on the other. Every pane gets `PaneFocusContext` (`nav.tsx`) from `Workspace.tsx`: the focused
pane's conversation passes it as `front`, so its views come first.

## 2. Nothing shows until it is asked for
Offering a view does not open it. `showPanelView(id)` opens the panel on one view, and the thread asks
through `openConversationView` (`conversationViews.ts`):

- A **file chip** under a turn (`Turns.tsx`) opens the changes on that file.
- An **artifact card** opens the document on that version; the Artifacts page does the same after it opens
  the conversation.
- The **Flow** button on the plan line above the message box opens the flow.
- A **new artifact** made in the focused conversation while you watch opens the document on itself, as in
  Claude. It is the only view that opens by itself.

✕ closes the view (`closePanel`). Ctrl+. and the tab strip's right-panel button (`togglePanel`) hide what
is open, else bring back what was closed last, else open the first view on offer, the focused pane's
first.

Switch the pane to another chat and the open view closes. The old conversation left the screen, so its
views are no longer on offer, and the panel shows only what someone offers. The view does not come back by
itself when you return: a chip, a card or Ctrl+. opens it again. Nothing is kept across restarts either.

## 3. Where the diff comes from
`conversationChanges` (`changes.ts`) walks the conversation's events once:

- An edit tool's `tool_call` (Vidar's `edit` and `write`, Claude Code's `Edit`, `MultiEdit`, `Write`)
  carries what it replaced and what it put there (`old_text`/`new_text`, `old_string`/`new_string`, a list
  of `edits`, or a whole file's `content`). Once its `tool_result` says it went through, it becomes a hunk:
  the changed lines with two unchanged lines around them, under the time of the edit.
- The turn's `checkpoint` closes the edits made since the last one and lists every file the turn changed,
  with lines added and removed counted by the harness. Those counts win; a file a command changed has
  counts but no hunk. Edits of the turn still running count from their own diff.
- A `checkpoint_undone` drops that turn's edits: what was undone is not a change any more.

Paths meet through `relativeTo`: an edit that named `C:\work\main\link.c` and a checkpoint that says
`main/link.c` are the same row.

## 4. Undo and Commit
**Undo** sends `chat_undo` (or `run_undo`) for the conversation's first turn that is still kept and
undoable; the harness puts that turn's files back and takes the later turns along, so everything the
conversation changed is gone. **Commit** is there when the chat's folder is inside one of the owner's
projects: it stages each changed file with `project_git` and commits them with the message you give
(the chat's title to start with). The foot shows the project's branch, read with `git_read`.

## 5. The plan and its flow
The plan has one place: the line above the message box (`Plan` in `RunView.tsx`), which you can edit in a
chat. The flow is the Flow panel (`WorkflowPanel.tsx`): the steps with the tool calls made during each,
the turn's helpers and what the agent does now. It is a view opened on demand, not part of the plan line,
because it belongs to one conversation and needs the room; Home's card already shows each conversation's
plan in one line.
