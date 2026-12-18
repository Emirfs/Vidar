# Design line

The values behind ADR 0043's opaque sheets, as first set for the dark theme. Since ADR 0046's amendment of
2026-12-17 both themes default to **Crisp** ("Crisp, the default" below), which gives these tokens its own
values; a glass palette ("The glass look" at the end) or a light palette replaces it only when the user picks
one. Every rule in `apps/desktop/src/styles.css` should paint with these tokens, never with a raw colour.
Names are the CSS custom properties to use.

## Tones

| Token | Value | Use |
| --- | --- | --- |
| `--ground` | `#111113` | Behind everything: the sidebar, the tab shelf, the gaps between sheets |
| `--page` | `#18181b` | The sheet a tab shows; the selected tab joins it |
| `--side` | `#161618` | The sidebar and the Git tree, one step quieter than the page |
| `--raised` | `#1d1d21` | Rows that stand out, folded tool calls, cards on the page |
| `--control` | `#202024` | The composer and inputs |
| `--hover` | `#26262b` | Hover, the selected row |
| `--chip` | `#2a2a2f` | Chips and pills on a raised surface |
| `--line` | `#222226` | A hairline where tone is not enough (pane header, the right panel's file rows) |
| `--edge` | `rgb(255 255 255 / 0.05)` | Inset edge of sheets and the composer |

| Token | Value | Use |
| --- | --- | --- |
| `--text` | `#ededf0` | Main text |
| `--text-2` | `#d0d0d6` | List rows, chips |
| `--muted` | `#b2b2bb` | Secondary text |
| `--meta` | `#8d8d96` | Times, counts, labels (4.5:1 on `--page`) |

| Token | Value | Use |
| --- | --- | --- |
| `--live` | `#9cc3e6` | Something works now: the wave, `*`, the sweep, meters |
| `--attention` | `#f0b35a` | Waiting for the owner: badges, the ask card's edge, the approve button |
| `--done` | `#8fd19e` | Done: ✓, added lines, "fits" |
| `--error` | `#f0a0a0` | Errors and removed lines only |

## Type

- `--font`: Geist. Chrome 13.5 px, conversation 14 to 14.5 px with line height 1.7, meta 12.5 px, never under
  12 px. Two weights: 400 and 500.
- `--font-mono`: Geist Mono, for raw bytes and frames, the wire and serial lines, code (Markdown code, code
  editors, diffs, file contents, program output) and the characters; nothing else (ADR 0043, amended
  2026-12-15). Ids, SHAs, paths, file names, versions and columns of numbers use `--font` with
  `font-variant-numeric: tabular-nums` (`.num`).
- `--font-brand`: Cinzel, for the wordmark, and the start screen's greeting (30 px) in the Bone palette only.
  Crisp sets the greeting in Geist 600 (below).
- Sentence case everywhere; labels are words ("Flow", "Changes"), not capitals.

## Shape and size

| What | Value |
| --- | --- |
| Rows, buttons | radius 8 px, sidebar rows 30 px high |
| Folded tool calls, list cards | radius 10 to 12 px |
| The page sheet, the composer | radius 14 px; the selected tab's top corners 10 px and the sheet's top left 0 |
| Chips, main buttons, badges | radius 999 px |
| Tab shelf | 44 px high; pane headers 40 to 46 px |
| Sidebar | 224 px; right panel 470 px, up to 760 px for reading matter (`clamp(470px, 44%, 760px)`) |
| Spacing | the 4 px scale |

## Motion

| Token | Value | Use |
| --- | --- | --- |
| `--ease` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | Everything |
| `--fast` | 120 ms | Hover, press |
| `--base` | 180 ms | Menus, tabs, list changes |
| `--panel` | 240 to 300 ms | Peek |
| enter | 260 ms, `translateY(6px)` and opacity | New messages, cards, tabs |
| done | 320 ms scale pop | A step turning into ✓ |
| wave | 1.2 s per character, 0.12 s apart | Working: `. : - = + *` |
| sweep | 1.6 s, `translateX` | Working: the pane header's bottom edge |

Only `transform` and `opacity` animate. Nothing loops unless something works. `prefers-reduced-motion`
stops all of it. No `backdrop-filter` outside the glass look (ADR 0046), no `box-shadow` or `filter`
animation, no canvas faster than 14 fps.

## Characters

- Ramp: `. : - = + *`.
- Start screen: no picture. The greeting and the composer, still (the fang V intro and its fog were removed on
  2026-12-17, ADR 0046's amendment).
- Working: the wave beside a short label ("Compiling · 31 s"), `*` in `--live` for a working row or tab.
- A device's last hours: one line, `!` for an outage, in `--meta`.
- Composer: a still corner of characters at `#3e3e45`, decoration only and hidden from screen readers.

## Patterns

- **Conversation:** a compact pane header (title, branch chip, model, ⋯); the owner's message in a
  `--hover` bubble at the right; a turn's tool calls folded into one `--raised` row ("3 steps · files and
  the log read"); the answer as plain text; changed files as chips with +/− (a click opens the changes
  beside the chat); the working wave; an ask card with an amber edge and its buttons.
- **Right panel views:** Changes as 36 px file rows in mono with +/− and the open one's diff (removed lines
  in `--error`, added in `--done`, each at 9 % behind), Undo and Commit at the foot; Document with its
  versions as 24 px v1 v2 v3 chips, the chosen one in the accent; Flow as the Flow panel.
- **Peek:** 460 px wide, over the page from the right, `--shadow` only here, closes with Esc or outside.
- **Device card:** name and last heard, the goal, the current step with the wave (or the question in amber),
  the last two wire lines in a dark well, signal, temperature and the last hours.
- **Git:** Fork's layout; lanes in `--live`, a warm orange and a soft pink, HEAD as a ring, branch labels in
  their lane's colour.

## Crisp, the default (ADR 0046, amended 2026-12-17)

Near-monochrome neutral surfaces, panes told apart by hairlines rather than blur or tone, high-contrast text,
one restrained accent, and colour only for state (live, waiting, done, error). No wallpaper and no
`backdrop-filter`, whatever the glass sliders hold. `look.css` sets these under `:root[data-finish="crisp"]`
(light) and `:root[data-finish="crisp"][data-theme="dark"]`; `data-palette` is `crisp` so no palette's own
rules apply.

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--ground` | `#08090a` | `#f6f6f7` | Behind the panes; the rail and the chat list sit on it |
| `--side` | `#08090a` | `#f6f6f7` | The sidebar: the ground itself, its right hairline (`--line`) the only edge |
| `--page` | `#0f1012` | `#ffffff` | Panes |
| `--rise` | `#16171a` | `#ffffff` | A step above the page |
| `--raised` | `rgb(255 255 255 / 0.04)` | `rgb(0 0 0 / 0.035)` | Row tints, folded tool calls |
| `--hover` | `#1c1d21` | `#ececee` | Hover, the owner's bubble |
| `--active` | `rgb(255 255 255 / 0.08)` | `rgb(0 0 0 / 0.06)` | The chosen row or segment |
| `--chip` | `#232429` | `#e9e9ec` | Chips |
| `--well` | `#141518` | `#fafafa` | The composer, wells |
| `--control` | `#2e3036` | `#d4d5d9` | Control borders |
| `--line` | `#1f2024` | `#e6e6e9` | Hairlines: pane heads, the sidebar's edge, the composer and bubble edges |
| `--rule` | `rgb(255 255 255 / 0.06)` | `rgb(0 0 0 / 0.06)` | Row rules inside a page |
| `--edge` | `rgb(255 255 255 / 0.08)` | `rgb(0 0 0 / 0.09)` | Pane edges (inset 1 px) |
| `--float` | `#131417` | `#ffffff` | Menus, pickers, dialogs, with a 1 px edge and a shadow |

| Token | Dark | Light | Contrast on `--page` |
| --- | --- | --- | --- |
| `--text` | `#f4f5f6` | `#111113` | 17.4:1 / 18.9:1 |
| `--text-2` | `#cfd1d6` | `#2c2d31` | 12.5:1 / 13.8:1 |
| `--muted` | `#a2a5ad` | `#5b5d65` | 7.7:1 / 6.6:1 |
| `--meta` | `#7d8089` | `#6c6e76` | 4.8:1 / 5.1:1 |

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--signal` (accent, "Auto") | `#7c8aff` | `#4c57d6` | Focus, selection, the chosen palette tile; a user's own accent wins |
| `--live` | `#7c8aff` | `#4c57d6` | The accent: something works now |
| `--attention` | `#e8a33d` | `#a85b00` | Waiting for the owner |
| `--done` | `#4cc38a` | `#1d7f45` | Done |
| `--error` | `#f16a6f` | `#cf2f37` | Errors and removed lines |

Primary buttons (Send) stay `--text` on `--ground`, as on the design line: the accent is not a fill.

Type and chrome under Crisp: Geist throughout; the start screen's greeting in Geist 600 at 26 px with
`-0.025em` (instead of the system serif at 34 px); page titles `-0.022em`; pane and tab titles `-0.005em`.
Sizes, row heights and spacing are the design line's: the liked references (Linear, Raycast, Conductor) run
the same 13 px chrome and 30 to 32 px rows, so only the tracking tightened. The composer and the owner's
bubble take a 1 px hairline (`--line`, `--edge`) instead of a tone step alone.

## The glass look (ADR 0046)

With a glass palette chosen (`look.crisp` off), in the dark theme `apps/desktop/src/styles/look.css`
re-points the tokens above to the look's values. The user's look preference sets the palette, the glass
(`--look-glass`), the blur (`--look-blur`) and the corners (`--pane-radius`).

| Token | Value | Use |
| --- | --- | --- |
| `--ground` | the palette's ground (Gece `#07080d`) | Under the wallpaper's three lights (`--w1`, `--w2`, `--w3`) |
| `--page` | `rgb(18 19 26 / glass)` | Panes; solid `#121319` at glass 1 |
| `--side` | `rgb(12 13 18 / glass × 0.7)` | The sidebar |
| `--raised` | `rgb(255 255 255 / 0.055)` | Folded rows, the composer, cards |
| `--hover` | `rgb(255 255 255 / 0.08)` | Hover |
| `--chip`, `--active` | `rgb(255 255 255 / 0.12)` | The chosen row or segment |
| `--line` | `rgb(255 255 255 / 0.07)` | Hairlines |
| `--edge` | `rgb(255 255 255 / 0.12)` | Pane edges |
| `--text`, `--text-2`, `--muted`, `--meta` | `#f5f5f7`, `#d6d6dc`, `#a3a3ad`, `#767682` | Text |
| `--live`, `--attention`, `--done`, `--error` | `#7aa7ff`, `#f5c04e`, `#4ade80`, `#f87171` | States |
| `--signal` | the palette's accent (Gece `#6b9bff`) unless the user chose an accent | Send, focus, the owner's bubble |

| Palette | w1 | w2 | w3 | Ground | Accent |
| --- | --- | --- | --- | --- | --- |
| Gece (night) | `#1b2a5e` | `#3b1f5c` | `#0c3b4a` | `#07080d` | `#6b9bff` |
| Aurora | `#0d4f4c` | `#2e2a72` | `#123a66` | `#060a0d` | `#4fd1c5` |
| Gün batımı (sunset) | `#6a2338` | `#7a3e12` | `#2a1f4f` | `#0c0708` | `#ff9f6b` |
| Orman (forest) | `#123b2a` | `#3a4a14` | `#0f2d3a` | `#060a08` | `#6fd49a` |
| Lavanta (lavender) | `#3a1f6b` | `#5b1f4f` | `#1b2550` | `#09070d` | `#b49cff` |
| Grafit (graphite) | `#26262c` | `#1d1d22` | `#2c2c33` | `#0a0a0b` | `#e4e4e7` |

- Panes: `backdrop-filter: blur(--look-blur) saturate(1.5)`, an inset `--edge` and a soft drop shadow. Blur 0
  or glass 1 drops the filter altogether. A glass palette picked fresh starts solid (glass 1, blur 0,
  wallpaper off, the defaults since Crisp); the sliders bring the glass back.
- The owner's bubble: the accent at 16 % over `--raised`, a 28 % accent edge, corners 14 14 4 14.
- Spine: a 1.5 px `--edge` line 7 px from the left, 10 px dots; the owner's dot 18 px in the accent, his card
  with a 3 px accent left edge.
- Console: Geist Mono at 0.93 em, the owner's lines prefixed `❯` in the accent.
- Roomy density: conversation at 15.5 px, 34 px between turns, 36 px sidebar rows.
