# How does cockpit recall a design?

A design made weeks ago, by you or by a teammate who shared it, can be found from any chat without opening
or uploading anything.

**What a revision measures.** When the CAD pane saves a design, it first asks SolidCraft
`document.inspect {measure: true, timeline: "summary"}` and turns the answer into `DesignFacts`
(`designFacts` in `packages/protocol/src/designs.ts`): the design's parameters, each body's size (its
bounding box), volume, area, mass and material, and the features of its timeline. The facts are stored with
the revision. A headless session does the same with its `inspect_design` tool.

**The design card.** After every change to a design (a save, a rename, a description, a comment), the
service writes its card (`designCard` in `apps/service/src/designs.ts`): its name and id, who made it,
whether it is shared, its description, each body's size and volume, the parameters, the features and the
open comments. The card goes into an SQLite FTS5 table, `design_search`, replacing the one before.

**Searching.** A search takes up to twelve words and matches each by its start (`searchQuery`):
"kutusunun" looks for words starting with "kutusu", "sensör" for "sensö", so Turkish endings and English
plurals still find the part. Results are ranked by FTS5's bm25, the name counting four times more than the
rest, and then filtered: a design is found only by someone who may open it, its maker until it is shared,
the whole team after.

**Where it is found.**

- `/recall <words>` in your own chat adds the best matches to the message: your memories, approved team
  pool items, then designs (`recallSearch` in `server.ts`).
- The agent's `memory recall` returns design cards after the memories it finds, as items with ids like
  `design:<id>` (`withDesigns`).
- `cad_design list` with a query finds designs by their card, and `cad_design details` reads a card with
  the design's latest revisions, without opening a pane.
