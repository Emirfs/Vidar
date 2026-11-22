# cockpit

A personal workspace where one person directs AI agents, automations and chats from a single place.

## Work

**Workspace**:
The top-level container that owns projects, tasks and members. There is one per user in v1.
_Avoid_: org, team, account

**Project**:
A saved folder with a name, usually a git repository. It groups the runs whose folder is inside it; a run never needs one (ADR 0006).
_Avoid_: repo, workspace

**Folder**:
The directory a run works in (`cwd`). Any folder; the home folder when none is chosen.
_Avoid_: working directory, path (in the UI)

**Task**:
A unit of work the user wants done: a title and description (together the run's prompt), a folder, an engine (with a model where it takes one), a column on the board, a priority and labels. It has zero or more runs; starting it starts one.
_Avoid_: issue, ticket, card (the card is how the board shows a task), job

**Board**:
The tasks in five columns: Backlog, Todo, In progress, Review, Done. A task moves by a drag, by its menu, or by itself when its run starts (In progress) and when the run's turn ends (Review).
_Avoid_: kanban, backlog (Backlog is one column)

**Review**:
The column a task moves to when its run's turn ended or failed: its result waits in the inbox for the user to check.
_Avoid_: QA, done (Done is the user's call)

**Autopilot**:
A task that starts by itself: a schedule whose target creates a task and starts it, so recurring work lands on the board and its result in the inbox.
_Avoid_: cron job, automation, scheduled job

**Schedule**:
A timer that starts a run, writes to a chat, or creates a task and starts it (an autopilot) at set times (every N minutes or hours, daily, on weekdays, or a cron line), with its next fire time and the results of its last fires.
_Avoid_: cron job, scheduled job, timer (as the feature's name)

**Fire**:
One time a schedule went off: on time, late (missed while the service was off), or by "Run now", and what it did.
_Avoid_: execution, trigger (a trigger is what makes it fire)

**Inbox**:
The list of things waiting for the user: task results, schedule results, approvals and questions not answered yet, budget alerts. Each item is unread until opened or marked read, and stays until archived; an answered approval leaves by itself.
_Avoid_: notifications, feed

## Agents

**Engine**:
A pluggable agent implementation that executes runs: Claude Code, omp, or cockpit's own engine (`cockpit`).
_Avoid_: runtime, backend, agent (when the implementation is meant)

**Run**:
One execution of an engine on a prompt in a folder, from start to finish. Its events and usage belong to it.
_Avoid_: session, job, execution

**Conversation**:
Anything in the conversation list: a chat or a run. Not a stored entity of its own.
_Avoid_: session, thread

**Tab**:
One page of the workspace, holding one or more panes. The tab bar names a tab after its focused pane.
_Avoid_: window, workspace

**Pane**:
One region of a tab showing one view: a conversation, the start screen, or a page. Panes split right or down.
_Avoid_: panel (a panel is a card inside a page), split, frame

**Layout**:
The tabs and the tree of panes in each; kept by the service and shared by every window (ADR 0007).
_Avoid_: session, arrangement

**Turn**:
The part of a run from one user message until the agent hands control back (idle): any number of model calls and tool calls.
_Avoid_: step, iteration

**Chat**:
A conversation with cockpit's agent through cockpit's accounts. It works in a folder (home unless the user picks another) with the same tools, approvals, questions, plan and checkpoints as a run of the `cockpit` engine. It never ends; it can be continued, with any model, at any time.
_Avoid_: thread, conversation (as the feature's name), session

**Approval**:
A run's or chat's request for the user to allow an action before its agent continues.
_Avoid_: permission prompt, confirmation

**Raw drawer**:
The opt-in panel that shows a run's raw process or terminal output.
_Avoid_: terminal, console

## Spend

**Provider**:
The company or service that serves a model: Anthropic, OpenAI, a local server.
_Avoid_: vendor

**Account**:
One way to pay a provider: an API key, a subscription login, or a local server. A provider can have several; each has a name and a place in the provider's order.
_Avoid_: credential, key, login (when the whole account is meant)

**Rotation**:
How a run picks among one provider's accounts: *failover* uses the first ready one and moves on when it is limited; *spread* takes turns.
_Avoid_: load balancing, round robin (as the setting's name)

**Limited**:
An account that hit a provider's rate or usage limit; it is skipped until the time the provider (or cockpit's default) gives.
_Avoid_: exhausted, blocked

**Ledger**:
One row per model call: when, which source (cockpit agent, chat, Claude Code, omp), provider, model, account, folder, tokens and cost.
_Avoid_: usage log, stats

**Budget**:
A daily dollar limit for all spend, one provider or one account, and what happens when it is used up: only warn, block calls until midnight, or fall back to another model. Counts billed dollars only.
_Avoid_: quota, limit, cap

**Billed spend / estimated spend**:
Billed: money actually charged (API-key calls). Estimated: what a call would cost at API prices: subscription calls and every cost read from another engine's logs. Always shown apart, never added up.
_Avoid_: cost (alone, when it is unclear which)

**Fallback chain**:
The ordered list of models a run switches to when a budget or a provider limit stops its current model.
_Avoid_: backup model, failover

## Channels

**Gateway**:
A connection between the service and a messaging platform, such as Telegram or WhatsApp.
_Avoid_: bot, bridge, integration

**Pairing**:
Binding a gateway to the one chat that may command cockpit, by sending a one-time code from that chat. Messages from any other chat are ignored.
_Avoid_: login, linking, registration

## Agent toolkit

**Plan**:
The todo list a run's agent keeps for its current work; shown pinned in the run view.
_Avoid_: tasks (a task is F5's unit of work)

**Question**:
Something the agent asks the user mid-run, with options to click; the run waits like for an approval.

**Checkpoint**:
The files one turn changed, with their content from before, so the turn can be undone.
_Avoid_: snapshot, backup

**Helper agent**:
A short-lived agent the run's agent starts with the `task` tool for one self-contained job; read-only unless allowed to write.
_Avoid_: subagent (in UI text), worker

**Compaction**:
Replacing older messages of a long run with a summary so it fits the model's context window.

**Anchor**:
A line number plus a short hash of the line (`12#a3f`) that `read` shows and `edit` uses, so an edit never lands on a line that changed.
