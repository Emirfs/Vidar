# How does a run keep its approval mode?

A cockpit run has the same **Approvals** and **Thinking** chips as a chat: in the New run dialog, on the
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

Only cockpit's own engine on this computer takes controls; for Claude Code, omp or a second PC's run the
service refuses them, and those engines keep their own approval settings.
