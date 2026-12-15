# How does the right panel show what a chat changed?

The right panel (`RightPanel.tsx`) belongs to the window, not to a conversation. Its first tab is Home;
after it come the tabs of the conversation you are working in: **Changes**, **Document** and **Plan**.
This note follows how a chat's files, artifacts and plan get there, and how the diff is made without
asking the service for anything new.

## 1. Only the focused conversation publishes
Every pane gets `PaneFocusContext` (`nav.tsx`) from `Workspace.tsx`: true for the focused pane. A chat
(`Conversations.tsx`) or a run (`RunView.tsx`) calls `useConversationPanel` (`ConversationPanel.tsx`) with
its events. While its pane is focused, the hook hands its tabs to `publishPanelTabs("conversation", tabs)`,
a small module store the panel reads with `useSyncExternalStore`. Every conversation uses the same owner
name, so focusing another pane replaces the tabs instead of adding a second set. Click into another chat
and its Changes are what the panel shows.

## 2. A tab only while it has something to show
Each tab has a content string: the changed files with their counts, the artifacts with their number of
versions, the plan's steps. An empty string means no tab. Closing a tab (its ✕) remembers that string
(`closeConversationTab` in `panelTabs.ts`); the tab stays away until the string changes, so a new edit
brings Changes back and a new version brings Document back. Something in the thread can also ask:
`openConversationTab` forgets the close and calls `showPanelTab`, which opens the panel on that tab.

- A **file chip** under a turn (`Turns.tsx`) opens Changes on that file.
- An **artifact card** opens Document on that version; the Artifacts page does the same after it opens the
  conversation.
- A **new artifact** made while you watch opens Document on itself, as in Claude.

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

## 5. The plan
The plan stays the composer's top line. The Plan tab is the Flow panel (`WorkflowPanel.tsx`): the steps
with the tool calls made during each, the turn's helpers and what the agent does now. It is a tab, not part
of Home's card, because it belongs to one conversation and needs the room; Home's card already shows each
conversation's plan in one line.
