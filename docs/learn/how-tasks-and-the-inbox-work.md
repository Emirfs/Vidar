# How do tasks and the inbox work?

A **task** is a piece of work you hand to an agent: "Fix the login button on Safari", in this folder, done by
Claude Code. The **board** shows Vidar's own tasks in columns, and the **inbox** collects what is waiting for
you, including each task's result. Jira's issues are tasks too, but they live on the Jira page and never on
the board.

## 1. What a task holds
A task (`packages/protocol/src/tasks.ts`) has a title and a description, a folder (home when none is given),
an engine (`vidar`, `claude` for Claude Code, or `omp`) with a model where the engine takes one (Vidar's
own engine needs one, and can be pinned to one account), a column (`backlog`, `todo`, `in_progress`,
`review`, `done`), a priority and labels. The service keeps it as JSON in the `tasks` table and checks the
folder when you save, so a typo fails in the dialog instead of at start.

## 2. Start: a task becomes a run
**Start** (on the card's menu, the task page, the dialog's "Create and start", or Ctrl+K) asks the service to
`task_start`. `TaskManager.start` (`apps/service/src/tasks.ts`):

1. refuses if one of the task's runs is still on its turn;
2. builds the prompt: the title, a blank line, the description;
3. calls `RunManager.start` with the task's engine, folder, model and account, exactly as the new-run dialog
   does, so the run is a normal run with its events, approvals and raw drawer;
4. stores the link in `task_runs` and moves the task to **In progress**.

Nothing about approvals changes: the agent reads freely, and every write or command waits for your Allow,
in the app or on Telegram.

## 3. Following the run, turn by turn
Every run event passes through `TaskManager.runEvent`. For a task's run it remembers, during the turn, the
last answer, the files the turn's checkpoints list, and the cost of its usage events. Then:

| The run… | The task… | The inbox gets… |
| --- | --- | --- |
| starts working (also after a follow-up you send) | moves to In progress | — |
| finishes its turn (`idle`) | moves to Review | "Task … is ready for review": the answer, changed files, cost |
| fails, or the service stopped while it ran | moves to Review | "Task … failed" with the reason |
| is stopped by you before its turn ends | goes back to Todo | — |

Done is never automatic: you decide when a task is finished, by dragging its card or picking the column.

## 4. The board
`apps/desktop/src/BoardPage.tsx` draws five columns. A card is an HTML5 draggable element carrying the task's
id (`application/x-vidar-task`); a column that receives it sends `task_move`. This works in the desktop
app because Tauri's own file drop is switched off (`dragDropEnabled: false`), which leaves drag and drop to
the web page. The card's right-click menu offers the same moves, plus Start, Edit and Delete. Filters narrow
the board by project (derived from the folder, like a run's), label or engine.

The board holds only the tasks made in Vidar, by you or by the bots: every task linked to a Jira issue is
left out, so nothing on the board can change or delete anything in Jira.

**Deleting many at once.** The owner sees a checkbox on a card on hover, and on every card once one is
picked; shift-click picks every card between the last one picked and this one in the same column. A bar
above the columns then says "3 selected" with Delete and Clear selection. A column's ⋯ menu has **Clear
column**, which takes every card in it (as filtered). Both ask once, naming the count, then send one
`task_remove_many {taskIds}` (owner only). `TaskManager.removeMany` refuses the whole batch if any id is
linked to a Jira issue, deletes the rest in one transaction (`removeTasks` in `db.ts`) and sends one state
update. The runs of deleted tasks stay in the run list.

## 5. The inbox
`Inbox` (`apps/service/src/inbox.ts`) writes a row in `inbox_items` whenever there is news:

- a task's turn ended or failed (from `TaskManager`);
- a schedule's fire ended (unless it created a task: the task's item already says it);
- a run or chat asks for an approval or a question: the item remembers what it waits on and archives itself
  as soon as it is answered or the run ends;
- a daily budget passed 80% or 100%.

Items start unread. Opening one marks it read and shows its task, run or chat; **Archive** takes it out of the
inbox (it stays under Archived, up to 500 items). Mark read and Mark unread wait in the row's menu (the ⋯
button, or a right-click), so a row shows one button. The sidebar badge is the number of unread items still in
the inbox.

The page (`apps/desktop/src/InboxPage.tsx`) sorts by what an item asks of you. Waiting, failed and alert
items come first under **Needs you**; finished results follow under **Updates**. The tester's findings
(ADR 0042) each have a card on the board already, so they do not get a row each: an item whose task has a
`findingId` folds into one row, "7 findings from the tester". Opening that row marks them read and opens the
board filtered to the `finding` label (`boardWithLabel` in `BoardPage.tsx` hands the label to the board that
opens next). The tester's own trouble, such as "Tester stopped", is not a finding: it stays its own row under
Needs you, marked Failed. Project messages have a tab of their own beside Inbox and Archived.

## 6. Telegram
Each new item is handed to the Telegram gateway, which sends it if its switch on the Gateways page is on:
"Task results", "Schedule results" or "Daily budgets". Approvals keep their own message with Allow and Deny
buttons, so their inbox items are not sent again. A task's run does not also send "finished its turn".

## 7. Autopilots
A schedule can now **Create a task**: at each fire `Scheduler` asks `TaskManager.create` for a new task with
the schedule's title, description, engine and folder, starts it, and follows its run like any scheduled run
(it ends after its turn). The task lands on the board (its page names the schedule that made it), and its
result lands in the inbox like any task's.

## Try it
Open **Board** (sidebar or Ctrl+K), click **New task**, write a title, pick a folder and an engine, and press
**Create and start**. Answer the approvals in the run that opens beside it; when the agent is done, the card
moves to Review and the inbox badge counts one.
