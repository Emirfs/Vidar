# Which model does Vidar use when none is named?

A provider keeps offering its older models next to its new ones: Claude Opus 4.5 stays in the list after
Opus 5.5 arrives. Vidar treats them as one **model line** and works with its newest version: the lists you
choose from show only that one, and whatever starts without a model named takes it.

## The idea

Nothing a provider sends says "this model replaced that one". The id does: `claude-opus-5-5` is version 5.5
of `claude-opus`, `gpt-5.4-mini` is 5.4 of `gpt-mini`, `o3` is 3 of `o`. So Vidar reads the id
(`packages/protocol/src/model-lines.ts`):

- a number between dashes, or one after a single letter (`o3`, `k2.6`, `v4`), is the **version**;
- the rest of the id, with the provider in front, is the **line**;
- a date (`-20251101`, `-2024-05-13`, `-04-2026`) or a serial (`-001`) marks a **snapshot** of a version,
  and `preview` a preview of it.

Within a line the higher version is newer; at the same version the model comes before its preview, and its
own name before a dated snapshot. Lines never cross providers: `anthropic/claude-opus-5-5` and
`github-copilot/claude-opus-5.5` are two.

An id with no number it can read is a line of its own (`gpt-4o`, `gemini-flash-latest`, a local
`llama3.1:8b`). That is the safe side: a model Vidar cannot place is never left out.

## What you see

`currentModels(models, keep)` keeps each line's newest version. The app's lists go through it
(`offeredModels` in `apps/desktop/src/offeredModels.ts`): the model menu under the message box, the new run,
task and schedule dialogs, a bot's setup, a profile's model slots, budgets and the fallback model of an
account. The model chosen now (`keep`) stays listed whatever it is, so a bot still on Opus 5.5 shows Opus
5.5 next to the newer one instead of an empty field.

Every model stays in the store (`useStore().models`): a conversation on an older one still needs its name
and its context size.

## What starts without a model

`newestModel(models, ref)` gives the newest version of `ref`'s line.

- **In the app**, a new chat, bot or run starts on the newest version of the line you chose last
  (`startingModel`), not on the exact model remembered.
- **In the service**, a run of Vidar's own agent that names no model takes `defaultModel` (`server.ts`): the
  newest version of the line your latest chat runs on, else the first model offered. `RunManager.start`
  asks for it, so a schedule or a task an agent made without a model starts instead of failing with "needs
  a model". A schedule's preflight (`Scheduler.preflight`) checks that same model.

A model you named yourself is never changed: a schedule saved on Sonnet 5.5 runs on Sonnet 5.5 until you
pick another.

## Where to look

- `packages/protocol/src/model-lines.ts`, `model-lines.test.ts`: the reading of ids, with real ones.
- `apps/desktop/src/offeredModels.ts`: what a list offers and what something new starts on.
- `apps/service/src/server.ts` (`defaultModel`), `runs.ts` (`RunManager.start`), `scheduler.ts`
  (`preflight`).
