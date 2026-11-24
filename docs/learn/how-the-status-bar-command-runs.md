# How does the status bar command run?

The status bar can show one line from a command of your choice: the current git branch, the next
calendar event, a server's health. You set it in Settings › Workspace › Status bar command.

## The service runs it, not the window
`StatusWidget` in `apps/service/src/status-widget.ts` keeps the command and the interval (5 seconds to an
hour) in `ui_state` under `status_widget`. Once the service starts, and again whenever the setting
changes, it runs the command, waits the interval, and runs it again. Because the service does it, every
window shows the same line, and nothing runs twice when two windows are open.

The command goes through `runShell`, the same runner cockpit's agent uses for its `shell` tool
(`packages/harness/src/shell.ts`): Windows PowerShell on Windows (as a script file, so errors come back as
plain text), `sh` elsewhere, in your home folder. It gets 10 seconds; after that the whole process tree is
ended, not only the shell.

## What the bar shows
The first line of the output that is not empty, trimmed and cut at 120 characters. When the command exits
with an error code or times out, the widget keeps the last good line and adds why it failed ("Exited with
code 1: …", "Timed out after 10 s"), shown in red; hovering the widget shows the command and the time of
the last run. Each run publishes a new `state`, which carries the line in `statusWidget`.

Changing the command or turning the widget off ends a run in progress (an `AbortController`), so an old
command never writes its answer over the new one's. Stopping the service stops the timer too.

## Who may set it
It runs a command on the service's computer every few seconds, so `status_widget_set` is for the owner
only, and only from the computer's own app (it is in `LOCAL_ONLY` in `apps/service/src/team.ts`): a
paired phone, even the owner's, is refused. Only the owner's state carries `statusWidget`.
