# How does the app speak Turkish?

Appearance › Language switches Vidar's own text between English and Turkish. The choice is one of your
preferences (`Preferences.language` in `packages/protocol/src/preferences.ts`), so it follows you to every
window and device, like the theme.

**English is the key.** The code writes its text in English inside `t`: `t("New chat")`
(`apps/desktop/src/i18n.tsx`). `t` looks the English up in the current language's catalog and gives back
the translation, or the English when the catalog has none, so a missing line never leaves a blank.
Values go in by name: `t("Revision {n}", { n })`. Counts pick between two texts:
`plural(count, "{count} file", "{count} files")`. Text written down ahead of time, such as a table of
labels, is marked with `msg("…")` where it is defined and translated with `t` where it is shown.

**The catalog.** Turkish lives in `apps/desktop/src/i18n/tr/`, one file per area of the app (sidebar and
places, conversation, CAD, settings, field, devices…), merged in `tr.ts`. `i18n/TRANSLATING.md` holds the
rules and the Turkish word for each Vidar term, so "run" is always "çalıştırma" and "incident" always
"arıza". These files are the only Turkish in the repository.

**Keeping it whole.** `apps/desktop/src/i18n.test.ts` reads every source file, collects each literal
inside `t`, `msg` and `plural`, and fails when one has no Turkish line, when a translation lost or renamed
a `{placeholder}`, or when the catalog keeps a line no code uses any more.

**Switching.** The language is plain module state, so formatters and label tables can call `t` too. When
the service's preferences carry a different language, `LanguageScope` in `App.tsx` sets it and remounts
the whole shell under a new key, so every text is read again at once. The last language is also kept in
the browser, so the first paint after a restart is already in it; before any choice it follows the
system's language. Dates and numbers use `locale()` (`tr-TR` or `en-GB`).

**One English text, one meaning.** The English is the key, so two meanings need two English texts. "Board"
is the task board ("Görev panosu"); the ESP or PCB board is "The board" ("Kart"). "Wire" is the PCB pane's
verb ("Bağla"); the device pane's stream is "The wire" ("Hat").

**Searching in either language.** `english(shown)` in `i18n.tsx` turns a text `t` showed back into its
English: the catalog read backwards, plus a small memory of the texts `t` filled in (whose values go back
too, so "Kullanım sayfasını aç" gives "Open Usage"). The Ctrl+K palette matches a command by either, so
"usage" finds the Usage page with the app in Turkish.

**What stays English.** What the service or a model writes (messages, chat titles, error texts from the
service), product names, and SolidCraft's own editor inside the CAD pane, which has its own language
setting.
