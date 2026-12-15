# How does a chat work?

A **chat** is a conversation with Vidar's agent: you ask, it answers, and you can come back to it days
later with any model. It works in a folder (your home folder unless you pick another) and has every tool
a run of the `vidar` engine has: it reads, searches, edits and runs commands there, asks before it
changes anything, and keeps a plan. This note follows one chat through the code.

## 1. You press Enter
The start screen (`NewConversation` in `apps/desktop/src/Conversations.tsx`) sends the first message
with the selected model. No file or folder selection is required:

```json
{ "type": "chat_create", "id": "r3", "model": "anthropic/claude-sonnet-4-5", "text": "How does a rainbow form?" }
```

The composer lets you choose a provider, a model from that provider, and either a specific account or
automatic account selection. Choosing a folder adds `cwd`; otherwise the service uses home, even if
your last agent run worked on a project.

The `ack` carries the new chat's id (`createdId`), and the window opens it. Later messages are
`chat_send`; they can carry another `model`, `accountId` or `cwd`, which the chat keeps from then on.

Both requests also carry `controls`, the composer's **Approvals** and **Thinking** choices. Unlike the
model, they are not stored on the chat: they apply to the turn that message starts and nothing else.
The window remembers the last choice in `localStorage`; Approvals starts as YOLO, Thinking as Auto.
The Thinking picker appears only when the model list says the model accepts an effort
(`ModelView.thinkingLevels`, from `packages/llm/src/thinking.ts`). Each wire puts it in its own field
(`reasoning.effort`, Anthropic's `thinking`, Gemini's `thinkingConfig`) and leaves it out when the
account that actually answers does not accept it, so a fallback never fails because of it.

## 2. One agent per chat
`ChatManager` (`apps/service/src/chats.ts`) saves your message in `chat_messages` and hands it to the
chat's **agent session**: `startChat` (`packages/harness/src/chat.ts`), which is the same loop as a run
(`startAgent` in `engine.ts`, see "How does the agent loop work?") with a chat's system prompt. The
session starts on the chat's first message after the service started and stays alive while the service
runs, so the conversation, the plan and the checkpoints stay in memory between your messages. Moving
the chat to another folder starts a new session there.

A model remembers nothing between calls: every call carries the whole conversation. That is why a long
chat costs more per message than a short one, and why it gets compacted (summarised) when it nears the
model's context window.

## 3. Tools and approvals
Every tool has a **tier**, graded as omp grades its tools (`ToolTier` in `tools.ts`): `read` changes
nothing (`read`, `grep`, `glob`, `web_search`, `cd`, read-only device commands), `write` changes files,
in any folder (`write`, `edit`, `move`, `delete`), and `exec` runs code or acts beyond files (`shell`,
device commands and the display, Jira writes). The turn's approval mode, omp's `tools.approvalMode`,
decides which tiers wait (`needsApproval`):

| Mode | Runs unasked | Waits for you |
| --- | --- | --- |
| Always ask | read | write, exec |
| Write | read, write | exec |
| YOLO (default) | everything else | sending mail, approving a pull request |

Some calls wait in every mode: they set `alwaysAsk` on their `PreparedCall`, because they are written in
your name to other people and cannot be taken back. Device calls do not: in YOLO the agent works on a board
by itself. The Jira writes go the other way: they set `unasked` and run in every mode but plan, because
each one shows under the turn with a button that takes it back (`JiraWrite` in `Turns.tsx`). With "Ask
before writing to Jira" on they set `alwaysAsk` instead.

A waiting call shows an approval card with the whole command (`commandSummary` in `tools.ts`) or the
diff and *Allow* / *Deny* (`chat_answer`). Messages from gateways, calls or schedules carry no controls, so their turns run as
Always ask. Questions from the agent show their options as buttons (`chat_reply_question`).
The agent's latest plan is pinned above the thread. A turn that changed files ends with a checkpoint
card; *Undo changes of this turn* (`chat_undo`) puts the files back, whatever the mode. The cards are
the run view's own (`EventCard` in `RunView.tsx`).

Each tool call shows as one line, its name and main argument, that opens to show the output. A failed
call adds a second line that says why, when its output says it (`failureReason` in
`apps/desktop/src/threadNoise.ts`): a stop, the exception a stderr ends with, the exit code, or the
tool's own error text. While the plan is pinned, the `todo` tool's rows are left out (`showsCard` in
`RunView.tsx`): they are the same plan as JSON, and the workflow panel still lists them.

A device's chat gets a note for every board event worth telling, and a board on the bench is plugged in
and out or drops off Wi-Fi many times an hour. A run of those notes of one kind (USB, or online/offline)
shows as one line, "USB plugged in/unplugged 12× · 09:10–09:40 · last: plugged in", that opens to the
lines (`foldNews` in `threadNoise.ts`). Any other row ends the run. This is only how the thread is drawn:
the service keeps every note as it came.

## 4. The answer streams
While the model writes, every piece of text goes out as a `chat_delta` frame. Windows add the pieces to
a **draft**. Deltas are not stored: when a model call is complete the service saves its message and sends
it as a `chat_message`, which replaces the draft. A window that opens the chat halfway through gets the
draft so far in `chat_history`. *Stop* ends the turn (open approvals are denied); the part already
written is kept.

## 5. What is stored
| `role` | What it is | Sent to clients |
| --- | --- | --- |
| `user` | your message; `payload` holds it as the model got it when the agent put a note in front (e.g. that files were undone) | yes, without `payload` |
| `assistant` | the model's text; `payload` holds the provider's full message (thinking, signatures, tool calls) | yes, without `payload` |
| `event` | what the agent did: tool calls and results, approvals, questions, plan, checkpoints, compaction (`event` column) | yes |
| `context` | what only the model needs: tool results in full, and the conversation after a compaction | no |
| `error`, `note` | a failed turn, a stopped one | yes |

After a restart the next message starts a new session, which rebuilds the conversation from these rows
(`toModelMessages`): your messages, the provider's messages exactly as they came, the tool results, and
from the latest compaction on only what it kept. A tool call whose result never arrived (the service
stopped mid-turn) gets a result that says so, because providers refuse a call without one. Checkpoints
are kept only by the live session, so changes from before a restart can no longer be undone.

## 6. Statuses and accounting
A chat is `working` while its agent works, `waiting` while an approval or a question needs you, and
`idle` otherwise. It never ends: you can rename it, delete it, or continue it with another model or in
another folder at any time. Every model call goes through the ledger's metered `Llm`, filed under the
chat's id and folder; the chat's own token and cost totals come from the agent's `usage` events.
