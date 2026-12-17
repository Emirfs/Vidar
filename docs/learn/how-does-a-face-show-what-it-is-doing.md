# How does a face show what it is doing?

Every bot, box and chat in the app can wear a face: a small soft dome in its own muted colour with two
dark eyes (`Face` in `apps/desktop/src/Face.tsx`, styled in `apps/desktop/src/styles/faces.css`). The face
is one inline SVG in a `<span class="face">` with a `data-mood` and a `data-size`, and for most moods a
badge in its bottom-right corner. React draws the eyes and the mouth for the mood; CSS colours and moves
them. Nothing ever leaves the face's square, so it sits in a row like any avatar.

## The mood

`Mood` has seven values. The eyes carry each one; the badge and, from medium size on, the mouth back
them up:

| Mood | When | Eyes | Mouth (medium and up) | Badge | Motion |
| --- | --- | --- | --- | --- | --- |
| `busy` | it works (a turn, a tool) | narrowed, looking down at the work | none | live | a slow, small squish |
| `waiting` | it waits for you (a question, an approval) | wide, looking up | a small "o" | amber | the dome lifts a little |
| `awake` | on and idle | open ovals | none | none | a slower blink |
| `asleep` | turned off or paused | closed (∪) | none | none | a slow breath, the face dimmed |
| `offline` | its box is silent | flat lines, the dome grey | none | a hollow ring | still, faded |
| `happy` | the work just finished | arcs (^ ^) | an open smile | green | one hop |
| `failed` | its run failed | crosses | a wobbly line | red | still, a little slumped |

A bot's mood comes from its state (`moodOf`), a box's from `boxState`. A chat's or a run's comes from
`chatFace(item, workspace)`: a question or an approval makes it `waiting`, a working turn `busy`, a failed
run `failed`; at rest it shows the sleep of whoever is behind it (a bot turned off, an offline box), else
`awake`. The same function picks the colour: a bot's chat wears the bot's hue (`botHue`), a box's chat the
box's (`deviceHue`), any other chat or run the plain grey.

## The happy face

Nobody sends "happy". `Face` asks `useJustFinished(mood)`: an effect remembers the mood of the last
render, and when it went from `busy` to `awake` or `asleep` (`finishedWork`), the hook returns true for
`HAPPY_MS` (4 seconds). Any other change ends it at once, so a face that starts working again does not
keep smiling. Work that ends waiting for you or offline is not a finish.

## The seed: blink and antenna

Open eyes blink with `face-blink`, an animation of `--bl` seconds that closes them for a moment near its
end, started `--bd` seconds early. `blinkBeat(seed)` hashes a stable id into those two values: a period
between 4.2 and 7.3 seconds and an offset of up to 5 seconds. Faces in a row therefore never blink
together, and the same face keeps its beat between renders. A face with a colour is a teammate (a bot or
a box) and wears a small antenna on top at every size; it replaced the 🤖 and 📟 that bot and box chats
used to carry in their titles (migration 66 took those off). The same hash picks the antenna's tip (a dot,
a ring or a leaf), so two bots of one colour still look apart. The plain grey face, a chat or a run with
no teammate behind it, has no antenna. Callers pass the bot's, box's or chat's id as `seed`; without one
the face uses its own React id.

## Sizes

`--s` is the face's side: `xs` 18px (rows), `small` 22px, `medium` 32px, `large` 44px; a page may set
its own `--s` (the Crew map does). Everything inside is drawn in a 32-unit box, so every size scales the
same way. Below medium the face drops the mouth and the eyes' small highlight and draws the antenna a
little bolder; its box closes in on the dome so the dome fills the face (a teammate's a little taller, to
keep the antenna, so both domes come out about as wide). The eyes and the badge carry the mood there.

## Less motion

Under `prefers-reduced-motion: reduce` no face blinks, breathes, lifts or hops. The eyes and the dome
still sit where the mood puts them, so the mood is still readable.
