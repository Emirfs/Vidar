# How does a schedule check itself before it fires?

A schedule that can only fail should not wake up every 15 minutes to fail again. So before a fire starts
anything, the service runs the schedule's **preflight** (`Scheduler.preflight` in
`apps/service/src/scheduler.ts`). It starts nothing and calls no model; it only looks.

## What it looks at
- **The engine.** Claude Code, omp or Vidar's own must be installed on this computer and its `available()`
  check must have been fine when the service started.
- **The model, for Vidar's own agent** (a Vidar run or task, or a new chat each time):
  - the model is written as `provider/model`;
  - there is an account of that provider, and not all of them need a new login;
  - the provider's accounts offer that model (the same list the model picker shows). When the list cannot
    be read at all, this one is skipped, so a hiccup never fails a fire;
  - an account pinned on the schedule still exists and belongs to that provider.
- **The folder.** A folder that was moved or deleted fails here, with "No folder at …".
- **The chat.** A schedule that writes to a chat needs that chat to still exist.

## When it runs
- **Before each fire.** A fire whose preflight finds problems is recorded as *failed* with the problems as
  its detail, and nothing starts. It counts like any other failure: three in a row turn the schedule off,
  and Home's Health list shows it (see "How does Home show what is broken?").
- **When you save a schedule that is on.** `schedule_set` refuses it with the problems, so a broken
  schedule is never armed. A schedule that is off can always be saved.
- **When you press Check** in the schedule dialog. `schedule_check` runs the same checks, plus the timing
  and quota pacing that Save would refuse, without saving anything. The dialog shows "Ready" or one line
  per problem, until you change a field.

## Try it
Make a schedule with a folder that does not exist and press **Check**: it says "No folder at …". Create the
folder and press **Check** again: "Ready".
