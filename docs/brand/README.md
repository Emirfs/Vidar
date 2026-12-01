# Vidar brand

Vidar is the final name that replaces the codename `cockpit`. In Norse myth Vidar is the silent god: at
Ragnarök he steps on Fenrir's lower jaw with his thick shoe, tears the wolf's jaws apart and survives into
the new world. The product line that goes with it: **Says nothing. Finishes everything.**

## Mark: the fang V

The mark is a Cinzel-style V. Its thin right stroke and the two top serifs follow the typeface; the thick
left stroke is a curved wolf's fang. Read quickly it is a letter, read slowly it is Fenrir's tooth.

| File | Use |
| --- | --- |
| `vidar-mark.svg` | Mark in ink on light backgrounds |
| `vidar-mark-bone.svg` | Mark in bone on dark backgrounds |
| `vidar-icon.svg` | App icon source, 1024 × 1024, bone mark on a dark rounded tile |
| `vidar-wordmark.svg` | Wordmark in ink on light backgrounds |
| `vidar-wordmark-bone.svg` | Wordmark in bone on dark backgrounds |

The mark is drawn in a 100-unit box: `y = 0` is the top of the serifs, `y = 100` is the vertex.

## Wordmark

The wordmark is `VIDAR` in Cinzel 600, uppercase, tracking `0.3em`, with the V replaced by the mark.

- The mark is exactly as tall as Cinzel's cap height (`0.70em`) and its vertex sits on the baseline.
- The gap after the mark equals the tracking (`0.3em`).
- Smallest size: 11 px for the wordmark, 16 px for the icon.

In the wordmark files `IDAR` is outlined from Cinzel 600 (SIL Open Font License), so they render the same
everywhere without the font installed. The outlines use the glyphs' advance widths without kerning; with
the wide tracking the difference from live text is under 1% of the cap height.

## Colors

| Token | Hex | Use |
| --- | --- | --- |
| Night | `#050505` | Page background |
| Surface | `#171716` | Panels, icon tile |
| Bone | `#f2efe8` | Mark, wordmark, main text on dark |
| Ash | `#b7b2a8` | Secondary text, the tagline |
| Ink | `#0a0a09` | Mark and wordmark on light backgrounds |

The palette is black and bone only. Color in the product comes from state (approvals, errors, running work),
not from the brand.

## Don'ts

- Don't set the wordmark in another typeface or with a regular V.
- Don't stretch, outline or rotate the mark, or add effects to it.
- Don't put the mark on a busy image without a solid tile behind it.
