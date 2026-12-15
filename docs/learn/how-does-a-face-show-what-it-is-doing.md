# How does a face show what it is doing?

Every bot, box and chat in the app can wear a face: a small tile in its own colour with two eyes
(`Face` in `apps/desktop/src/Face.tsx`, styled in `apps/desktop/src/styles/faces.css`). The face is not a
picture. It is a `<span class="face">` with a `data-mood` and a `data-size`, holding
`<span class="face-eyes"><i/><i/></span>` and, for some moods, a corner dot. CSS does the rest.

## The mood

`Mood` has six values. Each one moves the eyes:

| Mood | When | Eyes | Dot |
| --- | --- | --- | --- |
| `busy` | it works (a turn, a tool) | aside, glancing slowly left and right (`face-glance`) | live blue |
| `waiting` | it waits for you (a question, an approval) | up, toward the question | amber |
| `awake` | on and idle | straight ahead | none |
| `asleep` | turned off or paused | short lines, the tile a little faded | grey |
| `offline` | its box is silent | the same lines | grey |
| `happy` | the work just finished | arcs, with two small hops (`face-hop`) | none |

A bot's mood comes from its state (`moodOf`), a box's from `boxState`. A chat's or a run's comes from
`chatFace(item, workspace)`: a question or an approval makes it `waiting`, a working turn `busy`; at rest
it shows the sleep of whoever is behind it (a bot turned off, an offline box), else `awake`. The same
function picks the colour: a bot's chat wears the bot's hue (`botHue`), a box's chat the box's
(`deviceHue`), any other chat or run the plain grey.

## The happy face

Nobody sends "happy". `Face` asks `useJustFinished(mood)`: an effect remembers the mood of the last
render, and when it went from `busy` to `awake` or `asleep` (`finishedWork`), the hook returns true for
`HAPPY_MS` (4 seconds). Any other change ends it at once, so a face that starts working again does not
keep smiling. Work that ends waiting for you or offline is not a finish.

## The blink

Every eye blinks with `face-blink`, an animation of `--bl` seconds that closes the eye for a moment near
its end, started `--bd` seconds early. `blinkBeat(seed)` hashes a stable id into those two values: a
period between 4.2 and 7.3 seconds and an offset of up to 5 seconds. Faces in a row therefore never blink
together, and the same face keeps its beat between renders. Callers pass the bot's, box's or chat's id as
`seed`; without one the face uses its own React id.

## Sizes

`--s` is the tile's side: `xs` 18px (rows), `small` 22px, `medium` 32px, `large` 44px. The corner radius,
the gap between the eyes and the moves of `busy`, `waiting` and `happy` are fractions of `--s`, so every
size moves the same way.

## Less motion

Under `prefers-reduced-motion: reduce` no face blinks, glances or hops. The eyes still sit where the mood
puts them, so the mood is still readable.
