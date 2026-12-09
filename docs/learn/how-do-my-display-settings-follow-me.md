# How do my display settings follow me?

The service stores them as your preferences, separately for each user, and sends them in every `state`. Any window or phone you sign in from looks the same.

## What can be set

`packages/protocol/src/preferences.ts` defines a fixed set of choices:

- theme: system, light or dark;
- text size: 85% to 150%;
- density: comfortable or compact;
- reading width: about 62, 72 or 92 characters;
- one of six accent colours;
- a text font and a code font;
- keys for 14 commands.

There is no free-form CSS and nothing runs as script. An imported file must pass the same schema, so it can only choose from these values. A shortcut must include Ctrl, Alt or ⌘, so an override can never take an ordinary typing key. Shift is not enough on its own.

## How they reach the screen

`preferences_set` saves the whole object for the user who sends it. Viewers can save their own too (`apps/service/src/team.ts`). The service keeps the object in `ui_state` under `preferences:<user>`.

`apps/desktop/src/preferences.ts` writes the choices to `<html>` as data attributes (`data-theme`, `data-accent`, `data-density`, `data-measure`, `data-ui-font`, `data-code-font`) and sets `--text-scale`. `styles.css` maps each attribute to tokens:

- every font size is multiplied by `--text-scale`, but small text (`--fs-small`, and `.mono` inside it) never goes under 12px;
- `--thread-width` and `--reading-measure` set the width of conversations and documents;
- the accent replaces `--signal`. All twelve light and dark accent values were checked at 4.5:1 or better against both surfaces.
- the dark theme's red (`--negative`, error text) is lighter than the light theme's so it keeps 4.5:1 on every dark palette, even in a side pane dimmed to 86%.

The last preferences received are also cached in `localStorage`, but only so the first paint before the connection uses the right theme. The service copy is the one that counts.

## Shortcuts

`apps/desktop/src/shortcuts.ts` lists every command that can be rebound, with its default keys. The key handler, command palette, tooltips and Appearance page all read that list.

An override replaces all of a command's default keys. "Go to tab 1–9" stays fixed. While the Appearance page is recording new keys, `shortcutCapture.active` turns off the app's own shortcuts. A combo already used by another command is refused, and the old keys are kept.

## Keeping and moving them

- **Export** downloads the JSON.
- **Import** checks the file against the schema before saving. A bad file changes nothing and the page says why.
- **Reset** asks for confirmation, then saves the defaults.
