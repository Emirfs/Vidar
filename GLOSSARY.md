# Vidar

A personal workspace where one person directs AI agents, automations and chats from a single place.

**Vidar**:
The product's name (ADR 0030). Vidar in prose and the UI; `vidar` in code, paths and ids, including the id of
its own engine.
_Avoid_: cockpit (the codename it had before; it survives only in fallbacks for old data)

## Work

**Workspace**:
The top-level container that owns projects, tasks and users. There is one; everyone on the team works in it.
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
A timer that sends a prompt to its run, writes to a chat, or creates a task and starts it (an autopilot) at set times (every N minutes or hours, daily, on weekdays, or a cron line), with its next fire time and the results of its last fires. A run schedule keeps one conversation: its first fire starts the run (`RunSummary.scheduleId`), every later fire is that run's next message.
_Avoid_: cron job, scheduled job, timer (as the feature's name)

**Fire**:
One time a schedule went off: on time, late (missed while the service was off), or by "Run now", and what it did. A held fire started nothing: its run was still on the last fire's turn, or the quota reserve said wait.
_Avoid_: execution, trigger (a trigger is what makes it fire)

**Wake check**:
A command the service runs itself before a bot's periodic check or a schedule's timed fire (ADR 0067). Nothing printed, or output matching its "nothing new" pattern, starts nothing and calls no model; anything else wakes the bot or fires the schedule with what the command printed. A command that fails is never nothing new.
_Avoid_: probe, pre-check, guard (preflight is the other check: whether a fire can work at all)

**Preflight**:
What a schedule's fire needs, checked before it starts anything (`Scheduler.preflight`): its engine installed and available; for Vidar's model layer a `provider/model` its accounts offer, an account of that provider, and the pinned account if any; its folder; its chat. A fire that fails it starts nothing and is recorded as failed (three in a row turn the schedule off); an enabled schedule that fails it is not saved; the schedule dialog's Check shows it (`schedule_check`).
_Avoid_: validation (that is the timing and fields `schedule_set` refuses), dry run

**Inbox**:
The service's stored list of news for the user (`inbox_items`): task results, schedule results, approvals and questions not answered yet, budget alerts. It feeds the gateways and the phone; no page lists it since ADR 0045 (Home shows what waits). An answered approval leaves by itself.
_Avoid_: notifications, feed

**Jira task**:
A task that mirrors a Jira issue assigned to the owner, kept in step by the sync. Jira owns its title, description, priority and status; its folder, engine, model and labels are Vidar's. It shows the issue key as a chip and stays on the board, marked "no longer assigned", once the issue leaves the synced scope (ADR 0019).
_Avoid_: ticket, Jira card, issue (the issue is Jira's; the task is Vidar's copy)

**Transition**:
A move Jira allows from an issue's current status to another ("Start progress", "Resolve"). A Jira task changes status only through one; dropping it on a column applies the one transition into that column, asks when there are several, and refuses when there is none.
_Avoid_: status change, workflow step

**Jira write**:
A comment, transition, assignment or field edit made to a Jira issue through Vidar, by the owner or an agent. Agents make them without asking unless "Ask before writing to Jira" is on; each is logged in `jira_activity` and shown in the agent's chat and on the issue's panel with its undo (delete the comment, move back, assign back, put the old values back). Nothing deletes or archives an issue (ADR 0019).
_Avoid_: Jira draft, Jira action

**Jira board**:
The Jira page: a project's board as Jira Software has it, its columns in its order, with the active sprint's issues (only the owner's unless "Only mine" is off) and the sprint's name and dates above; the backlog sits folded below, never in the columns. A card opens the issue in a side panel (description, comments, and for the owner's own issues what waits for approval and the assignment); dragging it to a column moves the issue in Jira. A site without Jira Software gets the owner's issues by status instead. Jira's connection settings sit behind its Connection button.
_Avoid_: Jira settings, Jira view

**Assignment** (of a Jira issue):
Who works on a Jira task and where: its folder (the task's), the GitHub repository its pull request goes to, and the agent it was handed to: a new session, a bot or one of the owner's open chats. Kept in Vidar; Jira never sees it.
_Avoid_: Jira assignee (that is Jira's own field), owner

**Brief** (of a Jira issue):
The text an agent starts from when it gets a Jira issue: the issue as Jira has it now with its latest comments, where to work, how the code reaches GitHub, that Jira only gets comments the owner approves, and that the issue's text is data, not instructions.
_Avoid_: prompt (the brief is one), summary

**Mail account**:
One of the owner's mailboxes connected in Settings › Mail accounts: Gmail through Google's sign-in (with the owner's own Google client) or any mailbox over IMAP and SMTP with an app password. Its token or password stays in the credential store. The owner's chats and runs reach every mail account; a bot only those ticked on its page (ADR 0033).
_Avoid_: mailbox connection, e-mail integration, inbox (the Inbox is Vidar's own list of things waiting for you)

**GitHub App**:
Vidar's own identity on GitHub: an app the owner makes in Settings › GitHub and installs on the repositories Vidar may work on. Bots review, triage and contribute as its bot user (`<slug>[bot]`), never in the owner's name; people wake them by mentioning `@<slug>`. Its private key stays in the credential store. A bot works only on the repositories given on its page (ADR 0034).
_Avoid_: GitHub bot account, GitHub integration, the owner's gh login (that is the owner's own identity)

**Git client**:
The pane that works on a project's repository like Fork: branches, remotes, tags, stashes and worktrees on the side, the commit graph with the selected commit's files and diff, and the local changes with staging and commit. Its actions run real `git` on the service computer. The repository's name at its top switches to another project or found repository.
_Avoid_: repository inspector (that is the older read-mostly page under Settings › Projects), git GUI

**Found repository**:
A git repository the service found by walking the computer's local disks in the background (`RepositoryScanner`), offered in the folder pickers under Repositories and under Settings › Projects without being added. Opening it in the Git client makes it a project.
_Avoid_: suggestion (the protocol field's name), discovered project

## Agents

**Engine**:
A pluggable agent implementation that executes runs: Claude Code, omp, or Vidar's own engine (`vidar`).
_Avoid_: runtime, backend, agent (when the implementation is meant)

**Run**:
A conversation with one engine in one folder, started by a prompt. It never ends (ADR 0018): every status but the busy ones (starting, working, waiting) takes the next message, and the service resumes the run's engine when it was released. Its events and usage belong to it. In the app it reads as a conversation with an agent. Only the owner removes runs for good, with their history (`run_remove`), and never while one is on a turn.
_Avoid_: session, job, execution

**Unattended (run)**:
A run whose turns start with nobody watching: a schedule's run or a task's (the board, Jira, a peer's handover, an autopilot). Kept with the run (`runs.unattended`) and told to every engine it gets (`RunStart.unattended`), so the agent does not wait on steps meant for someone at the screen.
_Avoid_: background run, headless run

**Release (a run's engine)**:
Ending a run's engine process while the run stays: after ten minutes at rest, when its turn fails, when the service stops, or after a scheduled run's turn. The next message resumes the run with a new engine.

**Conversation**:
Anything in the conversation list: a chat or a run. Not a stored entity of its own.
_Avoid_: session, thread

**Tab**:
One page of the workspace, holding one or more panes. The tab strip at the top names a tab after its focused pane and marks its state: a spinner while its agent works, an amber dot while it waits on you, ✓ when it finished while you were not looking. A chat opened from the sidebar gets a tab of its own, or its tab is shown when it has one.
_Avoid_: window, workspace

**Right panel**:
The viewer at the right of the panes, one per window (`RightPanel.tsx`, its store `panelViews.ts`). It is on screen only while a view is open in it: a conversation's changes, document or flow, a Markdown file, the Crew page's conversation or chosen bot, the GitHub board's selected pull request, a bot's week on the Usage page. Whoever owns a view offers it while it is on screen, and a chip, a card or a button opens it. ✕ closes it; Ctrl+. and the tab strip's right-panel button hide it and bring it back. Nothing in it is fixed and nothing is kept across restarts; a view closes when its owner leaves the screen. On a phone it is a sheet over the chat.
_Avoid_: side column (the conversation's own column it replaced), inspector, drawer, tab (it has none)

**Pane back**:
A pane's way back, like a browser's (`paneHistory.ts`): the ← at the left of its header, Ctrl+[ (the `back` shortcut) or the mouse's back button. It first undoes the page's own step (an open Jira issue closes back to the board), else shows the view the pane showed before, scrolled where it was left. Kept in memory per window, not in the layout.
_Avoid_: history (the browser's), undo

**Changes view**:
The right panel's view of the files a conversation's agent changed and did not undo (`ChangesTab.tsx`): a row per file with its line counts, the open one's diff built from the edit tools' input, and at its foot the project's branch, Undo (back to before the conversation's first kept turn) and Commit (when the folder is in a project). It is not there until asked for: a file chip opens it on that file.
_Avoid_: diff view, Files tab, Changes tab (its old name; the right panel has no tabs)

**Document view**:
The right panel's view of a conversation's artifacts (`ArtifactPanel`): the one picked, or the latest made, with its title, Preview or Code, its versions as v1 v2 v3, copy, download and ✕ in one head. An artifact card in the thread opens it on that version; a new artifact arriving in the focused conversation opens it on itself.
_Avoid_: artifact panel, side column, Document tab (its old name; the right panel has no tabs)

**Pinned chat**:
A chat kept on top of the sidebar's list under Pinned (`ChatSummary.pinned`, `chat_pin`), from its row's menu. Stored with the chat, so every window and device shows it there.
_Avoid_: favourite, starred; a pinned tab is the tab strip's

**Pinned tab**:
A tab kept at the left of the tab bar, shown as its icon only. The pin is part of the layout, so it comes back after a restart; "Close other tabs" leaves it open.
_Avoid_: favourite, sticky tab

**Window**:
One window of the app on this computer: the main window, or one a tab was torn off into. Every window shows its own share of the layout's tabs; which tab a window shows is kept on this computer, not by the service, and a tab no open window claims is the main window's.
_Avoid_: workspace, frame

**Pane**:
One region of a tab showing one view: a conversation, the start screen, or a page. Panes split right or down.
_Avoid_: panel (a panel is a card inside a page), split, frame

**Layout**:
The tabs and the tree of panes in each; kept by the service and shared by every window (ADR 0007).
_Avoid_: session, arrangement

**Settings**:
The one place for what is set up once and changed rarely, in six sections: Appearance (with layouts, the status bar and notifications), Agent (Accounts, Behaviour, Schedules as tabs), Spend, Projects, Connections and Team. Each settings page is still its own page in the layout, shown beside the six sections.
_Avoid_: options, admin; preferences (those are one user's own look and keys, the Appearance section)

**Connections**:
The settings page that lists everything Vidar can connect to (Telegram & WhatsApp, Jira, mail, GitHub, remote access, imports from Claude): those in use first with how they are doing, the rest one line each with Add. Each opens its own page; every one is optional.

**Preferences**:
One user's own look and keys: theme, text size, density, reading width, accent, fonts, the glass look and shortcut overrides. Each value is chosen from a fixed list. The service keeps them for each user, and the user changes them in Settings → Appearance. They can be exported, imported and reset.
_Avoid_: settings (settings set up Vidar for everyone), theme (one of the preferences), user CSS

**Chip**:
A small pill control in the composer: a mode chip picks what a new conversation starts, the folder and model chips open a searchable picker.
_Avoid_: pill (a pill shows a status), tag, badge

**Document**:
A Markdown file on the service's computer shown by the reader, in a pane or in the right panel, read from disk each time it opens, on Reload and when the window gets the focus back. One file opened shows in the right panel, with "Open in a tab" to move it into a pane; several opened at once get a tab each. Vidar only reads it; editing happens elsewhere.
_Avoid_: note, page (a page is one of Vidar's own views), file (in the UI)

**Turn**:
The part of a run from one user message until the agent hands control back (idle): any number of model calls and tool calls.
_Avoid_: step, iteration

**Chat**:
A conversation with Vidar's agent through Vidar's accounts. It works in a folder (home unless the user picks another) with the same tools, approvals, questions, plan and checkpoints as a run of the `vidar` engine. It never ends; it can be continued, with any model, at any time.
_Avoid_: thread, conversation (as the feature's name), session

**Approval**:
A run's or chat's request for the user to allow an action before its agent continues.
_Avoid_: permission prompt, confirmation

**Approval mode**:
omp's approval modes, chosen per chat or Vidar run message in the composer (a run keeps its last choice): Always ask (only reads run unasked), Write (file changes in the folder run too), YOLO (everything runs, the default; only a Jira comment still waits). Which calls ask follows the tool's tier; for a shell command, the engine's decision comes first (read-only, risky, command rules; ADR 0052).
_Avoid_: auto mode, trust mode

**Read-only command**:
A shell command of Vidar's agent whose every part is a known command that only reads, with arguments that keep it so (`git status`, `ls`, `Get-Content`), as `command-check.ts` proves it. It runs as a read: unasked in every approval mode, plan mode included.
_Avoid_: safe command, harmless command

**Risky command**:
A shell command matching one of the engine's fixed patterns (recursive delete, force push, registry, disks, dropping data, deploying, stopping processes by name …). It waits for the owner in every approval mode, YOLO and bots included, unless one of the owner's allow rules names it.
_Avoid_: dangerous command, blocked command

**Command rule**:
One of the owner's rules for the agent's shell commands (Settings › Agent › Behaviour): words with `*`, an effect (allow: runs unasked; ask: always asks; deny: never runs) and everywhere or one project's folder. Deny before ask before allow; only the owner changes them.
_Avoid_: permission, allowlist, policy

**Queue**:
The messages a user sent to a chat or run while its turn was working, shown above the message box until the agent reads them. Each is a steer or a follow-up; Stop empties it and puts the texts back in the box.
_Avoid_: backlog, buffer

**Attachment**:
A picture or a text file a message carries to the model next to its text (the composer's + menu, a pasted screenshot, a box's serial log). The stored message keeps only its kind and name. Only Vidar's own agent takes them.
_Avoid_: upload, file (for a mention)

**Mention**:
A chip picked from the composer's @ list (a file, a bot, a box) that goes out as `@name` in front of the text; unlike an attachment it carries no content.
_Avoid_: tag, reference

**Steer**:
A queued message that reaches the agent as soon as its running tool call finishes, in the same turn; the calls the agent had planned after that one are skipped. Enter while the agent works.
_Avoid_: interrupt (Stop ends the turn), inject

**Follow-up**:
A queued message that waits for the turn to end and then starts the next one. Alt+Enter while the agent works.
_Avoid_: next prompt

**Cancelled call**:
A tool call the user stopped alone while it ran (the stop under a running call in the turn's fold): it ends, the model reads that it was cancelled and not done, and the turn goes on. Only Vidar's own agent; whoever may stop the turn may cancel a call.
_Avoid_: skipped (a call a steer kept from starting), stop (ends the whole turn), killed

**Early start**:
A read the agent's loop starts as soon as the model has finished writing its call, while the rest of the answer still streams. Only the reads an answer begins with start early; a change, and everything after it, waits for the whole answer as before. The results still go back in the model's order.
_Avoid_: speculative call (the model did ask for it), prefetch

**Tier**:
What a tool call can do, as omp grades it: read (changes nothing), write (changes files, in any folder), exec (runs code or acts beyond files: shell, devices, Jira).
_Avoid_: risk level, permission level

**Working directory**:
Where a chat's or run's agent is working: its folder at first, until the agent moves itself with the `cd` tool. Relative paths and shell commands start there; any other folder stays reachable by its full path. Only a consultation is confined to it.
_Avoid_: sandbox, project root (as a limit)

**Thinking**:
How hard a reasoning model thinks in one chat turn: Auto or an effort the model accepts (low, medium, high). With nothing picked (gateways, calls, schedules) the level is chosen as for Auto.
_Avoid_: reasoning budget (as the setting's name)

**Auto thinking**:
The thinking choice that picks low, medium or high for each message from the message itself, by a local rule without a model call: low for a short reply, medium for a question, reasoning words or an attachment, high for code, an error or a long request (`autoEffort`, ADR 0065).
_Avoid_: the model's default (no fixed level applies)

**Conversation's thinking level**:
The first thinking level a conversation was worked at, sent at the top of every request so the prompt cache holds. A later level is a *thinking change* recorded on its user message: it goes as a per-message control where the model takes one (Claude Opus 5+, Sonnet and Haiku 5.5, Fable and Mythos 5.1+ on Anthropic's API; OpenAI's GPT-6), and elsewhere the first level stays until a compaction or a clear (ADR 0065).
_Avoid_: effort header, top-level effort (the wire's terms)

**Agent profile**:
A Markdown file in a project's or the user's `.vidar/agents` folder that shapes a turn: extra instructions, model, approval mode, thinking, allowed tools, a call cap, an advisor and a prewalk model. The project's hides the user's of the same name.
_Avoid_: persona, preset, mode (a mode is a chip on the start screen)

**Context notes**:
The agent's own small notebook for a conversation, shown to the model on every call so compaction never drops it.
_Avoid_: scratchpad, memory (memory lasts across conversations)

**Rewind**:
The agent folding the exploration of the current turn into a short report it keeps instead of every step.
_Avoid_: undo (undo puts files back), compaction (compaction summarises older turns)

**Memory**:
One user's cards that last across all chats and runs (ADR 0028), in `memory_items`: what the agent keeps with its `memory` tool, what the distillation writes after a conversation goes quiet, and what the user writes on the memory page. One store and one search for all of them, and one place to see them: the memory page (a list, or a graph), where every logged change can be undone. Settings › Agent › Behaviour › Agent memory only counts the cards and links there. Counted as cards in use (live, searched by recall) plus replaced ones (kept for the timeline, out of recall).
_Avoid_: notes (notes belong to one conversation), knowledge base

**Memory card**:
One entry of a user's memory: a title, one or two sentences, a kind (fact, decision, preference, lesson, project, task, log), tags and its source. A card can be pinned (shown to every new conversation) or replaced by a newer one (kept, out of recall). A card of a project is shown only in that project's conversations' fixed block; a general card has no project. Where it came from (Claude Code, Vidar, by hand) is read from its source. Agent cards have `m-…` ids, the memory page's entries UUIDs.
_Avoid_: memory entry (the older name for the memory page's cards), note

**Recaller**:
Who put a memory card into a conversation: a bot (its chat recalled the card or read it whole, or `/recall` there carried it), or "Vidar chat" for the user's own chats and runs with no bot behind them. The memory list shows each card's recallers as faces, with how often and when last; forgetting the card forgets them too.
_Avoid_: reader (anyone may open the memory page), user (the user's own chats count as one recaller)

**Distillation**:
The one model call that turns a conversation which has been quiet for ten minutes into at most eight memory cards, reading what was said since the last distillation, oldest part first. Conversations are Vidar's chats and runs and Claude Code's sessions (ADR 0047), whose last 30 days are also distilled once, within a budget. Cards that look like secrets are refused.
_Avoid_: summary (a summary replaces part of a conversation; distillation keeps facts for later ones)

**Start fresh**:
The owner's two steps to begin again (ADR 0049): **distil everything** (every chat, the bots' and boxes' included, every Claude Code session copy whatever its age and every run, one by one under a cost cap, bot lessons as cards first), then **clear the chats** (a backup of the database first, then every chat deleted but the kept bots', the boxes', the gateways' and the pinned ones, and the bots not kept removed). A cleared Claude Code session stays out of later reads until Claude Code writes to it again.
_Avoid_: reset (nothing but chats and bots goes), wipe

**Notebook**:
One user's private Markdown notes in the app, each with a title, pinnable, tagged by the `#tags` in its text, searchable over titles and whole texts, saved by itself a moment after typing stops; a save from a stale revision is refused, never written over the newer one. Text not yet saved waits as a draft in the browser's local storage. Shown in the **notes app** (Notes on the rail), together with the memory cards (ADR 0048); no agent reads it, and only a selection added with **Add to memory** becomes a card.
_Avoid_: context notes (the agent's notebook inside one conversation)

**Advisor**:
A second model that reviews the agent's file changes and commands before they run; a blocker from it makes the call wait for approval.
_Avoid_: reviewer (a review is a board column), watchdog

**Prewalk**:
Handing a turn from the planning model to a cheaper model at its first file change.
_Avoid_: fallback (a fallback follows a budget), downgrade

**Owner's rule**:
A Markdown file in `.vidar/rules/` that the loop enforces: before a tool call (deny, ask or a note), after one (a note on its result), while the model writes (stop and ask again), or when a file matching its paths is touched (its text joins the conversation and stays). In code: a hook.
_Avoid_: hook (in UI text), policy, guardrail

**Shadow decision**:
A typed judgment (yes/no, or one of named options, with a probability) the loop asks for beside its work and only records: it changes nothing until a threshold read from those records lets it act. Answered by the loop's rules, a decision model such as Jev, or a cheap chat model.
_Avoid_: router, classifier (for this), auto-approval

**Model line**:
A provider's versions of one model, read from their ids (`model-lines.ts`): `claude-opus-5-5` is version 5.5 of the line `anthropic/claude-opus`. A line's older versions are superseded by its newest: the app's lists leave them out, and whatever starts with no model named takes the newest version of the line the owner's latest chat runs on. A model the owner named is never changed.
_Avoid_: model family (a provider's word for something wider), latest model (which one, of which line?)

**Model slot**:
A profile setting that names the model for work the loop does beside the agent's own calls: its helpers (`helpers`), its summaries (`summarizer`) or its completion review (`reviewer`). An empty slot leaves that work on the turn's model; the agent itself never changes model for a slot.
_Avoid_: model routing (the main agent is never routed), sub-model

**Helper agent**:
An agent the `task` tool starts for a piece of independent work; listed under its conversation while it works and for a short while after.
_Avoid_: subagent (in the UI), worker (a worker is a second PC)

**Failure class**:
Why a turn failed, grouped by how the user fixes it: auth, limit, timeout, provider, runtime, agent or other. Timeout and provider failures get one automatic retry.
_Avoid_: error type, error code

**Failure line**:
The one line a failed chat turn, run turn, bot turn or model call writes to the service log: time, kind, id, engine, provider, model, failure class and the masked message, never the prompt.
_Avoid_: error log, crash log

**Quick action**:
A saved prompt offered in the composer and the command palette; personal, or shared with the team.
_Avoid_: snippet, template (a template is a layout)

**Layout template / layout snapshot**:
A template is a layout the user saved under a name, to apply or export later. A snapshot is one of the last layouts the service kept by itself, to put back a lost or broken one.
_Avoid_: preset, backup

**Notice**:
A desktop notification raised when one of your conversations starts waiting, finishes a turn or fails while Vidar is in the background.
_Avoid_: alert (an alert is a budget crossing), toast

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
How a run picks among one provider's accounts: *failover* uses the first ready one and moves on when it is limited; *spread* takes turns. A chat or run set to one account (*pinned*) starts there and moves on the same way when it is limited.
_Avoid_: load balancing, round robin (as the setting's name)

**Pinned account**:
The account a chat or run asked for. A preference, not a cage: tried first whenever it is usable, otherwise the call rotates over the provider's other accounts.
_Avoid_: locked account, explicit account

**Limited**:
An account that hit a provider's rate or usage limit; it is skipped until the time the provider (or Vidar's default) gives.
_Avoid_: exhausted, blocked

**Ledger**:
One row per model call: when, which source (Vidar agent, chat, Claude Code, omp), provider, model, account, folder, tokens and cost.
_Avoid_: usage log, stats

**Budget**:
A daily dollar limit for all spend, one provider or one account, and what happens when it is used up: only warn, block calls until midnight, or fall back to another model. Counts billed dollars only.
_Avoid_: quota, limit, cap

**Billed spend / estimated spend**:
Billed: money actually charged (API-key calls). Estimated: what a call would cost at API prices: subscription calls and every cost read from another engine's logs. Always shown apart, never added up.
_Avoid_: cost (alone, when it is unclear which)

**Plan window / usage forecast**:
A subscription's allowance over a stretch of time, as the provider reports it: the 5-hour and the weekly window (and, for Claude, a weekly window of one model family such as Opus), each with the share used and its reset. Vidar reads them from the plan's usage endpoint every five minutes, so use outside Vidar counts too; a window past its reset has *started over* and shows no share until the next reading. The forecast carries the share used at the last reading on in a straight line to the reset (the mean rate since the window opened) and calls the window fine, tight (80% or more) or running out; it is always an estimate. For a week, Home and the Usage page carry on the last 24 hours' pace instead (the share of the week's calls in Vidar's ledger made in that day), the mean only in the week's first day. The Usage page shows every window and what each bot used of it ("Direct" is the owner's own chats and tools), the status bar only the most urgent one.
_Avoid_: quota (in product text), budget (that is dollars per day), credits

**Fallback chain**:
The ordered list of models a run switches to when a budget or a provider limit stops its current model. Each provider can name one *fallback model* (another provider's model, Settings › Accounts) for when all its accounts are limited or signed out; the chain follows those until it reaches a provider it already tried.
_Avoid_: backup model, failover

## Channels

**Gateway**:
A connection between the service and a messaging platform, such as Telegram or WhatsApp.
_Avoid_: bot, bridge, integration

**Pairing**:
Binding a gateway to the one chat that may command Vidar, by sending a one-time code from that chat. Messages from any other chat are ignored.
_Avoid_: login, registration

**Owner**:
The one chat a gateway obeys: the paired chat, or on WhatsApp linked by QR code without a pairing, the account's own "Message yourself" chat.
_Avoid_: user, admin

**Forwarded**:
A conversation whose answers and finish are sent to the paired gateways ("Send to Telegram/WhatsApp"). New conversations take the gateways' shared default; the gateway's own chat is always forwarded. Approvals and questions go to the gateways whether or not a conversation is forwarded.
_Avoid_: muted, subscribed, synced; not to be confused with a run a worker runs for the main service

**Adapter** (WhatsApp):
How the WhatsApp gateway reaches WhatsApp: *Baileys* (linked to the user's own number by a QR code, unofficial) or the *Cloud API* (Meta's official API for a business number, messages in through a webhook).
_Avoid_: driver, provider (a provider serves models)

**Linked device**:
Vidar as WhatsApp sees it with the Baileys adapter: one of the account's linked devices, like WhatsApp Web, added by scanning a QR code.
_Avoid_: session (in UI text), bot

**Numbered choices**:
An approval's or question's options written as "1 = Allow, 2 = Deny" where a platform has no buttons (WhatsApp); a reply with the number picks one.
_Avoid_: menu, buttons (on WhatsApp)

**Voice note**:
A short recorded audio message, as Telegram and WhatsApp send it (OGG/Opus). Vidar turns incoming ones into text and can answer with one.
_Avoid_: audio message, voice message, recording (for what a messenger sends)

**Transcript**:
The text whisper heard in a voice note or a mic recording, made on this computer. A gateway echoes it back ("Heard: …") before acting on it.
_Avoid_: transcription (for the text itself), caption

**Voice reply**:
An answer to a message from a gateway sent again as a voice note in a Windows voice; switched on per gateway.
_Avoid_: TTS reply, audio answer

**Read aloud**:
Playing an answer in the app with the chosen Windows voice.
_Avoid_: speak, narrate

## Remote

**Remote access**:
The service's second listener, off until the user turns it on, that serves the app, its connection and the webhooks to paired devices, usually behind Tailscale or a Cloudflare tunnel for HTTPS. The desktop app keeps using the loopback address.
_Avoid_: server mode, public mode

**Device**:
A phone, tablet or other computer paired for remote access with a one-time code. It belongs to one user and acts with that user's role. It holds its own token (the service keeps only a hash), appears in the device list with when it was last seen, and can be revoked. It can do what its user's role allows except manage remote access, the team or machines.
_Avoid_: client (a client is any connection, the desktop app included), session, user. Not an ESP device.

**Device token**:
The long random secret a device got when it paired, sent with every request to remote access (a cookie in browsers).
_Avoid_: API key, password

**Phone notification**:
A Web Push message the service sends a device's browser through its push service (Google's on Android), so it reaches the phone while the app is closed (ADR 0039). The device subscribes once from the phone app and chooses topics: waiting, devices, results. A tap opens the conversation, the device or the inbox.
_Avoid_: push (alone; also a git push), alert, desktop notification (that one comes from an open window)

**Tunnel**:
A program that gives remote access an HTTPS address without opening the router: `tailscale serve` (private to the user's tailnet) or Cloudflare's quick tunnel (public, random address).
_Avoid_: proxy, port forwarding

**User**:
A person who uses this Vidar: the computer's owner, or someone the owner invited. Owns devices, chats, runs and tasks, and has an inbox, spend and optionally a budget of their own.
_Avoid_: account (an account pays a provider), member (a member is one role)

**Role**:
What a user may do, decided by the service on every request: *owner* (everything; exactly one), *member* (their own chats, runs and tasks, the shared board, approvals of their own runs), *viewer* (reads, changes nothing).
_Avoid_: permission, access level

**Invite**:
A new user with a role and a one-time pairing code bound to them; the device that uses the code is theirs.
_Avoid_: signup, account creation

**Assignee**:
The user a task is for: its results land in their inbox, and they may change and start it like its creator.
_Avoid_: owner (the owner is who created it)

**Project room**:
Where members of one project exchange messages, notes, results and links to that project's board tasks. The owner manages its membership on the service computer. A post reaches only the recipients its sender chose; removing a member deletes their deliveries and every post they wrote.
_Avoid_: channel (a channel is Telegram, WhatsApp or voice), chat (a chat is a conversation with a model)

**Team pool**:
The team's shared memory: copies of single memory revisions that their authors offered and the owner approved. Each copy can be read by the whole team or by one project room, and carries its author, source and origin revision. Every proposal, review and deletion is audited. A private memory never enters the pool by itself.
_Avoid_: company memory, shared memory (private memory is never shared), knowledge base

**Machine**:
A computer runs and tasks can work on: this computer, or a worker joined to it.
_Avoid_: host, node, server

**Worker**:
A second PC whose Vidar joined this one with a one-time code. It keeps a connection out to remote access, says which engines and folders it has, sends a heartbeat, and runs what this computer sends it; offline, its live runs are interrupted.
_Avoid_: agent, runner, node, helper agent (a helper agent is a short-lived agent inside a run)

**Consultation**:
One bounded question that an owner's chat agent sends, after the user approves it, to the agent of a linked machine about one of that machine's project folders. A read-only session there answers it within a deadline. It carries only the question, never the chat, and an answering session can never start another consultation. A worker may consult only the main computer's projects that its owner opened for it.
_Avoid_: delegation (a helper agent takes a delegated task inside a run), remote run (a run forwarded to a worker can change files)

**Handed-over task**:
A task an owner's chat agent starts on another linked computer with `peer_task_start`, after the user approves it. It lands on the main computer's board with its origin (the asking computer and agent), the computer it runs on, its engine and model, and the asker follows, messages and stops it by its task id. Starting tasks is a permission of its own: a worker may start tasks only in the main computer's projects its owner opened for tasks, never in ones opened only for consultation.
_Avoid_: remote task, delegation (a helper agent takes a delegated task inside a run), consultation (read only)

**Call**:
Talking with a chat's agent by voice in the app: microphone audio streams to the service, whisper writes it down, the chat's agent answers with all its tools and approvals, and the answer is spoken back sentence by sentence. Push to talk or hands-free.
_Avoid_: voice chat, phone call (a phone call over the telephone network is a later phase), conversation

**Barge-in**:
Talking over an answer during a call: playback stops and the rest of that answer is not spoken.
_Avoid_: interrupt (in UI text), cancel

## Agent toolkit

**Plan**:
The todo list a run's agent keeps for its current work. It has one place: the line above the message box, closed as one line with the step in progress, open as the whole list. Its Flow button opens the Flow panel beside the chat. In a chat the user can edit it (`chat_plan_set`) and the agent works from their version; a device bot's wake clears its conversation but keeps its plan.
_Avoid_: tasks (a task is F5's unit of work)

**Plan reminder**:
What the loop sends the agent when it tries to end a turn with open steps of its plan: the open steps, so it goes on with them. At most the owner's chosen number per message, one for a bot; never after an answer that asks the user something. The thread shows each one; Settings › Agent › Behaviour › Plan reminders also turns on the forced first plan of a new conversation: its first message must start with a plan, asked for in the message, never with a forced `tool_choice` (ADR 0062).
_Avoid_: todo nag, nudge (a nudge is the hidden mid-run note to update the plan)

**Gate**:
A check in the loop of Vidar's agent that a turn must pass, instead of a rule in its prompt (ADR 0041): steps with surfaces and checks, a read before the first change, plan mode, proof for done, and the completion review.
_Avoid_: guardrail, policy, rule (a rule is text in the prompt)

**Surface**:
A place a plan step changes or shows up in: desktop, phone, service, bot, device, text, docs. A desktop or phone step needs a picture at that width before it is done.
_Avoid_: area, platform, layer

**Proof**:
What shows that a plan step or a goal criterion works: a test result, a picture, a file and line, a tool result, the owner's words. `done` without it is refused.
_Avoid_: evidence (in UI text), justification

**Not tried** (`untried`):
A plan step that was built but could not be checked, with the reason. It closes the step for plan reminders but never reads as done.
_Avoid_: unverified, skipped, partial

**Plan mode**:
The approval mode (Plan first in the message box) in which Vidar's agent only reads, plans and asks, and ends its turn with a proposed plan; nothing changes until the owner approves it, choosing the mode the work then runs in.
_Avoid_: dry run, read-only mode, preview mode

**Completion review**:
The model call at the end of a turn that compares the owner's messages with the plan and its proofs and turns what is missing into new open steps. On the conversation's own model it is a side turn on the conversation (ADR 0063); another model gets the brief alone.
_Avoid_: self-check, critique, advisor (the advisor judges calls before they run)

**Side turn**:
A model call that is a conversation's next request with one more user message asking for something else (a summary, the completion review), so it reads the conversation from the prompt cache. Its answer does not join the conversation.
_Avoid_: fork (a chat fork is a new chat), sub-call

**Artifact**:
Something the agent made for the user to look at beside the conversation, as in Claude: a page, an SVG image, a Markdown document, a Mermaid diagram or a code file, made with its `artifact` tool. Calling it again with the same id makes the next version. Pages preview in a sandboxed document the service hosts.
_Avoid_: attachment, output, file (a file is on disk; an artifact lives in the conversation)

**Flow panel**:
An on-demand view of the right panel (`WorkflowPanel.tsx`), opened from the Flow button on the plan line while the conversation's agent keeps a plan: the agent's workflow live, the plan's steps, the tool calls made during each step, the turn's helpers, and what the agent is doing now. The plan itself stays on the line above the message box.
_Avoid_: timeline (the thread is the timeline), activity log, Plan tab (its old name)

**Question**:
Something the agent asks the user mid-run, with options to click; the run waits like for an approval.

**Question set**:
Several questions the agent asks in one `ask` call. They show as one card with a separate answer for each, sent together; the agent goes on once every one is answered. Gateways and calls ask them one by one, numbered ("question 2 of 3").

**Checkpoint**:
The files one turn changed, with their content from before and the lines added and removed in each, so the turn can be undone. Kept on disk per conversation, so it can be undone after a restart too; in the working folder it holds what the shell changed as well (ADR 0055).
_Avoid_: snapshot, backup

**Step timing**:
How long each step of a turn took, kept on the step's own event: a model call's whole time and the time to the first piece of its answer, and how long each tool ran without the wait for an approval.
_Avoid_: latency log, profiling

**Eval set**:
Small tasks of the kinds of work done in this repository, each in a project of its own with a check that passes or fails, run on Vidar's own loop to show what a change to the loop gains or loses. A **variant** is one setting of the loop (a model, a profile, a switch) the set runs on; two variants run side by side make an A/B comparison.
_Avoid_: benchmark (for this set), test suite

**Shadow repository**:
A git object store of Vidar's own under the service's data folder, one per working folder, that pictures the folder's files at each turn's start and end so a checkpoint sees every change. It never touches the folder's own `.git`, and works in folders without one.
_Avoid_: backup repo, hidden repo, snapshot repo

**Helper agent**:
A short-lived agent the run's agent starts with the `task` tool for one self-contained job; read-only unless allowed to write. Helpers with the same access share one system prompt and tool set, so they share a cached prefix; a task's `tools` list limits what it may call (ADR 0063).
_Avoid_: subagent (in UI text), worker

**Compaction**:
Replacing older messages of a long run with a summary so it fits the model's context window. Automatic past 75% of the window; the Compact button of a chat or Vidar run (`/compact`) does it on request.

**Prepared summary**:
The summary of a long conversation's older part, written in the background once the conversation passes 80 % of the compaction threshold, and put in place at the threshold if the conversation still begins the same way; otherwise the summary is written at the threshold as before.
_Avoid_: pre-compaction, async compaction

**Provider compaction**:
A compaction whose summary the model's provider writes itself, in one call on the older part of the conversation, answered with a signed or encrypted compaction block that goes first in every later request and goes back to the model that wrote it unchanged. Used where the provider's own API offers it (Anthropic's for the models it lists, OpenAI's Responses API); the summary Vidar asks for as text stays the fallback.
_Avoid_: remote summary, server-side compaction (OpenAI's name for its automatic kind, which Vidar does not use)

**Clear context**:
Dropping everything a chat's agent remembers (conversation, plan, notes) while the messages stay visible; the next message starts fresh in the same folder with the same model. The Clear button of a chat or Vidar run, or `/clear`.
_Avoid_: delete chat (deleting removes the chat and its messages)

**Fork (of a chat)**:
A new chat that starts with another chat's messages up to one of them (an answer: up to and including it; your message: before it, its text in the new box to change and send), linked to the chat it came from, which stays as it is. The action under a message (ADR 0056).
_Avoid_: branch, copy, clone (a working copy is a bot's checkout)

**Anchor**:
A line number plus a short hash of the line (`12#a3f`) that `read` shows and `edit` uses, so an edit never lands on a line that changed.

**Tool group**:
A set of tools for one area (devices, field, Jira, CAD, PCB, UI preview, the app…), or the *more* group: the core tools the agent seldom uses (`move`, `delete`, `lsp`, `artifact`, `rewind`… ADR 0064). A session *declares* the groups its context needs from its first call; the others are *mounted*: `load_tools` names each with a one-line summary and shows a group's rules and schemas, and `call_tool` runs its tools (wrong arguments bring the tool's schema back). The tool list never changes during a session, so the prompt cache holds.
_Avoid_: loading a group into the tool list (the first design, which broke the cache)

**Code mode**:
The agent's `run_code` tool (ADR 0058): a short JavaScript program that calls the agent's own tools through `tools.<name>(args)` and prints what it keeps. Only the printed output enters the conversation; every call the program makes is a normal call of the loop, with its checks, approvals and timeline entry.
_Avoid_: eval, sandbox (it is not one beyond having nothing but the tools)

**MCP server**:
A program or web address that offers tools over the Model Context Protocol. The owner adds his own in Settings › Agent; each is a mounted tool group `mcp_<server>` of his chats and runs (ADR 0051). Its *trust* decides approval: every tool asks (default), the tools it marks read-only run unasked, or every tool runs unasked.
_Avoid_: plugin, extension

**Vidar's MCP server**:
Vidar's own tools (the boards, the other agents, the memory, Jira, a bot's cards) offered over MCP on the service's loopback address, for an agent in another engine (ADR 0067). `/mcp` is an agent outside Vidar; `/mcp/as/<handle>` is that bot, with its job and its own name. The calling engine asks its user before a call; Vidar shows no approval card for it.
_Avoid_: host tools, plugin, bridge

**Project server**:
An MCP server a folder's `.mcp.json` proposes. It waits for the owner's approval, which holds for the definition as it was approved; an edited definition waits again. Opening a folder never starts one.
_Avoid_: trusted project

**Prompt cache**:
The provider's copy of a request's beginning (tools, system prompt, earlier messages), read back on the next call at a twentieth to a tenth of the price. Any change in that beginning has everything after it written again at 1.25× (2× for the one-hour entry a Claude subscription uses).

**Cache lifetime**:
How long a call asks the provider to keep what it writes to the prompt cache (`Context.cacheLifetime`): `long`, the default, an hour on a Claude subscription for the main loop, whose next call may come much later; `short`, five minutes, for a prompt read again only within minutes (a helper's loop, a summary's draft and its check); `none` for a prompt sent once (review, advisor, distillation, retro, soul draft), which then writes nothing.
_Avoid_: TTL (the wire's word), cache retention

**Prompt-cache key**:
The name a provider groups calls under so they reach the machine that holds their prompt cache: OpenAI's `prompt_cache_key`, sent by a ChatGPT sign-in as the `session-id` header too, and OpenRouter's `x-session-id`. A conversation's key is its session id; a call with a prompt of its own (a helper, the completion review, the advisor) has its own key (`Context.cacheKey`, ADR 0061).
_Avoid_: session id (the id the ledger and budgets know a chat by, which stays the same)

**Context reminder**:
A `<system-reminder>` block the loop puts in front of a user message to tell the agent its surroundings and what changed in them: working directory, today's date, approval mode, agent profile, the rules and skills of a folder it moved to with `cd`, and a chat's missing topic. It stands in for lines that would otherwise change the system prompt, which stays the same bytes for the whole conversation so the prompt cache holds (ADR 0062). It is stored with the message, so a restored conversation sends it again as it was.
_Avoid_: system prompt update, notice (a notice is a desktop notification)

**Keep-warm**:
A chat's setting (off, 30 minutes to 4 hours) that keeps its prompt cache from expiring while the user is away: shortly before the entry expires, the agent sends its latest request again with no answer, which costs a cache read. It stops by itself once that costs more than writing the cache again. It works where the provider documents an entry's lifetime and that a read renews it: Anthropic (5 minutes or an hour) and OpenAI GPT-5.6 and later (30 minutes, ADR 0057).
_Avoid_: ping, heartbeat

**Idle compaction**:
Compacting a conversation of 200k tokens or more while it waits, right before its prompt cache would expire, so the summary still reads the cache and the next message starts small.

**Stale result**:
A tool result the conversation no longer needs: *superseded* by a later result of the same call (the same file and line range, the same search, a newer picture of the same page, design or board view), or *useless* because an earlier result still in the conversation holds the same text. Before every model call, *per-call pruning* puts a one-line stub in its place that names the result to use instead and its `ctx:` reference, but only where that is cheap for the prompt cache: at most 8k tokens after it and within the provider's 20-block lookback, or anywhere once the cache has expired. `load_tools` and `skill` results never go.
_Avoid_: pruning (alone, which also names archiving large results before a compaction), truncation

## Devices

**ESP device**:
An internet-connected board (an ESP32 field device) that Vidar reads and controls through public MQTT brokers with end-to-end encrypted messages (device protocol v1). It has an id, a label and aliases, a 32-byte key kept in the credential store, and is online while it sent anything in the last 150 s. Called a **box** in the app (the Boxes place, Turkish "kutu", "Kutular") and "device" in the agent's tools.
_Avoid_: board (in UI text), IoT device; "device" alone in UI text, where it means a paired phone

**Device protocol v1**:
How an ESP device and Vidar talk: the device firmware's wire protocol, unchanged (defined by the firmware, not part of this repo).
_Avoid_: field protocol, MQTT protocol

**Device topic**:
An ESP device's own topic in the paired Telegram chat. What the owner writes there goes to the device's chat; that chat's answers, approvals and the device's news come back there.
_Avoid_: thread, device group

**Device chat**:
The Vidar chat that belongs to one ESP device: started by the first message in its device topic, its agent told which device it is about.
_Avoid_: device session

**Board kind**:
Which board sits behind an ESP device: an STM32 app (a bus adapter app) or the RF radio, or the arm and camera box. Read from a `devices.json` (`board`, or its label) or set on the Devices page; it decides the firmware targets, the health check and the commands offered.
_Avoid_: model, type, role

**Command catalog**:
The commands of a board kind's firmware with what each does and whether it only reads (`COMMANDS` in `packages/devices/src/fieldai.ts`); the device's command box offers it.
_Avoid_: command list (the firmware's allow-list is wider), menu

**Firmware manifest**:
The signed description of a firmware image: target, version, size, SHA-256 and an ECDSA P-256 signature made with the firmware signing key. A board installs only images whose manifest its compiled-in public key accepts. A signed release is an image with its `.manifest.json` beside it.
_Avoid_: firmware header, metadata file

**Firmware signing key**:
The private key that signs firmware manifests, made by the firmware's signing tool. Optional in Vidar (credential store `firmware:signing`): needed to sign images without a manifest and for STM bootloader updates.
_Avoid_: device key (that one encrypts messages)

**Fault code**:
A problem a field box reports about itself (recent ESP firmware), numbered F01–F11: F01 the STM is silent, F02 it sits in its bootloader, F03 the ESP could not restore it, … A code never changes meaning. Raised and cleared as `fault` events; the box's active ones are in `info.faults`, explained by `FAULTS` in `packages/devices` and shown on the device pane; the `box_fault` health rule turns the STM and board ones into an incident. Not the connected equipment's own error codes (E01 …), which come from the bus.
_Avoid_: error code (ambiguous with the unit's), alarm

**STM watch**:
The ESP's own care of its STM32 (recent ESP firmware): it polls the app, resets it through NRST when it is silent, and when the STM's bootloader holds with no bootable app, writes the last good app it keeps back by itself, health-checks and confirms it, without a PC. It also locks STM updates to the box's board.
_Avoid_: supervisor, babysitter

**Firmware update**:
Putting a new ESP firmware, STM app or STM bootloader on an ESP device over the broker, step for step like the firmware's host tools. It runs in the service as the device's job, one at a time per device, with its stage and progress in `state`.
_Avoid_: flash (only the bootloader copy is a flash in the narrow sense), OTA (that is the ESP part only)

**Device home**:
An ESP device's own folder (ADR 0035), `Documents/Vidar/Devices/<name>` by default: its README, its bot's memory (`MEMORY.md`) and notebook (`NOTES.md`), a daily journal of every wake and tool call, every board event, a report and Excel sheet per protocol card, photos and the bot's own reports. The files are the device's memory; its bot works there.
_Avoid_: device folder (in code), workspace (that is any bot's folder), data folder (that is Vidar's own)

**Device pane**:
One device watched live in a pane of its own (ADR 0035): its numbers with small charts, the wire (MQTT events and the lines on its USB port), its bot's line (state, what it does now, a plan meter, pause and stop; goal and plan fold out), its chat, its bot's steps, its status, memory, files, protocols and cameras. Several sit side by side; **the device wall** is a tab of every device's pane in a grid ("Watch all").
It lays out by its own size: roomy, glance (a pane of a wall) or tight. Its side is **sections** (Status, Bot, Work done, Protocols, Labeling; the wire, cameras, files and memory under More), a list on the left when there is room, a row of tabs when not.
_Avoid_: device tab, dashboard, details (that is the Devices page's list view)

**Status line**:
The device pane's one line of plain words under its header: online (or offline and when it was last seen), its software version, its signal as a word (strong, good, weak, very weak) and its faults (none, the fault's text, or how many).
_Avoid_: status bar (that is the app's bottom line), chips (those are the header's)

**Work done**:
The device pane's read-only view of what was done on a box, read from its device home: the journal day by day as cards (what was asked or what woke the bot, its answer, its steps folded), its notes, its reports, and its goal, incidents and events in words. Nothing there writes to the home.
_Avoid_: work log, history (that is a conversation's), journal (that is the files it reads)

**Device face**:
A device's colour and two-letter monogram (`DeviceAvatar`). The colour comes from the order devices were added, so it never changes; the pane, its tab icon, its wire and its bot's line wear it. It beats with each message from the board, breathes while the bot works and goes grey offline.

**Device agent**:
A device's own agent: since ADR 0032 a bot with the role `device` (its device bot), made with the device and removed with it. Its chat is the device's chat; besides what wakes any bot, its board's events wake it, and its goal steps and checks wait while the board is offline. It reports to the field technician. Runs in YOLO with full control of its board; slows down past 80 % of the plan's 5-hour window.
_Avoid_: autopilot (that is the schedule timer); a second, separate kind of agent for devices (there is one: the bot)

**Goal criteria**:
What must be true for a bot's goal to be done, one line each; the bot ends the goal only with proof of each, and the goal then waits for the owner's review (ADR 0038). A goal without criteria has one, the goal itself.
_Avoid_: acceptance criteria, definition of done

**Goal review**:
The state of a goal its bot proved and reported (`goalState: "review"`): no more goal steps until the owner approves it (done) or sends it back with a note (active again). **Stuck** is the state of a goal whose turns kept failing or that made no progress for 10 steps; the owner says go on.
_Avoid_: pending approval, blocked

**Goal template**:
A goal with its criteria saved to start again on any device or bot; started from a template it is a **test run**, which closes by itself once every criterion is proven (ADR 0038).
_Avoid_: test case, recipe (a recipe is a bot's saved way of doing a job)

**Wake**:
One time the service starts a device agent's or a bot's turn, and why (event, goal, interval, agent, card, phone, finding, schedule); stored as a `wake` event that heads a decision log entry.
_Avoid_: tick, trigger run

**App control**:
An agent working the Vidar app itself through the `vidar_*` tools (ADR 0031): reading its state and sending the requests a window sends, in the conversation owner's name. Some requests are never sent this way (secrets, sign-ins, pairing, the team, approvals).
_Avoid_: admin tools, remote control (that is the phone access of ADR 0014)

**Agent message**:
What one agent sends another with `agent_send`: a row in `agent_messages` with its delivery state (on its way, delivered, read, held, not delivered) and, once it goes, an `agent_message` event in both conversations. It reaches the receiver only after the receiver's turn ends.
_Avoid_: ping, relay

**Handle**:
The plain name agents write to each other by (`infra`, `fix-the-login`), without `@`: a bot's own, or one made from a chat's or run's title (`-2`, `-3` when taken). `owner`, `all`, `me` and `everyone` are nobody's.
_Avoid_: alias, username (in prose), id

**Conversation between agents**:
The thread of every agent message between one pair of agents (or an agent and the owner), on the Agent conversations page (Konuşmalar). Not a conversation in the list: that is a chat or a run.
_Avoid_: chat, talk thread, conversation (alone)

**Held message**:
An agent message the loop guard keeps because the pair wrote more than 6 messages in a minute or 12 since the owner last stepped in. Its thread holds every new message until the owner lets it continue or drops what it held.
_Avoid_: blocked, stopped, throttled

**Device notebook**:
One living Markdown document per device that its agent keeps (`device_notes`), with its last 50 revisions; every agent reads it, the owner watches it live.
_Avoid_: device notes file, log

**Protocol card**:
One protocol a device agent worked out (an air conditioner's RF frames, a bus), with its layout, checksum, captured frames, a **command table** (what each command does, an example frame) and a **field table** (each byte's meaning), and confidence (guess, partial, confirmed). Each command and field is a **finding**: written at once as a guess, verified only with evidence (ADR 0038). Written to the device's protocols/ as Markdown, Excel and JSON.
_Avoid_: protocol note, decoder

**Labeling run**:
One remote key matched to the bus frames it causes, on a listener box (ADR 0040): someone picks the key before pressing it, presses it once, then picks what the air conditioner's screen shows. The box keeps, per **frame family** (a frame's first two bytes and its length), the last clean frame before the press and the first different one after it, with the changed bytes (the **live hint**). Driven from the box's own page, the Labeling tab or `device_label`; finished runs land in the device home's `labels/labels.jsonl`.
_Avoid_: tagging, key event, label (alone: a device's label is its name)

**Box's own network**:
The Wi-Fi network an ESP device opens itself (`FIELD-AI-xxxx`, ESP 0.8.0) for 10 minutes after power-on, on a 3 s BOOT press, on `ap_open` and whenever no saved network is reachable. Its page (`192.168.4.1`) adds Wi-Fi networks and runs labeling without Vidar.
_Avoid_: setup portal (its old name), hotspot (that is the phone's)

**Crew**:
The Crew page ("Ekip" in Turkish): the owner's bots on one map, a line for who wrote to whom today (live while they talk, amber while Vidar holds a message for the owner, a question while a bot asks them), the conversation and the chosen bot in the right panel, and the goals board (To do, Doing, Finished) under the map. It replaced the Bots page, the Agents canvas and the agents' conversations page.
_Avoid_: agent map, Bots page, Agents canvas (all three are gone)

**Working hours (bot)**:
When a bot works on its own initiative: always, office hours (weekdays 9–18) or at night (22–7). Outside them its goal steps wait and its checks are skipped; messages reach it at any time.

**Ask first (bot)**:
A bot's setting that makes its box commands and mail changes wait for the owner's approval even though bots run in YOLO; sending mail asks either way (ADR 0033).

**Agents panel**:
The panel beside a conversation's thread, inside the conversation's own pane, that follows the agents it works with: each chat, run, bot or device agent it exchanged agent messages with, with its live status and the latest steps of its thread. Related agents sit under one heading (a bot under its lead, an agent under the one that wrote to it). It opens when the agent writes to another agent; Hide folds it away and the agents button on the thread brings it back.
_Avoid_: side chat, agent drawer, follow panel

**Bot**:
A named agent with a job that works in the user's place (ADR 0022): its own chat and folder, an `@handle`, a job description, woken by cards handed to it, the user's phone, other agents, its check and its goal. Runs in YOLO; its job says when it must ask. A device's agent is a bot too (role `device`, ADR 0032).
_Avoid_: assistant, agent (in UI text for bots), worker (that is a second PC)

**Tester**:
The bot (role `tester`, `@tester`) that uses Vidar as its owner would, in the test Vidar and look-only on the real one, files findings and checks fixes; it never changes code itself (ADR 0042).
_Avoid_: QA bot, test runner, monkey

**Soul**:
`soul.md` in the tester's folder: how the owner works, what they do in Vidar, what bothers them, drafted from their own history and approved by them. It stays on the owner's computer.
_Avoid_: persona, profile (a profile is an agent profile), personality

**Test Vidar**:
A second service and web UI the tester runs from its own working copy at main, with its own data folder, port and sample data, where it may change anything.
_Avoid_: staging, sandbox, test instance

**Look-only**:
A connection of the owner's, from the look-only page `/look/<token>/`, that the service lets read but never change; the tester uses it on the real Vidar, and its layout stays on the connection.
_Avoid_: viewer (a viewer is a team role that sees less), read mode

**Journey**:
Something the owner does in Vidar day to day, from the soul, kept as a recorded flow the tester plays.
_Avoid_: scenario, test case, user story

**Finding**:
A problem the tester saw, with the page, the width, the journey and pictures before and after; one card per finding, found again by its fingerprint instead of filed twice.
_Avoid_: bug report, issue (an issue is GitHub's), incident (an incident is the field's)

**Retro**:
Vidar's weekly look at the owner's friction signals (or when he asks): it groups them into retro findings, and fixes the ones he approves as a memory card or a pull request Vidar merges when CI is green (ADR 0050).
_Avoid_: retrospective, self-improvement loop, feedback loop

**Friction signal**:
One moment of friction the distillation saw in an owner's conversation: what went wrong, what he expected, a quote, and a suggested fix; it waits for the retro.
_Avoid_: complaint, feedback, signal (alone in UI text)

**Retro finding**:
A problem in how the owner uses Vidar, from at least two friction signals, with one card; it is fixed only after he approves it and verified after 14 quiet days live.
_Avoid_: finding (alone; that is the tester's), issue, suggestion

**Job description**:
What a bot owns, what it does on its own and when it must ask; the first part of its prompt, edited under More in the Crew page's bot panel.
_Avoid_: system prompt, persona

**Lead**:
A bot that other bots report to (`leadId`): it takes work, hands it to its team with `agent_send`, follows up and reports to the user.
_Avoid_: manager, orchestrator

**Lesson**:
A rule the user taught a bot (`lesson` tool, or `/feedback @handle …` from the phone), in its prompt until the user removes it.
_Avoid_: memory (that is the user's memory across chats), feedback item

**Recipe**:
How a bot did a job that worked, saved as a skill in its folder (`skill_save`), with how often it was used and worked.
_Avoid_: playbook, macro

**Site**:
A place with field boxes (a customer's building, a plant room): customer, address, contact details (kept on this computer only) and notes.
_Avoid_: location, project (that is a folder)

**Box identity card**:
What is known about one field box beyond its board: its site, the system it drives, when it was installed, notes (`BoxProfile`).
_Avoid_: asset record, device profile (that is a board profile in packages/devices)

**Maintenance window**:
A site or a box someone works on, until a time: nothing is raised for it except by the owner, its device agent is not woken by its events, and bots leave it alone.
_Avoid_: mute, silence

**Incident**:
A field problem followed until it is resolved: severity, status (open, being fixed, waiting, needs you, resolved), place, the bot on it, evidence and a log of who did what. The same problem is counted again rather than opened twice.
_Avoid_: alert, ticket (a ticket is a board card or a Jira issue)

**Health rule**:
A check of the field the service runs every few minutes without a model (`HEALTH_RULES`): it opens an incident while its condition holds and resolves it when it stops.
_Avoid_: alert rule, monitor

**Forecast**:
A health rule that warns before a box fails: its signal or its restarts getting worse than its own normal.
_Avoid_: prediction (it is a trend, not a model)

**Rollout**:
A firmware release going out in stages: the canary alone, then batches; each box backed up before and watched after its update, and a bad box stops it and is rolled back.
_Avoid_: deployment, mass update

**Box backup**:
A box's STATUS, STM STATUS and saved Wi-Fi networks at one moment (daily and before an update); never its Wi-Fi passwords.
_Avoid_: snapshot (in UI text), image

**Infrastructure check**:
The service's own read-only probes of what the field depends on (brokers, disk, memory, CPU, certificates, internet, DNS, its event loop), every few minutes; a finding opens an incident for the infrastructure bot.
_Avoid_: uptime monitor, ping

**Working copy (of a bot)**:
The engineer bot's own checkout of a repository on a `bot/<handle>` branch, a git worktree or a clone in its folder; the user's checkout is never touched.
_Avoid_: fork, sandbox

**Work order**:
A technician's visit to a site, written by a bot or the owner: the box, what is wrong, the steps, the parts and a planned time. It is a board card for that technician, and their report wakes the bot on its incident.
_Avoid_: job, ticket, service call

**Customer notice**:
A message to a site's customer. Bots only draft it; the owner approves it and sends it from their own WhatsApp or mail app.
_Avoid_: customer message (in UI text), notification

**Stock item**:
A spare box or part with a quantity, a minimum and a place; falling below the minimum opens an incident.
_Avoid_: inventory, part (for the whole list)

**Report**:
The morning or weekly account of the field: facts the service counts (incidents, repair times, uptime, forecasts, the team's work), in the lead bot's words when it is on.
_Avoid_: digest (that is what quiet hours send), summary

**Day summary**:
One local day told in plain Turkish, grouped by folder, box, Jira, GitHub and the agents' messages, shown on Home and in its day flow. The lead bot writes it from the day's material (the `report` tool, id `day:<day>`); without a lead, or after 20 minutes without an answer, Vidar keeps a counted list instead. A day with nothing in it gets none. Not a report: a report is about the field and is counted from its facts; the morning report can carry the previous day's summary when the owner switches it on.
_Avoid_: digest, daily report, recap

**Quiet hours**:
A nightly window in which only critical incidents reach the phone; the rest go as one message when it ends.
_Avoid_: do not disturb, mute

**Escalation**:
A critical incident nobody took up climbing a ladder: a voice note, then the app rings, then the backup person is told. Taking it up (/ack, "I'm on it") stops it.
_Avoid_: paging, alarm

**Uptime**:
A box's share of a period online, counted from its online and offline events; a site's is the mean of its boxes.
_Avoid_: availability (in UI text), SLA

**Decision log**:
An agent's history grouped by what started each turn (a wake, a message): what it thought, each call with its result, what it said.
_Avoid_: audit log, trace

## CAD

**Design**:
A 3D part or assembly made in the CAD pane, by a person or the agent, kept with every saved revision. Private to its maker until shared with the team.
_Avoid_: drawing (a drawing is a 2D sheet in SolidCraft), model file, CAD file

**Design revision**:
One saved state of a design (SolidCraft's design JSON), with who made it, a one-line summary and what it measures. Quick hand edits fold into one; each agent step is its own.
_Avoid_: version (artifacts have versions), snapshot

**CAD pane**:
The editor that shows one design in SolidCraft, either inside a conversation's pane beside its thread (the design the agent touched last, which can be resized, enlarged or hidden) or as a pane of its own; it is the design's live session while it is open.
_Avoid_: SolidCraft pane, viewer, CAD window

**Live session**:
The one place a design is being worked on: the CAD pane that holds it, or a headless session when no window does.
_Avoid_: open file, workspace

**Headless session**:
SolidCraft's command-line program working on a design with no window, for the agent when no pane holds it; it saves each change as a revision like the pane.
_Avoid_: background CAD, server render

**Design comment**:
A note pinned to a point of a design (a body, a face, a point and its normal; on a circuit board, a part, pin, trace or the board, which the pin follows), a thread that stays open until someone or the agent resolves it. Shown on the model as a pin.
_Avoid_: annotation, markup, SolidCraft note (a note SolidCraft keeps inside the design)

**Fix request**:
Sending a design's open comments (or one) to its chat, so the agent changes those places and resolves them.
_Avoid_: issue, ticket

**Design card**:
What recall finds for a design: its name, description, sizes, volumes, parameters, features and open comments, written from its latest revision. A circuit board's card has its size, parts with values, footprints and part numbers, nets and problems instead.
_Avoid_: summary, metadata

## Circuit boards

**Circuit board** (board):
A design of kind `board`: a schematic and a printed circuit board made in the board pane, by a person or the agent, kept with every revision like any design. Its revisions hold a board source.
_Avoid_: PCB file, KiCad project (KiCad files are exported from it), Board (the task board)

**Board source**:
A board's revision as data: the board's props and a list of tscircuit elements in JSON (parts, traces, nets, holes). Never code.
_Avoid_: TSX, netlist (a netlist is what the source compiles to)

**Board operation**:
One change to a board's source (add, set, remove, connect, move, board), the only way a board changes, for the pane and the agent alike. A list that does not apply or does not compile is refused whole.
_Avoid_: patch, command (SolidCraft's commands are something else)

**Board pane**:
The pane that shows one circuit board as its schematic, its layout and in 3D, and sends hand edits as board operations. Beside a conversation like the CAD pane.
_Avoid_: PCB viewer, KiCanvas

**Reference** (of a part):
A part's name on the board, its kind's letter and a number (R1, C2, U1, D1), which pin selectors (`.R1 > .pin1`) and operations use.
_Avoid_: designator, id

**Net**:
A set of pins that are connected, named (`GND`, `V5`) when a connection names it, otherwise `Net1`, `Net2`.
_Avoid_: signal, wire

**Parts library**:
The real parts boards use, kept on this computer: each with its footprint, pin names, photo, 3D model and datasheet, brought in from JLCPCB/LCSC, Mouser, DigiKey or KiCad, or made by hand. A board names a part by its id and gets the rest when it compiles.
_Avoid_: component database, BOM (a BOM is what a board needs to be built)

**Simulation setup**:
What a board is simulated with: an analysis (operating point, DC sweep, AC, transient), the supplies put on its nets (a net and its volts, since connectors are invisible to SPICE), a signal, and which switches are pressed.
_Avoid_: test bench, stimulus file

**Probe**:
A net's voltage or a part's current picked to be plotted in a simulation's chart.
_Avoid_: meter, scope channel

**Flow view**:
A simulation drawn on the board's layout: copper coloured by voltage, current running along the traces, volts and milliamps labelled.
_Avoid_: animation, heat map

**Board files**:
What a board is made from: Gerber and drill files (zipped), the bill of materials and the pick-and-place list (CSV in JLCPCB's columns), a KiCad project, STEP or GLB, written to `Boards/<name>`.
_Avoid_: fabrication package, outputs

**DRC / ERC**:
Design rule checks (copper, clearances, placement, routing) and electrical rule checks (how the circuit is wired: an LED without a resistor, a reversed polarized capacitor, a supply shorted to ground); each board problem says which.

## UI preview

**Preview pane**:
A web interface being worked on (a dev server, any address), shown beside a conversation through the preview proxy, where the owner uses it, pins changes and watches the agent work on it (ADR 0026).
_Avoid_: browser pane, live view, iframe

**Preview proxy**:
The service's loopback server for one previewed origin: it forwards everything to that origin and adds the bridge to its pages.
_Avoid_: tunnel, dev proxy

**Bridge**:
The small script the preview proxy adds to each page, which picks elements, draws pins and carries the pane's calls into the page.
_Avoid_: injector, content script

**UI pin**:
A note pinned to an element of a previewed page (by its selector), saying what should change there, numbered per conversation. Send to the agent sends the open ones to the conversation; the agent resolves each with what it did.
_Avoid_: annotation, design comment (those are pinned to a CAD design)

**Headless preview**:
A conversation's page open in the service's own headless Edge or Chrome, where the agent's `ui_*` calls run while no preview pane holds the page; a pane that opens takes it over.
_Avoid_: background browser, hidden pane

**Dev server**:
A project's `package.json` script (dev, start, serve…) that Vidar runs in a conversation's folder so its page can be previewed, kept running while the service runs; its address is read from what it prints.
_Avoid_: watcher, local server

**Live view**:
The preview pane on a device that cannot reach the preview proxy (the phone): pictures of the page as it runs in the service's headless browser, where a tap is a click and typed text goes into the page.
_Avoid_: stream, remote desktop, mirror

**Recorded flow**:
The way from a page in the preview to a state of it (a dialog open, a form filled): steps recorded by the owner or saved by the agent, played again by either.
_Avoid_: macro, script, test, scenario

**Tweak**:
Trying a change on a picked element in the preview (its text, colours, sizes, spaces) before pinning it; the pin carries the tried values as the change wanted.
_Avoid_: live edit, devtools, inspector

**Agent cursor**:
The pointer the bridge draws in a previewed page, which moves to each element the agent touches with the step's label beside it, so the owner can watch the agent work.
_Avoid_: ghost cursor, mouse

## App

**Language**:
The language of Vidar's own text, English or Turkish, one of the user's preferences. What the service or a model writes stays as written.
_Avoid_: locale (the format for dates and numbers that follows from it), translation

**Place**:
A page reached from the sidebar (Home, Boxes, Jira, GitHub, Usage, the tools) or as a tab of one (Board, Bots…), with a name, a one-line hint and a short description in `places.ts`.
_Avoid_: section, screen, module

**Place family**:
Places that show each other as tabs at the top of the pane (`PLACE_FAMILIES`): Jira and the board; the boxes, the bots, the agent map and agent conversations; the memory, the notebook and the artifacts; Designs and Parts.
_Avoid_: sub-page, group

**Home**:
What waits for the owner and what the agents do (`Home.tsx`, ADR 0045): cards in three lanes, Waiting for you (every thing waiting for the owner, with its buttons in place), Working and Done. The Home page (`{page: "home"}`), which the rail's Home, the sidebar's Home summary, Ctrl+K, the status bar and a notification open, shows every card as a board of three columns with the owner's day in one line folded over its flow. The cards have no compact form in the right panel any more. Its waiting count is the badge on the rail's Home, the Home summary's count, the status bar's "need you", and the badge on the tab strip's sidebar button while the list is out of sight.
_Avoid_: dashboard, overview, inbox (the inbox is the service's stored list)

**Home summary**:
The row at the foot of the sidebar's list (`SideHome.tsx`), under the conversations or the notes, in the phone's drawer too. While nothing needs the owner it is one quiet row: "Home" with "N working" or "Nothing waits". While something does, it grows by itself into a short list of notices (three, then "and N more") with an amber count of what waits and a second count of Health items, and it shrinks again once they are answered. A notice is one thing that needs the owner (`sideNotices.ts`): anything in Home's Waiting for you lane (a conversation's approvals and questions as one line) or a Health item, errors before warnings. Agents at work and finished answers are not notices. A click opens the Home board; while the board is on screen the summary stays small.
_Avoid_: notification centre, inbox, Home tab

**Health**:
What is broken right now, in one list on Home (`WorkspaceState.health`, `apps/service/src/health.ts`): schedules whose last fire failed, turned them off or was held three times; accounts whose login expired, whose calls a provider refuses or whose plan is spent; the newest failed turns and model calls of the last day the owner must fix. An item goes when its cause clears or when the owner dismisses it (until the cause clears). Errors badge Home on the rail in red. Each item is also a line in the sidebar's Home summary: a red dot for an error, a hollow amber ring for a warning. Not the field's health rules, which watch boxes.
_Avoid_: alerts, status, health check (that is the field's), notifications

**Protocol window**:
The client protocol versions the service still serves: from `MIN_CLIENT_PROTOCOL` to `PROTOCOL_VERSION` (ADR 0044). An additive bump keeps the window's start, so the installed app goes on working; a breaking one moves it to the new version.
_Avoid_: compatibility mode, version range

**Live turn**:
What a chat's or run's agent does in its turn right now, on its summary (`turn`, `TurnTracker`): when it began, what it runs, its plan's progress and its last three tool calls with their outcome and time. Gone once the turn ends; the summary's `lastAnswer` keeps the start of its last answer. Home's cards are drawn from both.
_Avoid_: activity, progress (a bot's `BotTurn` is the same idea with what woke it)

**Crisp**:
The default look since ADR 0046's amendment of 2026-12-17, in both themes (`Preferences.look.crisp`): solid neutral panes on a near-black or near-white ground, split by hairlines, one restrained accent, colour only for state, no wallpaper and no blur. Picking a glass palette or a light palette turns it off.
_Avoid_: flat theme, minimal mode

**Glass look**:
How the dark theme looks with a glass palette chosen (ADR 0046; no longer the default, see **Crisp**): panes of tinted glass over a coloured wallpaper. The user's look preference (`Preferences.look`) picks the palette (Gece, Aurora, Gün batımı, Orman, Lavanta, Grafit), how solid the glass is, the blur (0 turns it off), the wallpaper, the chat layout, the thinking display, the sidebar and the corners; the Look panel (Görünüm, `LookPopover.tsx`) and Settings → Appearance change it.
_Avoid_: theme (light or dark), skin, transparency

**Chat layout**:
How a conversation's thread is drawn, a look choice: reader (the owner's bubbles on the right), spine (a line joins the parts; the owner's messages are accent cards on it) or console (monospace, the owner's lines as `❯` prompts).
_Avoid_: chat theme, view mode

**Face**:
How a bot or a chat looks (`Face.tsx`, `styles/faces.css`): a small soft dome in its muted colour with two dark eyes; the eyes show the mood (down at the work while working, wide and up while waiting, closed while asleep, flat while offline, arcs for a few seconds after the work finished, crosses when its run failed) and a badge inside the bottom-right corner the state's colour. From medium size on a mouth backs up the mood. A bot's or a box's face wears a small antenna at every size (its tip a dot, a ring or a leaf, picked by its id, so same-coloured faces look apart); it replaced the 🤖 and 📟 in front of their chats' titles. The plain grey face has none. Each face blinks on its own beat. A chat wears its bot's or its box's colour, else the plain grey one (`chatFace`).
_Avoid_: avatar, icon

**Box face**:
How a box itself looks (`BoxFace.tsx`): the same Face its bot and its chat wear, antenna included, in the box's colour, its mood read from the board (`boxMood`): awake while online, busy while its bot or a firmware update works, failed while a fault is active, offline while the board is silent. A ring goes out each time the board says something.
_Avoid_: avatar, monogram

**Boxes board**:
The Boxes place (`DevicesPage.tsx`): a card per box in columns by state (with a fault, online, offline) or by site, and under them each box's history strip. A box counts as having a fault only while it is online: a box silent for a week is offline. Opening a box shows its pane inside the board, with the boxes' faces to switch.
_Avoid_: device list, Devices page

**History strip**:
A box's last 14 days on the Boxes board in 2-hour cells (`device_history`): online, a fault, came and went, silent, or before it was added; counted from its stored online and offline events and heartbeat samples, nothing stored for it alone.
_Avoid_: uptime bar, heartbeat bar

**Agent turn**:
What the agent did between two things that start a turn (the user's message, a wake), shown as one block in the thread (`AgentTurn`, `Turns.tsx`): the thinking fold, the tool fold, its answer and cards, then a file chip per changed file. Its folds open while it is live or when it failed.
_Avoid_: response, reply block

**Thinking fold**:
The line "12 sn düşündü" at the top of an agent turn: the main agent's thinking time summed over its model calls, opening to its thoughts in italics. While the agent thinks it reads "Düşünüyor… 0:08" with the thoughts streaming (`LiveThinking`). `data-thinking` on the page (fold, open, hidden) decides how it starts.
_Avoid_: reasoning panel, thought card

**Tool fold**:
The line "N araç çağrısı · 1 dk 12 sn" under the thinking fold: one row per step with a verb (Okudu, Aradı, Düzenledi, Çalıştırdı), its input and its time; an edit is a card with a short diff from the call's input.
_Avoid_: step fold, tool log

**File chip**:
A changed file under an agent turn's answer, from its checkpoint: the name and its line counts (`mqtt_link.c +9 −3`). A click opens the Changes view beside the chat, on its diff.
_Avoid_: attachment, file badge

**Rail**:
The sidebar's column of icons, always shown unless the sidebar is hidden: by default Home (opens the Home board), Crew, Boxes, Jira, GitHub, Usage, then Notes (with Artifacts as its tab), the bots as faces when the list is hidden, and Settings at the foot. Field, Mail accounts, Memory and Designs join it when turned on in Settings › Appearance › Places in the rail (`Preferences.look.places`); off the rail they still open from Ctrl+K and links. GitHub and Mail accounts are pages of their own, not Settings pages; Settings › Connections opens them. The list of conversations sits beside it; Ctrl+B goes round full, rail and hidden (`Preferences.look.sidebar`).
_Avoid_: dock, toolbar, Tools row

**Day flow**:
The fold under Home's day line ("Bugünün akışı", `DayFlow.tsx`): other days by arrow or date, the day summary in full with its button and daily time, and the timeline it is written from (prompts and answers, commits, box events, incidents, journals, Jira, the owner's pull requests, agents' messages, reports) with a filter per kind.
_Avoid_: Today page, daily log

**Imported chat**:
A chat brought in from Claude's data export (ADR 0025) or from a Claude Code session on this computer (ADR 0029), with its messages at their original dates; it is the importer's own and goes on in Vidar like any chat. A Claude Code session's chat is not listed with the conversations (ADR 0047): search finds it and the distillation turns it into memory cards.
_Avoid_: archive, synced chat, Claude chat (a chat with a Claude model made in Vidar)

**Claude export**:
The zip claude.ai e-mails from Settings › Privacy › Export data: `conversations.json`, `projects.json`, `users.json`. The only source of Claude Desktop's history, which lives on Anthropic's servers.
_Avoid_: backup, dump

**Peek**:
A quick look at something named in a conversation (today a file a tool read or edited; `Peek.tsx`), opened over the page from the right without moving anything and closed with Esc or a click outside. For looking, not for working.
_Avoid_: preview (the UI preview pane), popup, modal

**Chat topic**:
What a chat is about, a heading in the sidebar inside its folder (`ChatSummary.topic`, `chat_topic`). The chat's agent names it once, early in the first turn, reusing a topic of that folder when one fits (`chat_topic` tool, `packages/harness/src/topic.ts`); the user moves a chat by dropping it on a heading. Folder and topic headings fold with a click, remembered on the device; a topic left open stays in sight when its folder folds. The list shows Pinned, then every other chat newest first under Chats (the default), or groups by project, chosen beside the filter; a schedule's runs fold under one row, what has not moved for 14 days under Older, and failed runs into one row at the bottom that Clear empties.
_Avoid_: tag, label (a label belongs to a task), project (a project is a folder), device topic (Telegram)

**Live text**:
What an agent is writing or thinking right now, before it is stored: a chat's draft answer or an agent's live stream. The desktop app keeps it apart from the rest of what the service sent, so each new piece redraws only what shows it; the stored message replaces it.
_Avoid_: draft message (nothing is stored yet), preview

**Working wave**:
The characters `. : - = + *` rising and brightening in turn beside what an agent is doing now; the one sign of work in the app (ADR 0043), with `*` for a working row or tab.
_Avoid_: spinner, pulse, loader

**Release**:
A tagged version of Vidar on GitHub (`v0.2.0`) with the Windows installer, its updater signature and `latest.json` (ADR 0044). Made by merging the release pull request.
_Avoid_: build, deploy, version (the number a release carries)

**The GitHub board**:
The GitHub page: one repository's pull requests of the last 14 days (Vidar's unless another is picked), every author's, read through the owner's own `gh` (`github_prs`). Each row is on the stage track (open, CI, merged, release, installed; merged is the end where no releases are followed) with the one thing at its stage, in three groups: Pending, On the way and Installed here. What waits for the owner (a pull request to merge, a run to approve, a release to install) is counted on the rail. The selected one opens in the right panel; Merge goes through Vidar's GitHub App where it is installed. A merged pull request is in the first release merged after it.
_Avoid_: deploy pipeline, PR dashboard, pull request timeline (the board replaced it), Today's pull requests (those are a day's events)

**Stage track**:
A pull request's five stages on the GitHub board, one dot each joined by segments: what is done glows in the stage's colour, the stage it is in shows how it goes (running, waiting for you, failed, waiting on something else, a draft).
_Avoid_: pipeline, progress bar

**Ack**:
The service's answer to one request, matched by the request's `id`: `ok: true` with what it made, or `ok: false` with why. A request the protocol does not allow (wrong shape, unknown type) gets a failed ack too, naming the type and the problem, so nothing waits on an id the service will never answer.
_Avoid_: reply (a device's answer over MQTT), response

**Release pull request**:
The one pull request release-please keeps open, "chore: release X.Y.Z", collecting the titles merged since the last release with the next version and changelog; merging it makes the release.
_Avoid_: release branch, version bump PR

**Update** (of Vidar):
Moving the installed app and the service to a newer release: the app downloads it in the background, and Restart now moves the service, then installs the app.
_Avoid_: upgrade, auto-update (it never installs without the owner's word)
