# How does the glass look reach every page?

The look (ADR 0046) is one preference, `Preferences.look` in `packages/protocol/src/preferences.ts`: a
palette, how solid the glass is, the blur, the wallpaper, the chat layout, the thinking display, the sidebar
and the corners. The service keeps it per user like every other preference. No page knows about it.

**From the preference to `<html>`.** `usePreferences` (`apps/desktop/src/preferences.ts`) calls
`applyPreferences` whenever the preferences or the theme change, and that calls `applyLook`
(`apps/desktop/src/look.ts`). `applyLook` writes:

- data attributes: `data-look="night"` (only in the dark theme), `data-wallpaper`, `data-glass="solid"`
  when glass is 1, `data-blur="off"` when blur is 0, `data-chat-style`, `data-thinking`, `data-sidebar-mode`;
- CSS variables: the palette's colours from `LOOK_COLOURS` (`--w1`…`--w3`, `--look-ground`,
  `--look-accent`, `--look-ink`), `--look-glass`, `--look-blur` and `--pane-radius`.

**From `<html>` to every page.** `apps/desktop/src/styles/look.css` is imported right after `styles.css`
(`main.tsx`), so it is the last layer. Under `:root[data-look][data-theme="dark"]` it re-points the design
line's tokens: `--page` becomes `rgb(18 19 26 / var(--look-glass))`, `--side`, `--raised`, `--hover`,
`--line`, `--edge`, the text greys and the state colours take the prototype's values, and `--signal` takes
the palette's accent when the accent preference is "Auto". Every page already paints with those tokens, so
the board, Git, settings and the conversation all turn to glass without a rule of their own. The same file
paints the wallpaper on `body`, gives `.pane` its `backdrop-filter` (only while `data-blur="on"` and the glass
is not solid) and makes the tab bar and status bar clear.

**Crisp, the default.** `look.crisp` (on unless the owner picks a glass palette) wins over all of that:
`applyLook` sets `data-finish="crisp"`, leaves `data-look` off, and writes `data-wallpaper="off"`,
`data-glass="solid"` and `data-blur="off"` whatever the sliders hold; `applyPreferences` sets
`data-palette="crisp"` so no light palette's own rules apply either. `look.css` then gives the design line's
tokens Crisp's values in each theme (`:root[data-finish="crisp"]` and its `[data-theme="dark"]` twin), and
every rule that adds a `backdrop-filter` keys on `data-look` or `data-blur="on"`, so Crisp never blurs.

**Why blur 0 is not `blur(0px)`.** Any `backdrop-filter`, even of zero, makes the browser read back and
composite what is under the pane on every frame something changes there. On a weak graphics card that was
the cost ADR 0043 removed. So blur 0 sets `data-blur="off"` and the rule that adds the filter no longer
matches at all.

**Chat layouts are only CSS.** `data-chat-style="spine"` draws a line and a dot on every
`.chat-thread > li` and turns the owner's bubble into a card with an accent edge; `console` sets the thread
in Geist Mono and puts `❯` before the owner's lines; the owner's message is `.turn-user`, an agent turn
`.turn-agent`. Thinking is the one mode not in CSS: `useThinkingMode` (`Turns.tsx`) reads `data-thinking` and
drops the thinking folds (hidden) or starts them open (open).

**The controls.** `LookControls` (`LookPopover.tsx`) saves with `preferences_set`. A slider calls
`applyLook` at once for a live preview and saves 250 ms after it stops, so dragging does not send a request
per pixel; the draft is dropped when the service's copy changes. `LookPopover` floats the same controls over
the app (the tab strip's Look button), and Settings → Appearance shows them inline.
