# How does a recorded flow play again?

Working on a dialog means opening it again after every reload: click Settings, type an email, press Save,
look. A **recorded flow** does that for you. Open Flows in the preview pane, press Record a flow, and use the
page. Each step shows in the list as you take it. Name the flow and save it; after the next reload, its Play
button puts the page back in that state. The agent can play the same flow (`ui_flows run`) to reach the
state a pin is about before it checks its change.

## Recording: the page says what you did

While Record is on, the pane tells the bridge in the page (`record`, in `apps/service/src/ui-bridge.ts`).
The bridge listens on the window, before the page's own handlers, for three things:

- a **click**. It takes the nearest control around the clicked spot (a button, a link, a tab) and reports
  `click` with the control's selector and its visible name. A click into a text field is not a step.
- a field's **final text**. It reports `type` with the whole value once the field commits it (`change`), or
  when Enter is pressed in it, followed by `press Enter`. Password fields are left out.
- **Escape**, which closes most dialogs.

Only trusted events count: the ones a person makes. The agent's clicks and a playing flow's clicks are
script events, so playing a flow while recording does not record it twice.

The pane collects the steps (`withStep` in `apps/desktop/src/previewPins.ts`), so a field edited twice in
a row stays one step. Save sends them to the service with `ui_flow_save`. The service keeps them per
conversation in the `ui_flows` table (`UiFlows` in `apps/service/src/ui-flows.ts`), one flow per name.

## Playing: the same path as the agent's steps

Play asks the service (`ui_flow_run`), and the service plays the flow with `runFlow`. It uses the same calls
as the agent's `ui_click` and `ui_type`, so a flow plays wherever the conversation's page is: in the pane,
with the cursor and a pill that says "Flow · Save an email · 2/3", or in the headless browser when no
window is open.

1. The start address is loaded anew, so the page begins fresh even when it was already there.
2. Before each step, it waits up to five seconds for the step's element, for a dialog that slides in.
3. It runs the step. If the selector no longer matches (a class was renamed, a list grew), it tries again
   by the element's visible text, or by the field's label for typing.
4. A step that still fails ends the play, and the error names it: "stopped at step 3 of 3 (press Enter in
   `#email`): …".

## The agent's own flows

The agent names elements by refs such as `e12`, which mean nothing after a reload. So the bridge answers
every click, hover, typing and key with the element it acted on, as a selector and a name. The harness
keeps those steps from the agent's last `ui_open` (`packages/harness/src/ui.ts`). `ui_flows save` stores
them under a name, and the flow shows in your Flows list as "Saved by the agent".

## What it does not do

A flow repeats steps; it does not check results. Pins and the agent's own look at the page do that. Nothing
outside the page is recorded: a dev server restart or a database seed is not part of a flow.
