# How does the side column decide what to show?

Beside a conversation there is one column with tabs (ADR 0043). **Flow** is always the first tab; every
artifact the agent made is a tab after it. This note follows how `useSideColumn` in
`apps/desktop/src/SideColumn.tsx` picks what is open, without ever opening a third column.

## 1. Two pieces of state, already there
The column keeps no state of its own for what is shown. It reads two things the app had before:

- whether the Flow panel is open for this conversation: `useFlowOpen(key)` in `WorkflowPanel.tsx`, kept in
  `localStorage` so a conversation opens the way you left it;
- which artifact is shown: `useShownArtifact(conversation)` in `Artifacts.tsx`, kept in memory per window.

An artifact shown wins: its tab is the active one. Otherwise, if Flow is open, the Flow tab is. If neither,
the column is closed and `panel` is `undefined`, so `FlowLayout` gives the thread the whole pane.

## 2. What arrives while you watch
An effect compares the conversation's artifacts with the ones it saw last time (`known`). The first time
it runs, after the events have loaded, it only remembers them: what was there before is not news.

- A **new artifact** while the column is closed opens the column on it (`showArtifact`), as Claude does.
- A new artifact while the column is open does not move you: its id goes into `fresh`, and its tab gets a
  small dot until you click it.
- A **first plan** (`todo` with items) while the column is closed opens the Flow tab, so the plan is in
  sight from its first step.

## 3. The plan while another tab is open
When an artifact's tab is active, the plan would be out of sight. `strip` is then the **flow strip**
(`FlowStrip`): the done steps folded into one `✓ n`, the current step in bold, the steps still open by
number and a meter. The chat or run puts it right above the composer; a click opens the Flow tab.

## 4. Focus
Enlarge sets `focus` for this conversation in a small store (`setFocus`, read with
`useSyncExternalStore`). `FlowLayout` gets `focus` and marks its host `data-focus`; CSS then lets the
column take the room and keeps the thread a narrow column of about 380 px. Leaving the artifact's tab
leaves focus too.

## 5. Where it sits
Only CSS decides where the column goes: in a pane at least 900 px wide (`@container flow`), at the right
of the thread, 280–340 px for Flow and wider for an artifact; in a narrower pane, above the thread with
at most half its height. Nothing in the code measures the window.
