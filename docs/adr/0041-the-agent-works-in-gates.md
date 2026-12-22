# The agent works in gates

The owner keeps finding the same gaps in Vidar's agent:

- It starts building before it has understood the request or read the code around it.
- It drops part of a request.
- It fixes a broad ask ("everywhere", "the whole UI") on one screen only.
- It says "done" for things nobody has looked at.

An audit of about 160 requests from 2026-11-20 to 2026-12-04 found about 75 % done in code, almost none
checked in the installed app, on the phone or on a real board, and about 20 threads asked for again.

Plan reminders (`plan-reminders.ts`) already keep a turn from ending with open plan steps, and the prompt
already says "done means every requested behaviour works end to end" (`LOOP_RULES` in `prompt.ts`). Neither
was enough:

- A reminder only covers steps that made it into the plan.
- A sentence in the prompt is advice, not a check.
- The agent can mark a step `done` without saying how it knows.
- Nothing compares the plan with what the owner asked.
- The non-YOLO rules even say "Ask rarely".

ADR 0038 fixed the same problem for goals: criteria, proof per criterion, and a review by the owner. This
ADR brings that idea to every turn of Vidar's agent. The rules move out of the prompt and into the loop, as
**gates** the turn has to pass.

## Decision

### 1. Understand: every step says what it touches and how it will be checked

- A plan step (`TodoItem`) gets two new fields:
  - **`surfaces`**: the places the step changes or shows up in: `desktop`, `phone`, `service`, `bot`,
    `device`, `text` (the English and Turkish catalogs), `docs`, or a free word.
  - **`check`**: one line saying how it will be shown to work, such as "the dialog at 375 px, a picture"
    or "`bun test apps/service/src/bots.test.ts`".
- **The first plan.** When a message asks for changes, the plan's steps must each carry a `check`. A plan
  without one is refused with the step named (the `todo` tool's error), the same way the first plan is
  already forced.
- **Broad asks.** A request that names more than one place ("everywhere", "every page", "on the phone too")
  gets one step per place found, not one step for all of them. The completion review (§5) holds the agent
  to it.
- **Questions first.** In the non-YOLO modes the prompt now says: when the request is unclear, ask with
  `ask` before building, and offer options. "Ask rarely" goes. YOLO keeps "do not stop", but the plan rules
  still apply.

### 2. Research: read before the first change

- **The rule.** The first file change of a turn is refused until the turn has read near it. That means a
  `read`, `grep`, `glob`, `ast_grep` or `lsp` call on the file itself, its folder or a parent folder up to
  the working directory.
- **Where it is checked.** In the same place the prewalk hand-off already watches (`handOff`, called when
  an `edit`, `write`, `delete` or `move` is prepared). The refusal is a tool error that says what to read.
  Memory writes do not count.
- **Why this check.** It is crude on purpose. It costs no model call, and it ends the "edit a file the
  agent has never opened" class of mistakes. Wider research (other screens, the phone, the bots) is the
  plan's job (§1) and the review's (§5).

### 3. Plan mode: nothing changes until the owner approves the plan

- **A new approval mode.** `ApprovalMode` gets `plan`, next to `always-ask`, `write` and `yolo`.
- **What the agent may do in it.** Only tools of tier `read`, plus `todo`, `ask`, `task` (helpers stay
  read-only) and `skill`. It researches, writes the plan with surfaces and checks, asks what is open, and
  ends its turn.
- **Approving.** The chat shows the plan with **Approve** and **Change** buttons:
  - **Approve** (`chat_plan_approve`, and `run_plan_approve` for runs) sends "Approved" as the next
    message. It switches the conversation to the mode chosen with it, `write` or `yolo`.
  - **Change** opens the message box with the plan quoted.
- **The default.** The message box remembers the mode last picked on each device, so picking Plan first
  makes it that device's default. Approving switches only that conversation's box to the mode picked, so
  the next message does not plan again.
- **Claude Code runs** refuse every change in plan mode with the same reason; their questions still reach
  the owner.
- **No agent approves.** `chat_plan_approve` and `run_plan_approve` are on `vidar_do`'s never list, like
  answering an approval.
- **Bots never use plan mode.** A bot works a job (ADR 0022), and a card handed to it after the owner
  approved it is already approved.

### 4. Done needs proof

- **Proof on every step.** `todo` marking a step `done` must carry **`proof`**: what shows it works. That
  can be a test's result line, a picture the turn took, a file and line, a tool result, or the owner's
  words. A `done` without proof is refused, and the step stays open.
- **Pictures for desktop and phone steps.** A step whose surfaces include `desktop` or `phone` can be
  `done` only if the turn took a picture of the page at that width:
  - `desktop` needs one at 1024 px or wider;
  - `phone` needs one at 480 px or narrower;
  - the picture comes from `ui_screenshot` or `ui_responsive` (ADR 0026).

  The loop keeps the widths it pictured, so the check costs nothing.
- **A new status, `untried`.** A step that was built but could not be checked is marked `untried` (shown
  as "not tried"), with the reason. Typical reasons: no window or board, or the installed app is behind
  main. It counts as closed for plan reminders, so the turn can end. The owner sees it as unfinished, never
  as done.
- **The report comes from the plan.** At the end of a turn with a plan, the chat shows a report card built
  from the final plan, not from the model's prose:
  - each step with its status;
  - its proof, or the reason it is `untried` or `dropped`;
  - the pictures the proof names, by width. The pictures themselves are not stored with the run's events
    (a tool result keeps text only), so the card does not show them. The tester bot (ADR 0042) stores the
    pictures it takes and shows them on its findings.

  The owner reads results per item without trusting a summary.

### 5. Completion review: the plan against the request

- **When it runs.** When a turn is about to end with no open steps, one more model call checks it.
  - **The model:** the profile's advisor model, else the turn's own.
  - **What it reads:** the owner's messages of this turn word for word (follow-ups and steers included),
    the final plan with surfaces, checks and proofs, and the list of files changed.
  - **What it answers:** JSON naming three kinds of gap:
    - asks that no step covers;
    - steps whose proof does not show what the step says;
    - places a broad ask names that the plan left out.
- **What happens to the gaps.** Each gap becomes a new open step (an unproven step is reopened), and the
  turn goes on with a reminder that lists them. A `review` event in the timeline
  says what was found, or that nothing was.
- **Limits.** The review runs at most twice per owner message, so it cannot keep a turn going. It runs
  only when the plan changed during the message and every step is closed, and never after an answer that
  asks the owner something. A review that fails (no account, a garbled
  answer) lets the turn end and says so, as the advisor does (`advisor.ts`).

### 6. Settings and who may loosen them

- **Defaults.** All gates are on by default for Vidar's agent in chats, runs and bots. Plan mode is the one
  exception: it is a mode the owner picks, and bots never use it.
- **The settings.** Settings › Workspace › Gates has a switch for each gate, next to plan reminders.
- **Who may loosen them.** An agent cannot loosen them, through `vidar_do` or any other way. Only the owner
  can.
- **Other engines.** Claude Code and omp runs are other engines (ADR 0003). The gates apply to Vidar's own
  engine only.

## Consequences

- **A protocol bump.** It covers:
  - `TodoItem.surfaces`, `.check` and `.proof`, and the `untried` status;
  - the `plan` approval mode, `plan_proposed`, `chat_plan_approve` and `run_plan_approve`;
  - the `review` event and the gates settings.

  Every client changes in the same commit, and the installed app needs a rebuild.
- **More model calls.** Each owner message costs at most two more calls (the review). Plan mode adds a turn
  before the work starts. Both are cheap next to a thread asked for twice.
- **Slower starts on small edits.** A one-line fix in a file the agent has not opened now begins with a
  read. That is intended.
- **Turns that end "not tried".** An agent that cannot picture the phone width (no window, no browser) ends
  with `untried` steps instead of `done`. That is the point: the owner sees what is left.
- **A verifier for the tester bot.** ADR 0042's tester bot checks UI steps by playing them in a test
  Vidar, so that it can turn `untried` into proof.
- **Learn notes:** "How does the agent move through its gates?" and "Why did the agent mark a step not
  tried?".

## Amendment (2026-12-22): the plan starts as omp's does

The owner's chats of 15–22 December showed what the gates cost. The completion review found nothing in 49
of 61 runs, each a model call more. The read-first gate refused 101 of 1,107 `edit` and `write` calls. A
plan step without a check, or a `done` without proof, was refused and written again. The owner's words for it:
the plan is reviewed all the time. omp, whose todo tracker the plan reminders come from, asks none of
this: its plan is the agent's own list, kept honest by the stop reminder and the mid-run nudge, and a
second model (its advisor) reviews only when the owner turns it on.

- **§6 Defaults** now reads: reading before a change is on; checks, proof and the completion review are
  off until the owner turns them on in Settings. The forced first plan (plan reminders) is off the same
  way. Stop reminders and nudges stay on.
- **The prompt** no longer asks every step for surfaces, a check and proof. It says: mark a step done only
  when it is finished and checked the way the work allows; a step that could not be checked is `untried`.
  The `todo` tool calls check and proof optional and says a refused change names what is missing, so a
  gate the owner turned on still teaches the model in one refusal. The first-plan instruction asks for
  surfaces and checks only while the checks gate is on.
- **Plan mode** writes the plan without asking each step for surfaces and a check.
- Nothing is removed: every gate works as §1–§5 describe once it is on.
