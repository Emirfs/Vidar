# How does the new chat's picture move?

A new conversation opens with Vidar's fang V drawn in characters above the greeting. It is not an image: it
is a grid of letters and symbols painted on a `<canvas>` (`apps/desktop/src/AsciiIntro.tsx`), so it takes the
theme's text colour and needs no picture file. The same kind of grid fills the rest of the start screen and
sits faintly inside every message box; all three share `asciiArt.ts`.

## From shape to characters

1. The mark's four paths (`VIDAR_MARK_PATHS` in `icons.tsx`, the same ones the logo uses) are filled white on
   a hidden canvas the size of the grid, with a faint halo around them.
2. Each cell (6 × 9 pixels) gets the average brightness of its pixels: its **coverage**, 0 to 1.
3. Coverage picks a character from a ramp that runs from empty to full: ` .'`^,:;-~+=*ox#%@`. Dense
   characters where the mark is solid, light ones in the halo.

## What moves

- **Settling.** For the first 1.3 seconds a cell far from the middle still shows a random symbol, and nothing
  at all if it is farther still. The ring of finished cells grows outwards until the whole mark stands.
- **Fog.** Every frame, smooth noise that slides slowly to the right adds light characters around the mark,
  thicker towards the bottom. That is why the picture keeps breathing after it settles.
- **Flicker and sparks.** The mark's densest cells shift by a step now and then, and a few edge cells light up
  in the signal colour for half a second.

After settling it paints ten frames a second, skips frames while the window is hidden, and stops when the
page closes. With reduced motion asked for in the system, it paints the settled picture once and stays
still. The canvas is hidden from screen readers: the greeting under it says what matters.

## The field around it

`AsciiField` covers the whole start screen behind the greeting, with wider cells (8 × 13). Each cell asks
two layers of the same fog how thick the air is there, and multiplies that by a weight: zero around the
middle, where the greeting and the message box are, rising towards the edges and along the bottom like a
horizon. So the middle stays clear to read and the empty space around it is not empty. Where the pointer
moves, cells brighten for a moment. It settles from the edges inwards and then paints twelve frames a
second.

## The message box

`ComposerAscii` (`apps/desktop/src/ComposerAscii.tsx`) draws fog in the box itself, under its text and
buttons (the box is its own stacking context and the canvas sits at `z-index: -1`). At rest the fog keeps
to the bottom and the right edge, never under what you type. It answers three things:

- **Typing**: each new character starts a ring at about where the caret is, which spreads and fades within
  a second.
- **Sending**: a band of decoding symbols sweeps once across the box, left to right.
- **Working**: while the agent's turn runs, a soft light walks back and forth along the bottom.

It paints eight frames a second at rest and at the display's rate only while a ring, a sweep or work is
moving. Focus makes it a little clearer.

## The shared part

`useAsciiCanvas` (`asciiArt.ts`) keeps a canvas the size of its parent (watching it with a
`ResizeObserver`), sharp on high-density screens, and paints on a frame budget: fast while something
settles or moves, slow at rest, not at all while the window is hidden. With reduced motion it paints once.
