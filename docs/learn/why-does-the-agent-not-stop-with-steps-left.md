# Why does the agent not stop with steps of its plan left?

A request with several parts ("fix the footer and add a login page") used to lose its tail. The model did
the first part, wrote "The footer is fixed." and ended the turn. A message sent while it worked was read
as a side note. The rules below fix that. They live in `packages/harness/src/plan-reminders.ts` and are applied by the loop in `engine.ts`.

## 1. The plan comes first

When a conversation gets its first message, the loop checks a few things:

- the setting asks for a first plan,
- the plan is still empty,
- the message is not a plain question or exclamation (it does not end with `?` or `!`).

If all three hold, the loop adds an instruction to the message: call `todo` first, with one step for each
thing asked, from investigation to verification (`FIRST_PLAN`). It also sets `toolChoice: "todo"` on that
first model call. `packages/llm` turns that into each provider's own field: `tool_choice` for Anthropic and
OpenAI, `toolConfig` for Gemini. Anthropic and DeepSeek refuse a forced tool while thinking is on. With
those two the call goes unforced, and the instruction alone has to do the job.

Some models refuse a forced tool even without thinking: Claude Opus 5.5 answers `400 … tool_choice … not
supported for this model`. When an error names `tool_choice` on a forced call, the loop sends the same call
again without it (`callUnforced` in `engine.ts`). It also stops forcing for the rest of that conversation.
The user sees no error; the instruction in the message still asks for the plan.

## 2. Stopping with open steps brings a reminder

The model ends a turn by answering without tool calls. At that point `PlanGuard.stop` looks at the plan.
If steps are still `pending` or `in_progress`, the loop does three things:

- writes a `plan_reminder` event, which the thread shows as "Plan reminder 1/3 · 1 step still open: …",
- gives the model a message listing the open steps by their number in the plan,
- lets the turn go on.

A step the agent will not do now is marked `dropped` and the reason goes in its answer. The plan shows it
crossed out as dropped, and it counts as closed, so no reminder is sent for it. That way nothing is left
silently.

The reminder has three guards against looping:

- **A budget.** At most `max` reminders per user message (3 unless changed). A new message starts over.
- **Progress.** A reminder that brought no tool call is not sent again. A model that keeps answering with
  nothing to do is not nagged.
- **Questions.** If the answer ends by asking you something, the turn ends as before: your reply is the
  next step. `awaitingAnswer` looks for:
  - a closing question,
  - a list of options with a question,
  - "let me know…" style asks.

  Turkish is added: a plain-ASCII "Devam edeyim mi?" or "Hangisini tercih edersin?" counts, and so does
  "Onaylarsan birleştiririm."

## 3. Long stretches get a nudge

`PlanGuard.onToolResult` counts the tool calls that changed something (write or exec tier, and they
succeeded) since the last `todo` call. After 12 of them, a hidden note asks the model to mark finished steps
done, or keep working. It comes at most twice, until the plan changes again. That keeps the plan you see
honest during long work.

## 4. What you send meanwhile joins the plan

A steer (a message sent while the agent works) reaches the model with a line added (`STEER_TO_PLAN`). The
line says: if it asks for something new, add it to the plan before going on. Once the request is a step,
the stop reminder guards it like any other. Plan edits you make in the app are not given that line, since
they are not new requests.

## 5. Who gets what

The owner sets all of this in Settings › Agent › Behaviour › Plan reminders: on or off, at most 1-5 reminders, and
the first plan. The service keeps the setting in `ui_state` (`apps/service/src/plan-reminders.ts`). Every
chat and run reads it at each turn (`AgentStart.planReminders`), so a change applies from the next message.
`sessionPlanSettings` narrows it per session:

- A run nobody watches start (a schedule's, a task's or a chat gateway's run, `RunStart.unattended`) gets
  no forced first plan and no completion review: nobody would read them.
- A bot or a device's agent gets at most one reminder and no forced plan, because every wake would pay for
  them.
- A consultation from another computer gets none.

An agent cannot loosen any of this for itself: `plan_reminders_set` is on `vidar_do`'s never list.
