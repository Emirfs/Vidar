# How does a wake check keep the model asleep?

A bot that looks for news every minute used to call a model every minute, even when the answer was "nothing
new". A **wake check** moves that look out of the model: the service runs a command itself, and a model is
called only when the command prints something new (ADR 0067).

## The idea

Checking is cheap; thinking is not. A script can tell whether a pull request got a new comment or whether a
bus recording has new changes. Only what to do about it needs a model. So the bot keeps its script, and
Vidar runs it before each periodic check.

## What you set

On a bot (Bots › the bot › Setup) and on a schedule (the schedule dialog):

- **the command**, for example `python check.py`. It runs in the shell the agent's own `shell` tool uses,
  in the bot's folder (for a schedule: the folder of what it starts);
- optionally **a "nothing new" pattern**, a regular expression tried on what the command printed.

In the code both are one `WakeCheck` (`packages/protocol/src/wake-check.ts`) on `Bot.check` and
`Schedule.check`.

## What happens at each check

`runWakeCheck` in `apps/service/src/wake-check.ts` runs the command and sorts the result into three:

| The command… | What Vidar does |
|---|---|
| prints nothing, or what it prints matches the pattern | Nothing starts. The bot's page and the schedule's row say when it last found nothing new (`quietAt`). |
| prints anything else | The bot is woken, or the schedule fires, with the printed text in the message. |
| fails (a non-zero exit, or no end within two minutes) | Never "nothing new". A bot is woken with the failure, once for the same failure in a row. A schedule records a failed fire; three in a row turn it off and Home's Health list shows it. |

## Two details that keep a script honest

- **The command runs only when the wake would go out.** `BotManager.check` in `apps/service/src/bots.ts`
  first asks `AgentWaker.passes`: is the bot on, inside its hours, its board online, its plan window not
  nearly spent? A script that remembers what it already reported would otherwise report into nothing.
- **A schedule does not run it while its run still works** on the last fire. That fire would be held anyway.

"Run now" on a schedule always starts, with the command's output when it printed something.

## Who may set one

A check is a command Vidar runs by itself, outside any turn and its approvals. You set it in the app. An
agent that asks for one (`vidar_do` with `bot_set` or `schedule_set`) waits for your approval in every
approval mode (`kindOf` in `apps/service/src/vidar-control.ts`).

## The same idea for a restless board

A board that drops off Wi-Fi or restarts in a loop sends `online`, `offline` and the same fault over and
over. While its bot has no goal in progress, such an event wakes the bot once, then again after an hour,
after two, after four, up to a day, each time with the count of those it did not hear (`#repeated` in
`bots.ts`). Every event is still in the device's history. A bot working on a goal hears them all, because it
may be waiting for the board to come back.

## Try it

Give a bot the command `echo NONE` with the pattern `^NONE` and a check every minute: its page shows "Last
found nothing new at …" and its chat stays empty. Change the command to `echo NEW 1`: at the next check the
bot wakes with "Its check (`echo NEW 1`) printed: NEW 1".
