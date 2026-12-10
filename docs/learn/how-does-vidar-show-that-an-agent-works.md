# How does Vidar show that an agent works?

With one sign, everywhere (ADR 0043): the **working wave**. Before, a chat's status breathed, a thinking
card had a pulsing ring, the wordmark glowed, the device avatars beat and the CAD steps pulsed, each at
its own pace. Now they all move the same way. This note shows where the sign comes from.

## 1. The wave beside a working turn
`TurnStatus` in `apps/desktop/src/RunView.tsx` is the line above the composer: "Working… 31 s". While
the turn works it starts with `WorkingWave` from `ui.tsx`, six characters, `. : - = + *`. Each is its
own `span` with an `animation-delay` of `i × 0.12 s`, all running the `vidar-wave` keyframes in
`styles.css`: the character rises 1.5 px and goes from faint to full, then back, every 1.2 s. The delays
make the brightness travel along the ramp like a wave.

## 2. One star for a row or a tab
`StatusMark` (`ui.tsx`) is the small mark on a conversation row, a tab or a tool row. For `working` and
`starting` the CSS draws it as a single `*` (a `::before` with `content: "*"`) in the live colour, moving
with the same `vidar-wave`. Waiting for you is a still amber dot; done and failed are still too: only
work moves.

## 3. Everything else that said "working"
Agent cards, the follow cards, the UI preview's agent and dev-server dots, the camera's recording dot,
the device avatars, the plan cells of a device and Jira's sync icon kept their shapes, but a rule near
the end of `styles.css` gives them all `vidar-wave` at 1.2 s. A board's message beat fades once
(`vidar-fade`) instead of growing a shadow.

## 4. Cheap to draw
`vidar-wave` changes only `opacity` and `transform`. The browser hands those to the compositor, so a
working agent costs no repaint, which matters on a weak graphics card at 100 Hz.

## 5. When motion is off
Under `prefers-reduced-motion: reduce` every one of these animations is `none`: the characters stand
still, the star stays, and the words ("Working…", the time) still say it.
