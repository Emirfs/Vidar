# Bots take turns and go on after errors

Bots (ADR 0022) share the owner's model accounts. With a goal, a bot started its next step two seconds
after each turn. A model call that failed on a limit ended the turn as `idle` with an `error` row, not as
`failed`, so the waker took it for a finished turn: two seconds later the next goal step met the same limit,
and so on, while the work the failed turn was doing was dropped. Several bots waking together (a team, device
bots, GitHub wakes, periodic checks) also hit one subscription login's short-term request limit at once, even
with room left in its plan windows. The owner saw both: the accounts kept getting rate limited, and bots did
not finish what they were given.

## Decision

- **A turn knows how it ended.** The waker hears every message of a bot's chat (`BotManager.chatMessage`):
  an `error` row marks the turn, a later tool call or answer clears the mark (the turn went on after it). A
  turn that ends `idle` or `done` with the mark, or `failed`, stopped on an error; one that was stopped by
  someone (`cancelled`, `interrupted`) did not.
- **A failed turn is retried, not followed by the next step.** Its class comes from `classifyFailure`.
  `limit`, `timeout`, `provider` and `other` are retried with the `retry` wake ("go on from where you
  stopped"): a limit when the account the error names frees up (or the wait the server asked for), else after
  1, 2, 4… minutes, at most 30, and a limit with no time after at least 5 minutes. While a retry is due, the
  bot's own initiative (goal steps, checks, cards, events) waits and is gathered into the retry's message.
- **It gives up and says so.** After 5 failed turns in a row, or at once for `auth`, `runtime` and `agent`,
  the bot is `stuck`: nothing it does on its own starts a turn, the owner gets an inbox item, and `bot_retry`
  (the Retry button) starts it again with the count reset. Someone writing to it still reaches it.
- **Only two bots work at once on their own.** Wakes on a bot's own initiative wait for a free turn
  (`queued`, oldest first) while two bots are in a turn. A wake someone asked for (the user's phone, another
  agent's message, Start on a card) never waits: an agent that writes with `wait` holds its turn open for the
  answer, so making the answer wait for a turn could deadlock.
- **Goal steps that do nothing slow down.** Two goal steps in a row without a tool call put the next one a
  minute later, then 2, 4… up to 30 minutes; a step that does something resets it.
- **The view says it.** `BotView` carries the turn in progress (`turn`: what woke it, the tool it runs, its
  plan's progress), `typicalTurnMs`, `failure` (class, message, attempts, `retryAt`, `gaveUp`) and
  `queuePosition`; `BotState` gains `queued`, `retrying` and `stuck` (protocol 75).
- Bots are told not to wait inside a shell command (sleep, polling loops) but to end the turn, with
  `bot_goal` `wait` when they have a goal.

## Consequences

- A limit costs one failed call per bot instead of one every few seconds, and the interrupted work goes on
  once the account frees up.
- A bot can wait minutes for a free turn behind two long turns. The limit is a constant (`MAX_TURNS`), not a
  setting, until there is a reason to change it per computer.
- A real model error that keeps coming back stops the bot after five tries; the inbox item and the Bots page
  say why.
