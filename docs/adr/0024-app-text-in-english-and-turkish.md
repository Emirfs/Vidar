# App text in English and Turkish

The owner wants cockpit in Turkish. The repository is English only (AGENTS.md), and the desktop app had
its text written straight into the components, about 80 files of it.

## 1. English is the key, catalogs hold the rest

- Code keeps writing English, wrapped in `t("…")` (`apps/desktop/src/i18n.tsx`); the English text is the
  lookup key. No id names to invent and keep in step, and a component still reads as the screen does.
- Each other language is a catalog from English to its text. Turkish is split per area of the app
  (`apps/desktop/src/i18n/tr/*.ts`) so parallel work does not collide in one file.
- A missing line shows the English. Nothing goes blank while a catalog lags behind.
- Placeholders are named (`{count}`), so a translation may move them. Counts use `plural` with two texts;
  English and Turkish need no more forms.
- No i18n library: two languages, one function, a test. ICU messages, lazy-loaded catalogs and gender
  forms are not needed yet.

## 2. A test keeps the catalog honest

`apps/desktop/src/i18n.test.ts` collects every literal inside `t`, `msg` and `plural` from the source and
fails when one has no Turkish line, when a translation changed the placeholders, or when a line is no longer
used. So text marked for translation must be a plain literal; text defined ahead of rendering is marked
with `msg` and translated with `t` where it is shown.

## 3. The language is a preference

`Preferences.language` (`en` or `tr`) is kept by the service with the user's other preferences (protocol
51), so it follows the user to every window and device. The desktop app also keeps the last one in the
browser for the first paint, and with no choice at all follows the system's language. A change remounts
the shell, which is simpler than threading a context through every formatter and label table.

## 4. What is not translated

- Text the service or a model writes (messages, chat titles, error texts in acks), and what users type.
- Product names, and SolidCraft's own editor, which has its own language setting.
- The repository's code, comments and docs. The catalogs in `apps/desktop/src/i18n/` are the one place
  Turkish appears; AGENTS.md says so.

## Consequences

- New UI text is written as `t("…")` and needs its Turkish line in the same change, or the test fails.
- Translating the service's own messages, or replying in the user's language, would be a later decision;
  agents already answer in the language they are written to.
