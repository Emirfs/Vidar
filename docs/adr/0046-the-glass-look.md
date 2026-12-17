# The glass look

ADR 0043 made every sheet opaque and dropped glass and the colour field, mostly because blur over changing
content loaded the owner's weak graphics card (an NVIDIA GT 710). After a week with it the owner found the
opaque line correct but flat. He reviewed a set of HTML prototypes in December 2026 and approved one
(`birlesik`, "Birleşik"): Conductor's compact work view inside panes of tinted glass over a coloured
wallpaper, with a **Görünüm** (Look) panel that changes the palette, the glass, the blur, the wallpaper, the
chat layout, the thinking display, the sidebar, the density and the corners while you watch. "Start; we'll
adjust as we see it."

This ADR records the look half of that redesign. The shell, Home's cards, the thread and the composer follow
in their own changes.

## Decision

### 1. A look preference

`Preferences.look` (protocol 96, `packages/protocol/src/preferences.ts`) holds:

| Field | Values | Default |
| --- | --- | --- |
| `palette` | night, aurora, sunset, forest, lavender, graphite (Gece, Aurora, Gün batımı, Orman, Lavanta, Grafit) | night |
| `glass` | 0.2 to 1, how opaque a pane is; 1 is a solid sheet | 0.5 |
| `blur` | 0 to 60 px behind a pane; 0 turns the backdrop filter off | 30 |
| `wallpaper` | on (three soft lights in the palette's colours) or off (the palette's flat ground) | on |
| `chatStyle` | reader, spine, console | reader |
| `thinking` | fold, open, hidden | fold |
| `sidebar` | full, rail, none | full |
| `corners` | 6, 12 or 18 px | 12 |

Density gains `roomy` beside `compact` and `comfortable`. The default theme is dark. Preferences saved
before the look existed read with these defaults, so nobody's saved choices break.

Like every preference these are plain choices from fixed lists, kept by the service per user and applied by
the desktop app as data attributes and CSS variables on `<html>` (`apps/desktop/src/look.ts`).

### 2. The look is the dark theme

The six palettes are dark only. `data-look` is set only in the dark theme, and every glass rule keys on it.
The light theme keeps its palettes (Bone, Graphite, Slate, Black, Sand) on the opaque design line, so light
users see no change. The chat layouts, thinking modes, density and corners apply in both themes.

### 3. Glass, with a way out

- Panes are `rgb(18 19 26 / glass)` with `backdrop-filter: blur(blur) saturate(1.5)` and a light inset edge;
  the sidebar is a quieter glass; the tab bar and status bar are clear over the wallpaper.
- **Blur 0 removes the backdrop filter entirely** (not `blur(0)`, which still costs a compositing pass), and
  glass 1 makes the panes solid and drops the filter too. On the owner's GT 710, blur 0 (or glass 1 with
  the wallpaper off) gives back the ADR 0043 cost. The default stays at the approved 30 px; if the
  installed app shows the GPU load of ADR 0043 again, the default drops, not the option.
- Menus, pickers and dialogs stay nearly opaque (`--float`), blurred only when blur is on.

### 4. Chat layouts

- **Reader:** the owner's words in an accent-tinted bubble on the right, the agent's work and answer under
  it (today's layout).
- **Spine:** one line joins a thread's parts, each with a dot. The owner's messages sit on the line with a
  large accent dot and a card with an accent edge, so they are never lost among the agent's work. A pending
  approval's dot is amber, a live answer's is the live colour.
- **Console:** monospace throughout and the owner's lines as `❯` prompts, like Claude Code in a terminal.

### 5. Thinking

Folded (a "Thought" row that opens on a click), open (the thoughts shown in a quiet italic voice), or hidden.
The per-turn thread (`Turns.tsx`) reads `data-thinking` in `useThinkingMode`: hidden drops each turn's thinking
fold, open starts it open, fold leaves it folded until clicked.

### 6. The Look panel

`LookPopover.tsx` floats the controls over the app; `LookControls` is the same set in Settings → Appearance.
A slider previews at once and saves when it rests. The tab strip's **Görünüm** button opens the panel
(ADR 0045, amendment of 2026-12-15).

## Consequences

- **Amends ADR 0043 §1 and §2** ("no glass", "opaque neutral sheets") for the dark theme, and the "No
  `backdrop-filter`" line of `docs/design-line.md`. ADR 0043's type, motion, layout and characters stand.
  The time-of-day lighting and the light on sheet edges stay gone.
- `apps/desktop/src/styles/look.css` is the last layer: it re-points the design line's tokens (`--page`,
  `--side`, `--raised`, `--hover`, `--line`, `--edge`, `--text`… `--live`, `--attention`, `--done`,
  `--error`, `--signal`) to the prototype's values. Pages need no change of their own.
- A user's own accent wins over the palette's; "Auto" takes the palette's.
- The sidebar choice opens or collapses today's sidebar (rail = collapsed, none = no room at all until
  Ctrl+B); the new shell gives it the prototype's rail and chats list.
- The prototype's other parts (one chat per tab with state marks, the right panel, Home's live cards, the
  per-turn thread with durations, the composer's chips and popovers, faces that blink) are separate changes.

## Amendment (2026-12-17): Crisp is the default, the rail is the owner's, the intro is gone

After living with the glass the owner found it too much: the palettes looked good in the picker and tiring
in use, and the start screen's animated fang V read as decoration. He swiped through twelve product sites
(screenshots kept out of git). He liked Linear, Raycast, Warp, Superhuman, Arc, Conductor, Notion and
Cursor, and disliked Things, Zed, Granola and Claude. The liked set shares one pattern: crisp, product UI
first, near-monochrome dark surfaces split by hairlines, high-contrast type, colour kept for state. The
disliked set is soft, warm, beige or playful-light.

### 1. Crisp, in both themes

`Look.crisp` (protocol 116, a new optional field that reads as `true` when missing) turns on **Crisp**: solid
neutral panes on a near-black ground in the dark theme and on a near-white one in the light theme, panes
told apart by hairlines, one restrained indigo accent, the state colours only for live, waiting, done and
error, no wallpaper and never a `backdrop-filter`, whatever the glass, blur and wallpaper values say. Its
values are in `docs/design-line.md` ("Crisp, the default"). Looks saved before it read as Crisp, so the
owner sees it without changing anything.

- The Look panel lists Crisp first, then the six glass palettes. Picking a glass palette turns Crisp off; the
  glass, blur and wallpaper controls show only then, and only in the dark theme. Appearance's light colours
  list Crisp first too; picking a light palette turns Crisp off.
- One switch covers both themes: Crisp is one look with a dark and a light face, as in the products it
  follows.
- `DEFAULT_LOOK` is now solid and still (glass 1, blur 0, wallpaper off), so a glass palette picked fresh
  starts solid and the sliders bring the glass back. §3's default of 30 px blur no longer applies.
- An older app (protocol 113 to 115) drops `crisp` and `places` as unknown fields and draws its own palette
  from the same look, so no message breaks; `MIN_CLIENT_PROTOCOL` stays.
- Type: Geist throughout. The greeting moves from a serif to Geist 600; titles track a little tighter.
  Sizes and spacing stay.

### 2. The rail's places are a choice

`Look.places` (protocol 116, optional) records the places the owner turned on or off the rail by id; a place
not listed keeps its default. The defaults: Home, Crew, Boxes, Jira, GitHub, Usage and Notes on, Field, Mail
accounts, Memory and Designs off (`apps/desktop/src/railPlaces.ts`). Settings › Appearance › Places in the
rail switches them. A place off the rail still opens from Ctrl+K and from links. This amends ADR 0045's rail.

### 3. The character pictures are gone

`AsciiIntro.tsx` (the fang V settling out of noise, the fog over the start screen and the pictures on empty
pages) and `asciiArt.ts` are removed with their styles and their learn note. The start screen keeps the
greeting and the composer, still; the splash shows the wordmark and the connection on a flat ground. This
amends ADR 0030's "characters as weather" for these pictures; the working wave and the ramp stay.
