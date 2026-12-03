# Goals end with proof and the owner's word; protocols are tables

A bot works on its goal turn after turn until it calls `bot_goal` or `device_goal` with a summary (ADR 0021,
ADR 0032). The owner reviewed this before taking the field boxes out and found three gaps:

- **The bot decided alone that it was done.** A goal had no criterion and `done` needed no proof, so a bot
  could close a goal it had not reached, and nobody was told.
- **A goal could stop or spin unseen.** A turn that failed (a provider error, a limit) ended the goal's
  steps until the next board event, while the state still said `listening`. A goal the bot could not reach
  went on every 2 s until the plan window passed 80 %, and never stopped when no quota was known.
- **A protocol card said what the frames are, not what they do.** It kept facts and captured frames, but no
  table of commands with their meaning. The software that will drive the units needs that table, readable by
  a person and by a program.

The owner wants the bots to work on their own in the physical world, research on the web, ask other boards
for help, keep going, and do what the owner says. What they decode will be used to write software, so it
must be right. Device tools keep no approval floor (ADR 0020, ADR 0021); nothing here adds one.

## Decision

### A goal has criteria and ends with proof

- A goal carries **criteria** (`goalCriteria`): the things that must be true for it to be done ("power on,
  off and set temperature work from the board, each seen on the bus"). A goal without criteria has one
  criterion, the goal itself.
- `done` takes **proof** per criterion: `{ criterion, evidence }`, where the evidence names what shows it
  (a bus frame, a photo in the device's `camera/`, a file, a tool result, the owner's words). A `done`
  missing proof for a criterion is refused, with the criteria still open, and the bot goes on.
- `done` writes a **report** (`reports/goal-<time>.md` in the bot's folder, which is a device bot's home):
  the goal, each criterion with its proof, the summary, and the files it made.

### The owner closes the goal

- After `done` the goal is **in review** (`goalState: "review"`): no goal steps, so no tokens. The owner
  reads the report and either **approves** it (`done`) or **sends it back** with a note, which wakes the bot
  on the goal again with the note.
- The review reaches the owner in the **device pane** and the bot's page (the goal bar shows the report,
  Approve and Send back) and on **Telegram** (an inbox item of kind `goal` with Approve and Send back
  buttons; a reply to it in own words sends it back with those words). `bot_goal_review` is the request.
- **A test run closes itself.** A goal started as a test (`goalTest`) is done as soon as every criterion has
  proof; the report still reaches the owner. Tests come from **goal templates**: a named goal with its
  criteria, saved once ("box acceptance test") and started on any device or bot again.

### A stuck goal asks the owner

- **A failed turn** is ADR 0037's: it is tried again once the account frees up, and after five failures
  the bot itself is stuck and `bot_retry` starts it again.
- **No progress is noticed.** Each goal step compares a fingerprint of the bot's plan, `MEMORY.md`, its
  notebook and its protocol cards with the step before. After 10 steps in a row with no change, the goal is
  **stuck** (`goalState: "stuck"`, `goalNote` says why). ADR 0037 slows goal steps that call no tool; this
  catches the bot that keeps calling tools and gets nowhere.
- A stuck goal sends no steps and reaches the owner like a review (inbox, Telegram, the goal bar), with
  **Go on** (with an optional note) instead of Approve.

### A protocol card holds a command table and a field table

- **Commands** (`commands`): name, what it does, direction (to the unit, from it, both), an example frame,
  its parameters, `guess` or `verified`, and evidence.
- **Fields** (`fields`): byte, bits, name, values and their meaning, unit, `guess` or `verified`.
- The bot writes a finding **at once as a guess** and marks it verified once it has proof: the unit's
  answer on the bus, a camera photo, or the owner's word. A verified command without evidence is refused;
  a card is `confirmed` only when it has commands and every one is verified.
- Each card is written to the device's `protocols/` as Markdown, as Excel (sheets Card, Commands, Fields,
  Examples) and as **JSON** (`format: "vidar.protocol/1"`) for software; `protocols.xlsx` and
  `protocols.json` list them all.

## Consequences

- The bot's prompt and the goal tools say: write findings to the card at once, prove each criterion, use the
  web and the other boards (device tools take any device by name; `agent_send` reaches their bots).
- Non-device bots get the same goal life: criteria, proof, review, retries and the stall check.
- Old goals without criteria and old cards without tables keep working; their missing fields read as empty.
- A goal in review or stuck waits for the owner without limit. The goal bar says so, and the inbox keeps it.
- The robot arm (when its parts arrive) will be one more source of proof and of actions; nothing here
  depends on it.
