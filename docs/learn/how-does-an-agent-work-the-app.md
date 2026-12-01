# How does an agent work the app?

You can tell any of Vidar's agents "set a schedule for every morning", "rename my other chat" or "hand this
to Vidar in C:\work\site". The agent does it with three tools of the `vidar` group
(`packages/harness/src/vidar-control.ts`), and the service does the rest in
`apps/service/src/vidar-control.ts` and `server.ts`.

## Reading

`vidar_read` with no section lists what there is (chats, runs, tasks, schedules, inbox, spend, accounts,
memory, designs…); with a section it returns that part of the workspace state as JSON, built by the same
`state(actor)` that fills your windows, for the conversation's owner. A long section comes in pages of
16,000 characters. A few parts are never shown: the layout and the remote, Telegram and WhatsApp views,
which can hold pairing codes.

## Finding out what it can ask

There are about 250 request types in `packages/protocol`, the same ones the desktop app sends.
`vidar_catalog` lists those an agent may send, grouped by their first word (`chat`, `run`, `schedule`,
`task`, …). Asked about one type, it answers with that request's fields as JSON Schema, made by
`requestFields` straight from the protocol's zod schema, so it is never out of date.

## Doing

`vidar_do` takes one request, `{"type": "schedule_set", …}`:

1. `kindOf` sorts it: **read** runs at once; **change** waits for approval as the conversation's approval
   mode says (like a shell command); **ask** (deleting, removing, clearing, forgetting, writing to other
   people) waits for you in every mode; **never** is refused with where in the app you do it yourself
   (keys and sign-ins, pairing, the team, remote access, approvals, anything that needs a window, and ending
   or clearing the agent's own conversation).
2. `parseRequest` checks it against the protocol, so you are never asked to approve a request that cannot
   work; a mistake goes back to the agent as the validation message, and it tries again.
3. `handleForAgent` gives it to `handle`, the function every window's request goes through, as the
   conversation's owner (on this computer, the owner). Team roles and every other check apply as if you had
   clicked it.
4. Some requests answer by sending the window a message (opening a run sends its `run_history`). With no
   window, a stand-in socket collects those messages, and the agent gets them with the ack.

## Handing work to Vidar's agent

A chat that should do work in a folder sends `run_start` with engine `vidar`, the folder and a prompt that
carries what the chat learned. The run appears in the sidebar; the chat can follow it with `run_open` or
`agent_read`, and write to it with `agent_send`.
