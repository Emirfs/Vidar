# How do schedules fire?

A **schedule** starts a run, writes to a chat, or creates a task and starts it at set times: a nightly check
of a project, a morning summary in a chat, a weekly dependency update on the board. A schedule that creates
tasks is an **autopilot**.

## 1. Saying when
The **When** field takes a few forms, all in this computer's local time (`apps/service/src/cron.ts`):

| You write | It fires |
| --- | --- |
| `every 15 minutes`, `every 2 hours` | 15 minutes (2 hours) after the last fire |
| `daily 09:00`, `every day at 9:00`, `09:00` | every day at 09:00 |
| `weekdays 08:30`, `weekends 10:00` | Monday–Friday, Saturday–Sunday |
| `mon,thu 18:00`, `mon-fri at 07:45` | on those days |
| `0 */2 * * *` | a classic five-field cron line: minute, hour, day of month, month, day of week |

Vidar parses these itself. The cron line knows `*`, lists (`1,15`), ranges (`1-5`), steps (`*/10`) and
names (`jan`, `mon`). As in classic cron, when both the day of the month and the day of the week are
limited, a day matching either one counts.

## 2. Finding the next time
For a calendar form the parser walks forward from now through the local calendar: a month that does not
match is skipped whole, then a day, then an hour, then minutes, until every field matches. That is fast
even for "29 February".

Clocks change twice a year, which makes two times tricky:
- When the clock jumps from 02:00 to 03:00, a 02:30 job would never happen that night. Vidar fires it at
  the jump, 03:00.
- When the clock goes back from 03:00 to 02:00, 02:30 happens twice. Vidar fires it only the first time.

## 3. The timer
The service stores each schedule's next fire time (`schedules.next_fire_at`). One timer
(`Scheduler` in `apps/service/src/scheduler.ts`) sleeps until the soonest one, but never longer than a
minute, so a computer that slept or a clock that was changed is noticed. When it wakes, it fires every
schedule whose time has come, then stores each one's next time *before* starting it: a job that fails is
not retried on every tick. Before a fire starts anything, its preflight checks the engine, model, account,
folder and chat; a fire that fails it starts nothing and counts as failed (see "How does a schedule check
itself before it fires?").

## 4. Missed times
If the service was off at a schedule's time, it fires **once** when the service starts again, marked
"late", however many times it was missed; the next time is counted from then. Eight missed half-hours do
not become eight runs.

## 5. What a fire does, and its result
- **Send to its run**: the first fire starts a run like the new-run dialog, in the folder with the engine
  and prompt you chose; every later fire sends the prompt into that same run as its next message (see "How
  does a schedule follow-up keep one conversation?"). When the turn ends, its last answer is kept as the
  fire's result and the run's engine is released, so scheduled runs do not pile up as idle processes. A
  fire while the last turn still works is held. A run that needs an approval waits for it like any other
  run, and the approval reaches Telegram if it is set up.
- **Write to a chat**: the message goes to the chat you picked (or to a new chat with the model you
  picked), and the answer is the result. A chat that is still busy makes the fire fail with that reason.
- **Create a task** (an autopilot): a new task with the title, description, engine and folder you chose
  goes on the board and starts at once, like pressing its Start button. Its run ends after its turn like a
  scheduled run, the task moves to Review, and the task's inbox item is the result (see "How do tasks and
  the inbox work?").

Each fire is stored (`schedule_fires`, the last 20 per schedule) with its time, how it was triggered (on
time, late, or "Run now"), its status and the start of the answer. The result also lands in the inbox, and
on Telegram when "Schedule results" is on.

## Try it
Open **Schedules** (sidebar or Ctrl+K "New schedule…"), make one with `every 5 minutes`, and press **Run
now** to see a fire without waiting.
