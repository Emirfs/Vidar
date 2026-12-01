# How do pinned design comments work?

A design comment is a note pinned to one point of a part: "this wall should be 3 mm".

**Pinning.** The CAD pane's Comment button puts a transparent catcher over the editor
(`CommentLayer` in `CadComments.tsx`). A click there is not passed to SolidCraft; its position, in the
pane's CSS pixels, goes to the host page as a `pick`. The host turns it into the editor's physical pixels
(times the device pixel ratio) and asks SolidCraft `ui.pick`, which answers what lies under that pixel: the
body, the face index, the exact point in millimetres and the outward normal. That is the comment's anchor.
A small form opens where you clicked; saving sends `design_comment_add` with the anchor and the text, and
the service stores it (`design_comments`) with the revision it was written on.

**Drawing the pins.** A pin is a cockpit button over the editor, not part of the design. Four times a
second the layer asks SolidCraft for its camera (`ui.camera`); when the camera, the pane's size or the
comments changed, it asks `ui.at` for each open comment's point, which answers where that point is on
screen, and moves the pins there. A point off screen hides its pin. Clicking a pin opens its thread and
selects the face it is on.

**Threads.** Each comment can be answered, resolved with a note, opened again or deleted (by who wrote it or
who made the design). The design's summary carries how many are open and when they last changed, so every
pane reads them again (`design_comments_list`).

**Fix requests.** "Ask the agent to fix" sends `design_fix`. The service writes one message listing each
comment, who wrote it and exactly where it is pinned (`fixMessage` in `apps/service/src/designs.ts`), and
sends it to the design's chat. A design made by hand has no chat yet: one is made with the last model used
and bound to the design, so the next fix request goes there too. The agent reads the comments with
`cad_comments list`, changes the design, and resolves each with `cad_comments resolve` and a note. The
comment then shows "Resolved by Emir's agent: …".
