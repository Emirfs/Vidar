# Tasks drive runs; the inbox is stored, and Telegram follows it

> Amended by ADR 0045: no page lists the inbox any more; Home shows what waits for the owner.

F5 adds tasks (units of work on a board) and an inbox (what waits for the user). Three choices shape them and
are hard to undo once tasks and items pile up in users' databases.

## 1. A task owns runs; the run stays the unit of execution

A task does not get an execution model of its own. Starting a task calls the same `RunManager.start` as the
new-run dialog, with the task's engine, folder, model and account, and records the pair in `task_runs`. Run
events, approvals, the raw drawer, the ledger and the engine adapters are untouched; a task's run shows in
the run list like any other.

The task's column follows its run's turns, not the user's clicks alone: a turn that starts working puts the
task in In progress, a turn that ends puts it in Review with an inbox item, a failed or interrupted run puts
it in Review with the reason, and a run the user stopped before its turn ended puts it back in Todo. Done is
always the user's call. A follow-up sent to the run is a new turn of the same task, so "ask for a change" in
Review needs no extra feature.

Approvals are not changed for tasks: reads run, writes and commands wait, as in every run. A task never
loosens them.

## 2. The inbox is a stored list, fed by the service

An inbox computed on the fly from run and chat summaries could not remember what was read or archived, and
schedule and budget results would vanish with the service's memory. Items are therefore rows
(`inbox_items`), written when the service sees the thing happen: a task's turn ended (`TaskManager`), a
schedule's fire ended (`Scheduler`), a run or chat asks for an approval or an answer, a budget crosses 80% or
100% (`Inbox`). Approval and question items carry what they wait on (`waiting_on`) and archive themselves
once answered or when their run ends; at start every waiting item is archived, because no run or chat
outlives the service. Archived items are kept up to 500.

A schedule that creates a task reports through the task's item only, so one fire is never two items.

## 3. Telegram follows the inbox

Telegram used to decide on its own when to report a schedule result or a budget crossing. Both now come from
the inbox: every new item goes to `TelegramChannel.inboxItem`, which sends it when the item's switch
(`tasks`, `schedules`, `budgets`) is on. Approvals and questions keep their own messages with buttons, sent
from the run or chat event, so their items are not sent twice. A run that belongs to a task or a schedule is
not reported as a plain "finished its turn" either. One place decides what counts as news; every channel
(Telegram now, WhatsApp in F6) only decides how to say it.

## Consequences

- Tasks keep working with every engine, present and future, without engine-specific code.
- The "files changed" of a result come from the turn's checkpoints, which only cockpit's own engine reports;
  Claude Code and omp results list no files.
- The inbox can be read, archived and counted across restarts and windows; the state carries the open items
  (up to 200) and the 50 most recently archived.
- A new kind of news means a new item kind and, for channels, a switch; channels do not grow their own
  detection logic.
