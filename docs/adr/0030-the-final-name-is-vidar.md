# The final name is Vidar

The product was built under the codename `cockpit`, and the README promised a final name before the
repository goes public. The roadmap kept "final name" in F8+. The owner chose it ahead of that phase, while
F10b is current, because the name runs through every package, path and stored value, and each phase that
passes under the codename adds more to move.

## 1. The name

- **Vidar**: in Norse myth the silent god who, at Ragnarök, steps on Fenrir's lower jaw with his thick shoe,
  tears the wolf apart and survives into the new world. The product line: "Says nothing. Finishes
  everything." It was picked from niche mythological names over Fenrir, Surtr and Garm; the name is little
  used by other software.
  - *Update, 2026-12-08:* the owner dropped the product line. The README and the repository description now
    say why Vidar exists instead: to learn how AI agents work and to automate the owner's own workflows.
- In prose and the UI it is **Vidar**; in code, paths, keys and ids it is **vidar**. The brand (mark,
  wordmark, colors) is in `docs/brand/`.
- ADRs and spike notes before this one keep `cockpit`: they record what was decided at the time.

## 2. What changed

Everything that carried the codename, in one commit (packages and every client move together, as
`packages/protocol` requires):

| Before | After |
| --- | --- |
| `@cockpit/*` workspace packages | `@vidar/*` |
| engine id and ledger source `cockpit` | `vidar` (protocol 61) |
| `COCKPIT_*` environment variables | `VIDAR_*` |
| data folder `%LOCALAPPDATA%\cockpit` (`~/.local/share/cockpit`), `cockpit.db` | `…\vidar`, `vidar.db` |
| credential store service `cockpit` | `vidar` |
| `.cockpit/agents`, `.cockpit/skills` | `.vidar/agents`, `.vidar/skills` |
| remote-access cookie `cockpit_device` | `vidar_device` |
| sign-in launcher `cockpit-service.vbs` | `vidar-service.vbs` |
| Tauri identifier `dev.emirfs.cockpit`, crate `cockpit_desktop_lib` | `dev.emirfs.vidar`, `vidar_desktop_lib` |
| UI settings `cockpit.*` in localStorage | `vidar.*` |

## 3. Nothing the user made is lost

The rename moves or reads what exists instead of starting over. Each step runs on its own, once, and never
deletes data it has not first put in its new place.

- **Data folder and database** (`prepareDataDir`, `apps/service/src/paths.ts`): on start, while the new
  folder holds no `vidar.db`, everything in the old folder moves into it entry by entry; the new folder may
  exist already, because the desktop installer puts the app in the same per-user folder. The old installer's
  `cockpit-desktop.exe` and `uninstall.exe` stay behind so the old app can still be uninstalled. The
  database moves first; if it cannot, the service keeps the old folder and says so. `cockpit.db` and its
  `-wal`/`-shm` files become `vidar.db`.
- **Settings**: every `VIDAR_*` variable falls back to its `COCKPIT_*` name (`setting`).
- **Secrets** (`migratingSecretStore`, `packages/llm/src/secrets.ts`): a secret found only under the old
  service is written under `vidar` on first read, then removed from the old one; a delete clears both.
- **Stored ids** (schema 45): `runs.engine` and `usage.source` become `vidar`, and `"engine":"cockpit"` and
  `"mode":"cockpit"` become `vidar` inside tasks, schedules and their fires, UI state, inbox items, gateway
  settings and bots.
- **Agent profiles and skills**: `.cockpit/agents` is still read (a profile in `.vidar/agents` wins by name)
  and never written; `.cockpit/skills` is still a skill root. A bot's own `.cockpit/skills` folder is
  renamed the first time it is read.
- **Paired devices**: the old cookie is accepted until it expires; the next pairing sets the new one.
- **Sign-in launcher**: the desktop shell starts the service through either launcher; `install` replaces the
  old one and `uninstall` removes both.
- **Desktop app storage**: before any window opens the shell renames the WebView's folder
  `%LOCALAPPDATA%\dev.emirfs.cockpit` to `dev.emirfs.vidar` (Windows), and the UI copies each `cockpit.*`
  setting to its `vidar.*` key when that is empty (`legacyStorage.ts`).

## 4. The app wears the brand

Added after the rename, on the owner's review of the app:

- **Colours** (schema 46, `BRAND_PALETTE_MIGRATION`): every saved appearance moved once to the Bone palette
  with its own accent; another palette can still be picked. Bone is black glass: the colour field behind the
  frosted sheets is lit in bone, steel and ash (warmer in the morning and evening, colder at night,
  `daylight.ts`), a sheet's edge catches the pointer (`glassLight.ts`), primary buttons are bone on night,
  and the violet the glass styles used is gone. Cinzel, the wordmark's face, sets the greeting and page titles.
- **The wordmark is a state**: it sinks into fog while the service is out of reach and its V breathes while
  an agent works (`LiveWordmark`); a splash shows the mark decoding until the service first answers.
- **The start screen starts a chat**, with an optional folder. Vidar's agent runs, Claude Code and omp are
  no longer chosen there: they are started from tasks, schedules and the New run dialog. A run's New chat
  button opens a chat in the run's folder.
- **Characters as weather**: the start screen's mark (`AsciiIntro`), a field of fog over the rest of the
  screen (`AsciiField`), faint fog in every composer that answers typing, sending and work
  (`ComposerAscii`), pictures on empty
  pages (`AsciiScene`) and working marks that climb the character ramp, all on `asciiArt.ts`.
- **The status bar** says only what needs a look: the connection (version in its tooltip), runs while some
  work or wait, spend, quotas, the widget and the command palette's key.

## 4. What it costs

- A second computer joined as a worker must be updated with the main one: protocol 61 refuses 60.
- Exported layout and preference files from before keep working only where their content does not name the
  old engine id.
- The fallbacks stay until no install from before the rename is left; removing them is a later decision.
- Turkish product text bends the name by vowel harmony (Vidar'ın, Vidar'a); `TRANSLATING.md` covers it.
- The weather costs the graphics card. On a weak card (2026-12-09) the app kept it near full load while an
  agent worked, so work paints 14 frames a second instead of the display's rate, off-screen pictures stop,
  the glass blurs less and the composer is not blurred, and streaming replies no longer decode letter by
  letter (`useDecodingText` re-rendered the reply every 45 ms).
