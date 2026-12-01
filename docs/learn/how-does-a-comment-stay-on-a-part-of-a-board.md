# How does a comment stay on a part of a board?

On a circuit board a comment is pinned to a thing, not only to a spot.

**Pinning one.** In the board pane, Comment turns comment mode on (`PcbPanel.tsx`). The next click on
the drawing does two things:
- the canvas notes where the click landed, in the view's own units (`onPoint`: millimetres on the
  layout, schematic units in the schematic);
- the click picks what is under it, as any click does: a part, a pin, a trace, or the board itself.

The comment form opens with "A comment on R1" (or the pin, the trace, the board). Saved, it goes to the
service with `design_comment_add`, like a CAD comment. Its anchor (`DesignAnchor`) holds:
- `point`: where the click landed;
- `view`: `pcb` or `schematic`;
- `target`: what was picked, `{ kind: "part", ref: "R1" }` or `{ kind: "pin", ref: "U1.VIN" }`.

The same table, threads, resolving and deleting serve both kinds of design (`designs.ts`).

**Following its target.** Parts move: by hand, by the agent, or because tscircuit placed them again.
The pane does not draw a comment at the point it was written at. It looks its target up in the board
it shows now (`commentSpots` in `pcbView.ts`):
- a part: its centre;
- a pin: its pad;
- a trace: the middle of its first segment;
- a net: its first pin.

So the numbered pin stays on R1 wherever R1 goes, in the layout and in the schematic alike. A comment
pinned to the board, or whose part was removed, stays at its point on the view it was written on.

**Asking the agent.** "Ask the agent to fix" sends a fix request (`design_fix`), as for a CAD part.
`fixMessage` sees the design is a board and does two things:
- it writes where each comment is in the words the agent's tools use, e.g. "on part R1, on the board at
  (10.24, 3.46) mm" (`anchorText`);
- it tells the agent to open the board with `pcb_board`, change it, check it with `pcb_read` and
  `pcb_view`, and resolve each comment with `pcb_comments`, saying what it did.

The resolution shows under the comment, and its pin turns grey.

**Being found again.** Each revision keeps what the board holds (`boardFacts` in `boards.ts`):
- its size and layers;
- every part with its value, footprint and part number;
- every net with how many pins it has;
- how many errors and warnings it has.

The design card (`designCard`) writes that out, with the open comments, and the search index keeps it.
So "the regulator board with the green LED" is found by `pcb_board list`, `/recall` and the agent's
memory, in any chat of anyone who may open it.
