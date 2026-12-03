# How does a goal end?

A bot, a device's bot included, works on its goal turn after turn (`AgentWaker` in
`apps/service/src/agent-waker.ts`). Since ADR 0038 the bot cannot close the goal alone: it proves every
criterion, you read its report and decide. A goal that cannot go on stops and asks you instead of spinning.

## The life of a goal

`Bot.goalState` (`packages/protocol/src/bots.ts`):

```
active ──bot: done with proof──▶ review ──you: Approve──▶ done
  ▲                                │
  └──────── you: Send back ◀───────┘
active ──turns keep failing / no progress──▶ stuck ──you: Go on──▶ active
```

## Criteria and proof

You give a goal with its **criteria**, one per line under "Done when" (`GoalForm` in
`apps/desktop/src/GoalCard.tsx`). A goal without criteria has one: the goal itself. Every wake with a goal
ends with the goal and its numbered criteria (`goalReminder` in `apps/service/src/bots.ts`).

The bot ends with `device_goal` or `bot_goal` `op: "done"`, a summary, and `proof`: one
`{ criterion, evidence }` per criterion, where evidence names what shows it (a bus frame, a photo in
`camera/`, a file, a tool result, your words). `BotManager.finishGoal` refuses a `done` that leaves a
criterion without proof, and tells the bot which are still open; it goes on working.

## The report and your word

A `done` with all its proof:

1. writes a report, `reports/goal-<time>.md` in the bot's folder (a device bot's home): the goal, each
   criterion with its proof, the summary;
2. puts the goal **in review**: no more goal steps, so no more tokens;
3. sends an inbox item of kind `goal`, which reaches Telegram with **Approve** and **Send back** buttons
   (`#askGoal` in `apps/service/src/gateway.ts`). Replying to that message in your own words sends it back
   with them.

In the app the device pane's bar, the device's Agent tab and the bot's page show the same card
(`GoalReview`): the proof under each criterion, the summary, the report's path, a note box, Approve and
Send back. Both send `goal_review`. Send back wakes the bot with "The owner sent your goal back: … Go on
with it", and your note stays on the goal.

## Test runs and templates

A goal started as a **test run** closes by itself once every criterion has proof; the report still reaches
you. Save a goal with its criteria as a **template** ("Save as a template"), then start it on any device from
"Start from a template…", which ticks Test run: a box acceptance test after every firmware, say. Templates
live in the service (`goal_template_save`, `state.goalTemplates`).

## When a goal cannot go on

- **A failed turn** (a provider error, a limit) is the waker's own business (ADR 0037, "Why do my bots wait
  their turn?"): it goes on once the account frees up, and after five failures the bot stops and asks you.
- **No progress:** before each goal step the waker takes a fingerprint of the bot's plan, `MEMORY.md`,
  `NOTES.md` and the files in `protocols/`, `reports/`, `camera/` and `firmware/` (`BotManager.#progressOf`).
  After 10 steps in a row with the same fingerprint (`STALL_STEPS`), the goal is stuck.

A stuck goal says why (`goalNote`), reaches your inbox and Telegram with **Go on**, and waits. Go on, with
an optional note on what to try, makes it active again with a fresh count.
