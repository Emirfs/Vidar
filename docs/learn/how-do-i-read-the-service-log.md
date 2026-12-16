# How do I read the service log?

The service has no log file of its own: it prints to stdout and stderr. When it starts at Windows sign-in,
the launcher `bun run service:autostart install` writes (`apps/service/src/autostart.ts`) runs it under
`cmd … >> service.log`, so everything it prints lands in `service.log` in the data folder
(`%LOCALAPPDATA%\vidar` by default). A service you start yourself prints the same lines to your terminal.

## 1. Every line has its time
`main.ts` calls `installTimestamps()` (`apps/service/src/log.ts`) before anything else. It wraps
`console.log`, `info`, `warn`, `error` and `debug` so each line starts with the local time and its offset:

```
2026-12-15T11:47:45.711+03:00 Vidar service v0.5.0 listening on ws://127.0.0.1:7420 (data: …)
```

The wrapped methods still call the originals, so output keeps going to the same stream and the launcher's
redirect keeps working. A stack trace printed with an error keeps its own lines; only the first one has the
time. Sorting the file by its text sorts it by time, as long as the offset did not change in between (a
summer-time switch).

## 2. A failure writes one `failure` line
A failed turn used to be visible only as a red row in its chat or a banner on its run. Now each failure also
writes one line to stderr:

```
2026-12-15T11:47:55.620+03:00 failure kind=model id=9473… provider=fake model=echo-1 class=limit message="The daily budget for all spend is used up …"
2026-12-15T11:47:55.622+03:00 failure kind=run id=9473… engine=vidar model=echo-1 class=limit message="The daily budget for all spend is used up …"
```

| `kind` | Written by | `id` is |
| --- | --- | --- |
| `chat` | `ChatManager` stores an error row (`chats.ts`) | the chat |
| `run` | `RunManager#settle` ends a turn with a failure, or a retry cannot start (`runs.ts`) | the run |
| `bot` | `AgentWaker#failed`, a bot's turn failed (`agent-waker.ts`) | the bot |
| `model` | `Ledger.meter`: a model call ended with an error, a refused budget included (`ledger.ts`) | the call's session: the chat or run |

`class` is the failure class (*What happens when a turn fails?*). Extra words come before the message:
`retrying` (the run will try once more), `retry-failed`, or a bot's `attempt=2` and `gave-up`. One failure
can write two lines: the model call that failed and the turn it ended, with the same `id`. A failure inside
a helper agent shows on the chat's or run's line with the helper's name in front of the message.

The line never carries what was asked: no prompt and no answer text. The message goes through `redact`,
which joins it onto one line, cuts it at 500 characters and masks anything that looks like a credential:
`Bearer …`, `api_key=…`, `token: …`, `sk-…`/`ghp_…` keys, JSON Web Tokens and any run of 32 or more
letters and digits. `log.test.ts` and the auth test in `runs.test.ts` check that.

## 3. Things that repeat are said once
Some work runs every few seconds. The serial port listing (`SerialHub.refresh`, `usb-serial.ts`) asks
PowerShell for the ports; when that fails (exit code 66 from `Get-CimInstance` is common), it writes one
short line with the reason, `Listing serial ports failed: exited 66: …`, and stays quiet while the reason
stays the same. When listing works again it says `Listing serial ports works again.`

## 4. A message the protocol does not allow
A window or the CLI sending a message the protocol does not allow (an older client after a request changed
shape, a typo in a request type) writes one line per message, with the request type and the first problem
the schema found: `Refused a client frame: Bad ledger_query request: from: Invalid input: expected string,
received number.` The sender gets the same text back as the failed answer to its request.

## 5. Finding why it stopped
Search the file for `failure ` around the time it stopped, then for the `id` on that line: the run or chat
with that id shows the same failure, with the usual fix next to it. No `failure` line and no
`listening on` line after the last one usually means the process itself ended; the launcher starts it again
at the next sign-in, or the desktop app starts it when it cannot reach it.
