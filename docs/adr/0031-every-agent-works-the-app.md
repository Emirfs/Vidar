# Every agent works the app

The owner wanted one conversation to be their personal agent: told "hand this to Vidar", it starts Vidar's
agent in a folder; it reads their other chats; it does anything they could do in the app. Before this, an
agent reached other agents (`agent_*`, ADR 0021), devices, Jira, designs and the preview pane, but not the
app itself: it could not start a run, set a schedule, move a task, read the inbox or change a setting.

A separate "chat without files" next to "Vidar's agent" was considered and dropped: the chat already does
both, and splitting them would add a hand-off flow and two kinds of conversation for one safety line the
approval modes already draw.

## Decision

Every agent in Vidar (chats, bots, devices' own chats and runs of Vidar's agent) gets the app as a tool group,
`vidar` (`packages/harness/src/vidar-control.ts`):

- `vidar_read`: a section of the workspace state, as the owner's windows get it (chats, runs, tasks,
  schedules, inbox, spend, accounts, memory, designs…). Long sections come in pages.
- `vidar_catalog`: the request types an agent may send, by area; with a type, its fields as JSON Schema
  (`requestFields`, made from the protocol's own schemas).
- `vidar_do`: one request, exactly as a window sends it. The service checks it with `parseRequest` and runs
  it through the same `handle` a window's request goes through (`server.ts`, `handleForAgent`), in the name
  of the conversation's owner, so the owner's role and every check apply. What the service would send that
  window back (`chat_history`, `run_history`, …) is collected by a stand-in socket and given to the agent.

`packages/protocol` stays the one description of what the app can do: a new request is reachable by every
agent the day it exists, with no tool to write.

## What an agent may send

`vidarControl` (`apps/service/src/vidar-control.ts`) sorts every request type:

- **read** (lists, history, search, logs, the ledger): runs unasked.
- **change** (everything else, `run_start` included): a call of tier `exec`, so it waits for approval in the
  "always ask" and "write" modes and runs by itself in yolo.
- **ask** (deletions, removals, clearing, forgetting, and what goes to other people: Jira comments, room
  messages, offering memory to the team): waits for the user in every mode.
- **never**: keys, passwords and sign-ins (accounts, Telegram, WhatsApp and Jira tokens, part supplier keys,
  device keys); who may reach the computer (pairing, remote access, the team, joined computers, the status
  widget's command); approvals and decisions (`chat_answer`, `run_answer`, `notice_decide`); and requests that
  belong to a window (calls, pane relays, uploads, the layout, the preview). The agent is told where in the
  app the user does it. Nor may an agent stop, clear, compact, rewind or delete its own conversation.

The state an agent reads leaves out the layout, the remote, Telegram and WhatsApp views (pairing codes),
the provider catalog and repository suggestions.

Plain chats load the group from the start; device chats, bots and runs load it when they need it
(`load_tools`, ADR 0028).

## Consequences

- "Hand this to Vidar" is `vidar_do` with `run_start` (engine `vidar`, a folder, a prompt carrying what the
  chat knows); the run shows up in the sidebar like any other.
- An agent in yolo mode changes the app without asking, as it already changes files without asking.
- The start screen no longer chooses an engine (ADR 0030 §4): starting Vidar's agent, Claude Code or omp is
  the job of tasks, schedules, the New run dialog and now any chat.
