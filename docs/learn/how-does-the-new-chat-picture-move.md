# How does the new chat's picture move?

A new conversation opens with Vidar's fang V drawn in characters above the greeting. It is not an image: it
is a grid of letters and symbols painted on a `<canvas>` (`apps/desktop/src/AsciiIntro.tsx`), so it takes the
theme's text colour and needs no picture file.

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
