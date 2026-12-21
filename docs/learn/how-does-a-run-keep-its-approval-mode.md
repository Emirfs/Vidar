# How does a run keep its approval mode?

A Vidar run has the same **Approvals** and **Thinking** chips as a chat: in the New run dialog, on the
start screen and in the run's own message box. They start at what this device last picked (YOLO and the
model's default thinking until you pick something else; `rememberedApprovals` in
`apps/desktop/src/Composer.tsx`).

Unlike a chat, a run remembers its choice. `run_start.controls` and `run_send.controls` go to
`RunControls` (`apps/service/src/profiles.ts`), which stores them in `ui_state` under
`run_controls:<runId>`, with the agent profile resolved into them. A `run_send` with controls replaces
approvals and thinking and keeps the run's profile unless it names another one.

`RunManager` reads the stored controls for every message it gives the engine
(`handle.send(text, controls)`), and a resumed engine gets them through the run's extras
(`runExtras().controls`). That is why a message from Telegram, a schedule or a task, which carries no
controls, still runs with the approval mode you last chose in the app.

Vidar's own engine on this computer takes all the controls. A Claude Code run on this computer takes the
approval mode alone: it reaches the adapter as `RunStart.approvals` for the first turn and with each message
after, and `claudePermission` (`packages/engines/src/claude.ts`) settles Claude Code's permission requests by
it. YOLO allows every call and answers `AskUserQuestion` with "decide yourself and say what you chose", write
allows file edits, always-ask shows an approval card. Thinking and profiles are refused for Claude Code; omp
and a second PC's runs refuse controls and keep their own settings.

## What YOLO changes besides approvals

YOLO used to skip only the approval cards. The system prompt still said that changes wait for approval and
told the agent to ask when unsure, so in YOLO it kept asking questions with its `ask` tool. Now the turn's mode
reaches the agent in a context reminder in front of the message that changed it (`autonomyRules` in
`packages/harness/src/prompt.ts`, ADR 0062), never in the system prompt, whose change would rewrite the cached
conversation. In YOLO the agent is told to pick the most reasonable option, say what it chose and go on, and
to ask only before
destroying data the request does not cover or reaching outside the computer. Calls that always ask (sending
mail, approving a pull request) still ask; Jira writes never do unless "Ask before writing to Jira" is on.

Two paths now carry the mode too. "Send pins" from the preview pane sends the window's approval mode with
`ui_pin_send`, so the chat's turn is not always-ask. A message typed while the agent works (a steer) with
another mode changes the mode for the rest of the running turn.
