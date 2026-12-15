# The design line

Vidar's look grew one feature at a time. ADR 0030 dressed it in the brand: black glass, a colour field lit by
the time of day, sheet edges that catch the pointer, and characters as weather on every surface. The owner
found the result tiring and expensive:

- On the owner's computer (an NVIDIA GT 710 driving a 100 Hz display) the WebView's GPU process sat at about
  13 % while idle and at 100 % while an agent worked. The causes were canvases repainting at display rate,
  `backdrop-filter` blur on every pane over changing content, a decoding effect on streaming text and
  `box-shadow` animations. The GPU fixes (commit 30427bd) capped and trimmed these; they did not change the
  look.
- Twenty keyframes said "working" in different speeds and shapes on different pages.
- Opening an artifact or a device beside a conversation split the window into narrow panes.

The owner set a new line on 2026-12-09 by reviewing mockups round by round: seven new directions (all
rejected as generic or showy), a blend of the apps the owner likes (Linear's order, Raycast's and Granola's
smoothness, Warp's technical clarity, Dia's tab shelf and flow display, Conductor's compactness, Teenage
Engineering's originality), and five rounds on the conversation, then the start screen, the inbox, the
devices and Git. This ADR records what was agreed. `docs/design-line.md` holds the exact values.

## Decision

### 1. The character

- **A system like Linear, with more detail.** Compact rows, one calm grey scale, information close to where
  it is used. Details are folded until asked for: a turn's tool calls are one line until opened, the flow
  shows only the current step's description.
- **Easy on the eyes and encouraging.** A finished step turns into a ✓ with a small pop, a meter fills,
  a finished piece of work says so in a calm card. Waiting for the owner is amber, never red; red is for
  errors only.
- **Professional, modern and timeless.** One text family, few tones, few radii, no glow, no glass. The
  signature is the characters (§5), not effects.

### 2. Material: opaque neutral sheets, no glass

- Neutral greys, not warm ones: a near-black ground, the page one step lighter, raised things one more step.
  Layers are told apart by tone, with a hairline only where tone is not enough.
- Every working surface is opaque. `backdrop-filter`, the colour field behind the sheets, the time-of-day
  lighting (`daylight.ts`) and the light on sheet edges (`glassLight.ts`) go.
- Soft corners everywhere (8 to 16 px), pills for chips and the main buttons.
- One cool hue for live data (`live`), amber for "waiting for you" (`attention`), green for done, a soft red
  for errors.

### 3. Type

- Geist for everything the app says, at 13.5 px in the chrome and 14 to 14.5 px in a conversation, with a
  12 px floor. Secondary text stays light enough to read without effort.
- Geist Mono only for code, file names, ids, numbers in columns and the characters of §5. Amended on
  2026-12-15: raw bytes, the wire and code only (see the amendment at the end).
- Cinzel only for the wordmark and the start screen's greeting. Page and conversation titles are plain
  Geist in a compact pane header.

### 4. Layout: never more than two columns of content

- **Sidebar:** conversations grouped by their folder, the places above them, compact 30 px rows. Amended on
  2026-12-15: the places sit in groups with headings (see the amendment at the end); replaced by ADR 0045:
  no groups and no More menu, Home first.
- **Tab shelf:** the window's tabs on one shelf at the top; the selected tab joins the page below it. The
  status sits at the right of the shelf in one pill.
- **Side column:** one tabbed column at the right of a conversation. The **Flow** tab (the plan and the
  current step) is first. When the agent opens an artifact, a device or a file, it arrives as a new tab with
  a small dot; it never takes the focus by itself, and it never opens a new pane. The column widens a step
  for an artifact.
- **Flow strip:** while another tab of the side column is open, the plan drops to one line above the
  composer (done steps ✓, the current step in bold, a meter); a click brings the Flow tab back.
- **Focus:** an artifact's Enlarge gives it the main stage; the conversation becomes a narrow column and the
  sidebar steps aside. Enlarge again to go back.
- **Peek:** a file, a pull request or a task named in a conversation opens over the page from the right,
  without moving anything; Esc or a click outside closes it. Peek is for looking, not for working.
- Split panes stay possible, but nothing the agent does creates one.

### 5. The characters stay as the signature

- The start screen keeps the fang V drawn in characters and a faint field of characters at the bottom.
- A working agent shows the ramp `. : - = + *` as a wave (each character rises and brightens in turn) and,
  in the pane header, a thin light sweeping along the bottom edge. This replaces every pulse, breath and ring
  that said "working" (`pulse`, `agent-breathe`, `agent-ring`, `cad-pulse`, `preview-agent-pulse`,
  `live-pulse`, `vidar-breathe`, `ascii-spin`, `dev-ring`, `dev-beat`). A working item in a list or a tab
  shows `*` in the live colour.
- A device's last hours are one line of characters (`!` marks an outage).
- The composer keeps a faint, still corner of characters; the typing ripples, send sweep and work light go.
- Streaming text arrives as it is (the decoding effect is already gone).

### 6. Motion

- Only `transform` and `opacity` animate, with one curve. Hover 120 ms, menus and tabs 180 ms, the side
  column and peek 240 to 300 ms, new content rises 6 px and fades in over 260 ms.
- The only endless animations are the working wave and the header sweep, and only while something works.
- Reduced motion stops all of it.
- Canvases keep the GPU caps (14 fps at most while busy, stopped when off screen).

### 7. The places

- **Devices** are laid out in columns by state (working, watching, waiting for you, offline) with a card per
  device that shows its bot's goal and current step, its last two wire lines, its numbers and its last hours.
  A card opens the device's full detail (Chat, Wire, Steps, Status, Home folder) beside a narrow list of the
  other devices with their current steps, so all of them stay in sight. This replaces the device wall.
- **Inbox:** "Waiting for you" first, then updates, as compact rows; the selected item opens in the side
  column (approval, task, chat) with its evidence and its buttons.
- **Git** follows Fork: the repository tree at the left (changes, all commits, branches, remotes, tags,
  stashes), a toolbar (fetch, pull, push, stash, new branch), the commit list with coloured lanes and branch
  labels, and the selected commit below (commit, changes, file tree) with its diff.
- **Start screen:** the character mark, the greeting, the composer and "Where you left off", led by what
  waits for the owner.

## Consequences

- **Supersedes** the "Look and feel" of `docs/product.md` (Arc's frosted glass and colour field) and the
  look of ADR 0030 §4: black glass, the time-of-day field, the light on sheet edges, the breathing wordmark
  and characters in every composer. The name, the mark, the wordmark and Bone's colours stay.
- **Code that goes:** `glassLight.ts`, `daylight.ts`, the glass and Vidar sections of `styles.css` that paint
  the field and the edges, most keyframes, the composer's live weather in `ComposerAscii.tsx`, and the device
  wall's grid.
- **Code that comes:** a side column with tabs, the flow strip, focus and peek in the conversation view;
  the devices' columns; the Git client's Fork layout (already F10b item 9). No protocol change is expected; the
  side column's open tab and width are kept per conversation in the browser, as the drawing pane is today.
- **Cheaper to draw.** No blur and no repaint at display rate leave the GPU idle when nothing moves.
- **Built in small steps**, each checked in the installed app with a picture before it is called done (the
  steps are in `docs/roadmap.md`). Learn notes follow each finished part.

## Open

- **The light theme and the other palettes** (Slate, Black, Sand) were not reviewed. Until they are, they keep
  their own tones on the new structure (opaque sheets, the same radii, type and motion).
- **The phone app** follows the same tokens; its layout (one column, the side column as a sheet from the
  bottom) is decided when it is built.

## As built (2026-12-09)

Built in steps 1 to 10 of the roadmap's design line, each checked in a test Vidar (ADR 0042) with pictures.
Where the build differs from the decision above:

- **Status bar.** The connection and the day's cost stay in the quiet status bar at the bottom, restyled;
  a pill on the tab shelf would need the shelf on every platform, and the bar already says it in one line.
- **Side column** (`SideColumn.tsx`) holds the Flow tab and the conversation's artifacts. Devices and files
  are not tabs: a device opens its own pane beside the page (Watch), and a file the agent read or edited
  opens in **peek** (`Peek.tsx`) from its row. Peek for pull requests and tasks is left for later.
- **One sign of work** is the working wave and the `*` mark (`WorkingWave` in `ui.tsx`); the pane-header
  sweep came in the second round.
- **Inbox:** "Waiting for you" and the updates as compact rows; the chosen item shows beside the list with its
  buttons (second round, below).
- **Devices:** columns by state (working, waiting for you, online, offline) with live cards and their last
  three events; Watch opens the full device pane beside the page, and Watch all still opens the device wall.
- **Git** already had Fork's layout; the sidebar's branches got the branch glyph instead of lane dots.
- **The composer** has no characters while you type: its live weather is gone, the start screen's field is
  a faint horizon along the bottom, and "Where you left off" sits under the composer.

### Second round (2026-12-10)

After the owner used the first round: "better, but still flat; the transitions are sharp". Added:

- **Chat topics** in the sidebar, inside each folder (protocol 85, schema 51): the chat's agent names the
  topic once with `chat_topic`, reusing one of the folder's topics; the owner moves a chat from its menu or
  by dropping it on a heading. Folder and topic headings fold with a click, kept on the device.
- **Motion** (`motion.ts`): a new view fades in where it changes; the side column and peek slide out before
  they go; what arrives in a thread rises in; a turn that ends pops a check; buttons give under a press; the
  pane header sweeps while its agent works.
- **Reading:** the conversation at 14.5 px with real headings, code wells, quotes and tables.
- **Places:** the inbox in two columns with the chosen item beside the list; a page's sections are sheets
  again (in the side tone, not hairlines); tool inputs read as words, never raw JSON.
- **Files tab** in the side column: the files the agent changed, each peeked at with its last change.

## Amendment (2026-12-15): plainer type and a grouped sidebar

Brought over from a plainer trial (Zuro) after the owner compared the two:

- **Monospace (§3).** Geist Mono is for raw bytes and frames (protocol bytes, frame families, a board's raw
  replies and events), the wire and serial lines, and code: Markdown code blocks and inline code, code
  editors and command fields, diffs, source files, a program's output as it came, and the characters of
  §5. Everything else, a box's notes and journal, ids, file names, paths, keys, versions, costs and numbers
  in columns included, is Geist; where digits must line up they use `font-variant-numeric: tabular-nums`
  (`.num`). A bare `<code>` reads in Geist; a `<pre>` keeps the code face.
- **Sidebar (§4).** (Replaced by ADR 0045.) Under New chat the places sit in groups with small headings: **Boxes** (All boxes and
  each ESP box by name), **Work** (Today, Agent conversations, Jira, Field, GitHub, always listed for the
  owner with their badges), then **More**, one item whose menu holds every other place (Inbox, whose unread
  count shows on More, Board, Overview, Runs, Memory, Notebook, Artifacts, Designs, Bots, Agent map, Mail
  accounts, Settings). The conversations follow under **Chats**. The collapsed rail shows the groups as
  icons; on a phone each group is a row of chips. Ctrl+K still reaches every page.
- **Names.** The ESP boards' place is **Boxes** (Turkish **Kutular**); "device" stays for a paired phone
  or computer. Turkish product text uses plain words a non-developer understands (`i18n/TRANSLATING.md`).

## Amendment (2026-12-15): the glass look

ADR 0046 brings glass back for the dark theme as a user's choice: tinted panes over a coloured wallpaper,
with the glass, the blur (0 turns it off), the palette and the corners in the user's look preference. §1's
"no glass" and §2's opaque sheets now hold for the light theme and for glass set to solid.
