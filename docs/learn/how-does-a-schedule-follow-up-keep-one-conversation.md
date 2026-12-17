# How does a schedule follow-up keep one conversation?

A schedule that follows something, say "check pull request 42 and tell me what changed" every 15
minutes, used to open a new run on every fire: ninety-six conversations a day, each starting from nothing.
Now a run schedule owns **one** run and talks to it again and again.

## 1. The link
Every run row has a `schedule_id` column (`apps/service/src/db.ts`, schema v65). The schedule's first fire
starts a run with it set (`RunParams.scheduleId`); clients see it as `RunSummary.scheduleId`, so the
sidebar can show the run as the schedule's.

## 2. A fire
`Scheduler.#fire` (`apps/service/src/scheduler.ts`) asks the database for the schedule's newest own run
(`scheduleRun`; a task's run does not count). Then:

- **No run** (the first fire, or the run was removed): it starts one, as before.
- **The run is at rest**: the prompt goes in as the run's next message (`RunManager.send`). The run's
  engine was released after the last turn, so `send` resumes it with the conversation so far, the way a
  follow-up you type would. The agent remembers what it saw 15 minutes ago.
- **The run is still busy** (working, or waiting on an approval or a question): the fire is stored as
  `held`, "The previous turn is still working.", and nothing is sent. Fires never queue up behind a slow
  turn.

Either way the scheduler watches the run until its turn ends: the last answer becomes the fire's result,
and the engine is released so the run does not sit as an idle process.

## 3. Nobody is watching
A schedule's run starts its turns with nobody at the screen, and so does a task's run. Such a run is
stored with `unattended` set and every engine it gets, resumes included, is told so
(`RunStart.unattended` in `RunManager.#load`). Vidar's own agent then skips the steps meant for someone
watching.

## 4. Clearing up
The owner can remove runs for good with `run_remove` (`RunManager.remove`): the rows go and SQLite's
`ON DELETE CASCADE` takes their events, context and task links along. A run still on its turn is refused.
After a schedule's run is removed, its next fire starts a fresh one.

The list is ordered by each run's last activity (`updated_at`), so a schedule's conversation, started weeks
ago and followed up every 15 minutes, stays near the top. Runs that failed without using a single token (a
missing model, an engine that would not start) are listed apart: the newest 50 other runs, plus at most 20
of those, so a burst of dead starts cannot push real conversations out of the list. Once such a run has
rested for 7 days, the service deletes it (`RunManager.pruneUnusedFailures`, at start and once a day) and
writes one line with the count to `service.log`.

## Try it
Make a schedule with `every 5 minutes` that runs "What time is it?", press **Run now** twice with a
pause between, and open its run: both prompts are in the same conversation.
