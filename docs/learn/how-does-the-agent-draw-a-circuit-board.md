# How does the agent draw a circuit board?

cockpit's agent gets five board tools (`packages/harness/src/pcb.ts`) in every chat and run, next to the
CAD tools. They reach the service through `CadAccess.boards`, which the service fills in
`boardAccess` (`apps/service/src/server.ts`).

| Tool | What it does |
| --- | --- |
| `pcb_board` | Lists boards (with a query, through the same search as design recall), reads one's details, makes a new one, opens one, or describes it. `new` and `open` emit a `design` event, so the board pane opens beside the conversation, exactly as for a CAD part. |
| `pcb_guide` | How boards are written: operations, pin names, footprint strings, values, the usual problems (`pcb-guides/boards.md`), and the palette's ready parts. |
| `pcb_edit` | A list of board operations and a `step`, the few words the user reads. |
| `pcb_read` | The board as it is: size, parts with props, connections, nets with their pins (`netsOf`, from tscircuit's connectivity), errors and warnings. |
| `pcb_view` | A picture for the model: the schematic, the layout or a 3D view, drawn on the service as SVG by tscircuit and turned into PNG with resvg. It reaches the model as an image. |

**How `pcb_edit` runs:**
1. **Checked first.** Each operation is checked against the protocol's `BoardOp` before anything is sent,
   so a malformed one is answered at once, saying which and why.
2. **Applied on the service.** The service applies the list to the latest revision, compiles it and saves
   it as the agent's revision, named by the step.
3. **Answered in a few lines.** The answer says the revision, what was added, and the errors; the agent
   fixes them in the next step.

**No window needed.** Unlike the CAD pane, the board pane is not the board's live session; the service
is. A step lands the same with the app closed, and nothing waits for a pane to open. The pane only
shows.

**Watching it.** The new revision changes `state.designs`. The pane beside the conversation reads the new
view and sees the revision was the agent's. It then:
- lights the parts and traces that came or moved;
- glides the agent's cursor to the first of them;
- adds the step to the Steps strip.

A person may edit at the same time. Hand edits and the agent's steps wait for each other on the service,
and each always applies to the revision before it.

The rules in the system prompt (`PCB_RULES`) ask the agent to:
- build a board in steps a person can follow: the board, then the parts in groups, then their
  connections, then placement;
- read the board before changing what the user may have touched;
- fix every error before it says it is done.
