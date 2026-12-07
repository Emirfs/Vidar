# How do quick actions work?

A quick action is a prompt you saved under a title, so you do not type it again: "Review the diff",
"Write the commit message", "Summarise this file". You add them in Settings › Agent › Behaviour.

## Using one
- In any message box, the **Quick actions** chip lists them; picking one puts its text into the box,
  after what you already typed, and you send it yourself.
- In Ctrl+K, **Insert quick action: …** does the same, and **Send quick action: …** also sends it. They go
  to the message box you used last (`insertIntoComposer` in `apps/desktop/src/Composer.tsx`: every message
  box on screen registers itself, and the one you focus moves to the front). With no message box on
  screen, a new conversation opens and takes the text.

## Who sees which
Each quick action has an owner and a `shared` flag. The service (`QuickActions` in
`apps/service/src/quick-actions.ts`) keeps them all as one list in the `ui_state` table and sends each
person their own plus the shared ones of others, in `state.quickActions`. Anyone who may write (not a
viewer) can add quick actions, and share them with the team.

Only the person who saved a quick action can change or delete it, whoever else sees it; even the owner of
the computer cannot edit a member's shared one. The check is on the service, so a client that sends
`quick_action_delete` for someone else's action is refused. When a person is removed from the team, their
private quick actions go with them and their shared ones pass to the owner.
