# Runs never end: every run takes the next message, and the service resumes its engine

Until now a run could be finished by the user ("Finish run"), and `done`, `failed`, `cancelled` and
`interrupted` were final: the service dropped the engine, refused every later message ("This run has
ended") and the app hid the composer. A service restart marked every live run `interrupted`, so any
restart cut every conversation off for good. The user found the "finish" system pointless ("not
everything is a run") and could never get back into a conversation once it had ended.

## Decision

1. **A run is a conversation that never ends.** Every status except the busy ones (`starting`, `working`,
   `waiting`, `BUSY_STATUSES` in `packages/protocol/src/runs.ts`) takes the next message. `run_stop` only
   ends the turn in progress (`cancelled`); on an idle run it does nothing. "Finish run" is gone. The
   stored statuses keep their names, so old rows read as they are: `done` (only in old runs) reads like
   idle, `cancelled` is "Stopped", `failed` "the last turn failed", `interrupted` "Paused" (the service
   stopped or a worker went offline during a turn).
2. **The engine is not the run.** `RunManager` (`apps/service/src/runs.ts`) keeps a run's engine loaded
   while it works and for ten minutes at rest (`RELEASE_AFTER_MS`), then releases it; it also releases it
   when the turn fails, when the service stops, and right after a scheduled run's turn. Releasing emits no
   status. The next `run_send` starts a new engine with `RunStart.resume`: the engine's session
   reference, the conversation cockpit kept for it, the messages so far, and the turn count. `RunHandle.stop`
   no longer emits a final status; the service decides the run's status.
3. **Resume per engine** (each adapter owns how):
   - **Claude Code** reports its `session_id` through `RunSink.session`; the service stores it in
     `runs.session` and passes it back as the SDK's `resume` option, so Claude Code reloads the
     conversation from its own transcript.
   - **omp** no longer runs with `--no-session`. After `ready` the adapter asks `get_state` for the
     `sessionFile` and reports it; the next process starts with `--resume <file>`. omp keeps its files in its
     own session folder (`~/.omp/agent/sessions`), which cockpit does not control.
   - **cockpit's own engine** reports every change to its conversation (`RunSink.context`, the same
     `ConversationChange` chats store); the service keeps them in `run_context` (schema v15) and the next
     agent rebuilds its model history with `toModelMessages`, as chats do after a restart.
   - Runs from before this decision have no session: the adapters retell the stored messages in front of
     the new prompt (`promptWithTranscript`), and cockpit's engine replays them as plain text.
   - **Runs on a worker** resume on the machine that owns them. The worker now stores a forwarded run under
     the main service's run id, and `run_start` with `resume: true` makes it resume its own run. While the
     worker is offline, `run_send` is refused with a message saying so; nothing is queued or lost.
4. **What a released engine held is gone, visibly.** Open approvals and questions of a released engine
   expire: the summary no longer lists them and the app shows them as expired; they block nothing.
   Checkpoints live in the engine, so `RunSummary.undoable` lists the ones `run_undo` still accepts.

## Considered

- **Keep `done` and add "Reopen".** Rejected: it keeps a state the user does not want and adds a button
  for something that should just work.
- **Keep engines loaded forever.** Rejected: idle Claude Code and omp processes pile up (scheduled runs
  made dozens a day), and a restart would still cut every conversation off.
- **A JSON engine-state column instead of `session` + `run_context`.** Rejected: the cockpit engine's
  conversation grows with every message; appending rows avoids rewriting one blob per change.

## Consequences and risks

- **Claude transcript retention.** Claude Code deletes old transcripts after `cleanupPeriodDays` (30 by
  default). Resuming a run whose transcript is gone fails with an error that says so; the run's history in
  cockpit stays readable, but that conversation can no longer continue in Claude Code. An omp session file
  deleted by hand fails the same way.
- **omp session files** now appear for every omp run cockpit starts, in omp's session folder and logs. The
  ledger already reads those logs (ADR 0008) and cockpit never meters omp itself, so nothing is counted
  twice; it closes a gap instead, since `--no-session` runs used to be missing from the ledger.
- **Checkpoints and undo do not survive a release** (ten idle minutes, a restart): the files stay as they
  are, only the undo goes.
- A turn that was cut off (`interrupted`) does not continue by itself; the user's next message resumes the
  run and the engine sees the conversation up to where it stopped.
