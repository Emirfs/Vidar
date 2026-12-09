# How does the black glass catch the light?

In the Bone palette Vidar looks like black glass: dark frosted sheets (panes, the message box) over a night
that is lit from a few sides. Everything here is in `apps/desktop/src/styles.css` (the last sections, under
"Vidar") plus three small scripts.

## The field behind the glass

The body is painted with three soft radial lights (`--glass-a`, `--glass-b`, `--glass-c`) on an almost black
base. Every sheet is translucent and blurs what is behind it (`backdrop-filter`), so the lights show through
as a faint sheen. In Bone the lights are the brand's own tones: bone at the top left, a cold steel at the
bottom right, warm ash in the middle. Without lights there would be nothing to blur, and the glass would look
like flat black, which is why the field is never switched off.

## By the time of day

`daylight.ts` puts `data-daypart` on the page root: `morning` (5–12), `day` (12–18), `evening` (18–24) or
`night` (0–5), the same cuts the greeting uses, checked every ten minutes. The stylesheet changes only the
three lights: a little warmer in the morning and the evening, colder and dimmer at night.

## The edge that catches the pointer

`glassLight.ts` listens to the pointer once for the whole window and, at most once a frame, finds the sheet
under it (`.pane` or `.chat-composer`). It writes the pointer's place on that sheet into `--light-x` and
`--light-y` and turns `--light` on. The sheet's `::after` is a radial light at that place, masked so only its
1-pixel border shows (two masks, the padding box minus the content box). So the edge brightens where the
pointer is and fades when it leaves. Touch does not light it.

## The wordmark says how Vidar is

`LiveWordmark` (`App.tsx`) wraps the VIDAR wordmark with the connection's state and whether any run or chat is
working. While the service is out of reach the whole wordmark sinks into fog (faded and slightly blurred);
while an agent works, the V breathes. Reduced motion keeps it still.

## Vidar's own letters

The greeting on the start screen and the page titles use Cinzel (`--font-brand`, the font of the wordmark,
from `@fontsource-variable/cinzel`, bundled with the app). Every page's title takes it, from the Inbox to a
settings page; the other palettes set every page title in Geist, like the rest of the app. Cinzel draws lowercase as small capitals, so those
titles run a size smaller with a little air between letters. What the user writes, like a note's title, keeps
the reading serif.
