# How does plan mode work?

Plan mode lets you see the agent's plan before anything changes. You pick **Plan first** in the message
box's approval modes (⋯ › Approvals). The agent then only reads, plans and asks. It ends its turn with a
plan, and you approve it or say what should change (ADR 0041 §3).

## What the agent may do

`ApprovalMode` has four values now: `plan`, `always-ask`, `write` and `yolo`. In a `plan` turn the loop
(`runTool` in `packages/harness/src/engine.ts`) lets only tools of tier `read` run. These cover reading and
searching, the web, `todo`, `ask`, helpers and skills. Anything of tier `write` or `exec` is refused before
it could even ask:

```text
Plan mode: nothing changes until the user approves your plan. Read and search, write the plan with the
todo tool (surfaces and a check for each step), ask what is open, and end your turn.
```

The prompt says the same (`autonomyRules` in `prompt.ts`). A plan-mode turn means to end with open steps,
so neither plan reminders nor the completion review run.

## The proposal

When a plan-mode turn ends with a plan, the loop sends `plan_proposed` with its steps, instead of the
`plan_report` a building turn ends with. The thread shows it as a **Proposed plan** card: each step with its
surfaces and check, and "nothing changed yet". While it is the latest proposal and the agent rests, the card
has three controls:

- **Then build in**: the mode the work runs in after approval, YOLO unless this device's default is
  another building mode;
- **Approve**: sends `chat_plan_approve` (or `run_plan_approve`) with that mode. The service writes the
  app's words, "Plan approved. Go ahead.", as your next message in that mode, and the agent builds. The
  conversation's message box switches to the same mode (`composerFor` in `Composer.tsx`), so your next
  message does not drop back into planning. The device's default stays as it was.
- **Change**: puts the plan in the message box, quoted, for you to say what should change. Your message
  goes in plan mode again, and the agent proposes a new plan.

The proposal's buttons go away once the agent starts on anything (a tool call, a new plan, a report).

## Who may approve

Approving is the owner's decision, like answering an approval card. `chat_plan_approve` and
`run_plan_approve` are on the `never` list of `vidar_do` (`apps/service/src/vidar-control.ts`), so no agent
can approve its own plan or another agent's. A member may approve only in their own chats and runs.

## Other agents

- **Bots** work a job and never plan this way. For them `plan` asks like `always-ask`.
- **Claude Code runs** refuse every change with the same reason. Their questions to you still come through
  (`claudePermission` in `packages/engines/src/claude.ts`).

## As the default

The message box remembers the mode you picked last on each device. If you pick Plan first, every new chat
on that device starts in plan mode.
