# Releases on GitHub and an app that updates itself

Until now there were no releases. After each merged pull request the owner double-clicked an "Update Vidar"
shortcut on the desktop. It ran a script kept outside the repository, which:

1. fast-forwarded the main checkout to `origin/main`;
2. built the NSIS installer on the owner's computer (several minutes);
3. installed it silently;
4. restarted the service.

The installer holds only the desktop shell and its UI. The service is not in it: the sign-in launcher
(`vidar-service.vbs`, `bun run service:autostart install`) starts `bun apps/service/src/main.ts` from the
owner's git checkout. So the app and the service are updated by different means. When a pull request bumps
`PROTOCOL_VERSION` and only one side moves, the app's `hello` is refused ("Service speaks protocol vN"), and
the owner sees an app that does not open.

The owner asked, on 2026-12-10:

- releases cut on GitHub;
- merged commits grouped into releases;
- the app pulling its update from them, with no rebuild by hand.

## Decision

### 1. Commits are Conventional Commits, and release-please groups them

- Pull requests are squash-merged, so a pull request's title becomes its commit on `main`. The title follows
  [Conventional Commits](https://www.conventionalcommits.org/): `feat: …`, `fix(devices): …`, `docs: …`.
- `pr-title.yml` checks the title. It also refuses a title without `!` on a pull request that changes
  `PROTOCOL_VERSION`.
- On every push to `main`, release-please (`release.yml`, `release-please-config.json`) keeps one release
  pull request up to date ("chore: release 0.2.0"). It holds:
  - the next version, written to `apps/desktop/package.json`, `apps/service/package.json`, `Cargo.toml`,
    `Cargo.lock` and `.release-please-manifest.json`;
  - `CHANGELOG.md`, with the merged titles under Features, Fixes, Faster and Reverted. `docs`, `chore`, `ci`,
    `test`, `build`, `refactor` and `style` are left out of the changelog.
- Merging the release pull request tags `vX.Y.Z` and creates the GitHub release.
- release-please starts counting at `bootstrap-sha` (the `main` this ADR was written on); older titles were
  not conventional.
- The workflow's own token opens the release pull request, so GitHub holds its pull-request runs (`ci`,
  `pr-title`) until someone presses "Approve and run workflows" on it. Each time release-please updates the
  pull request, its new runs are held again. The required `check` passes only once they have run. (Starting
  `ci.yml` on the branch by `workflow_dispatch` was tried first; GitHub does not count such a run for the
  pull request.)
- release-please needs the repository setting that lets Actions create pull requests.
- Started by hand with a tag (`workflow_dispatch`, input `tag`), `release.yml` only builds that release's
  installer again. This is the way back when a build failed. For v0.2.0 the first run failed after the
  release was made, so its installer was built this way.

A custom script that grouped non-conventional titles was considered. The owner chose to write the titles the
conventional way instead, so the standard tool fits as it is.

### 2. Versions: a patch per release, a minor when the protocol changes

- Pre-1.0 settings: `bump-patch-for-minor-pre-major` makes both `feat` and `fix` a patch;
  `bump-minor-pre-major` makes a breaking change (`!`) a minor.
- A protocol bump is always marked `!` (§1), so a minor version says "the app and the service must move
  together".
- The version lives in `apps/desktop/package.json`. `tauri.conf.json` reads it (`"version": "../package.json"`),
  and the service reports `apps/service/package.json`'s version in its status.

#### The protocol window (amended 2026-12-17)

A protocol bump used to lock the installed app out until it was rebuilt: the service refused every `hello`
whose version was not its own. Now `packages/protocol` holds two numbers:

- `PROTOCOL_VERSION`: the messages' version, bumped on every change to them;
- `MIN_CLIENT_PROTOCOL`: the oldest client version the service still serves.

The service welcomes a client whose `protocolVersion` is in `[MIN_CLIENT_PROTOCOL, PROTOCOL_VERSION]` and
refuses the rest with the same "Service speaks protocol vN, client sent vM." The app does not check the
service's version, so an app inside the window simply works with the newer service: zod drops the fields
it does not know, and it never sends the requests it does not know.

Each bump decides which kind it is:

- **Additive, MIN stays:** a new optional field, a new field in a message only the service sends, a new
  request type, a new ack field, a new service message type.
- **Breaking, MIN rises to the new version:** a field removed or renamed, a field whose meaning changes, a
  request field that becomes required or changes shape, a new value in an enum an older client parses (its
  whole message would fail to parse there).

`MIN_CLIENT_PROTOCOL` started at 113: 114 (`run_remove`, `RunSummary.scheduleId`) and 115 (`health`,
`health_dismiss`, `schedule_check`) only add. A protocol bump is still marked `!` (§1); with the window it
says "the protocol moved", and only a bump that raises `MIN_CLIENT_PROTOCOL` makes the app and the service
move together. A second PC's worker still has to match its main service exactly (`machines.ts`).

### 3. The installer is built in Actions and signed for the updater

- When a release is created, `release.yml` checks out its tag on `windows-latest`. `tauri-action` builds the
  NSIS installer and uploads three assets to the release:
  - the installer;
  - its updater signature (`.sig`);
  - `latest.json`.
- The updater signature is made with a minisign key pair that the owner creates. The private key and its
  password are repository secrets: `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. They
  are never in the repository and never seen by an agent. The public key is in `tauri.conf.json`.
- Updater artifacts are switched on only for the release build (`tauri.release.conf.json`). A local
  `tauri build` without the private key still works.
- This is not Windows code signing (Authenticode). SmartScreen may still warn about the first installer
  downloaded by hand. The updater checks its own signature, not Authenticode.

### 4. The app downloads in the background and asks before it restarts

- The installed app (not a dev build, not the PWA) uses the Tauri updater plugin. It reads
  `https://github.com/Emirfs/Vidar/releases/latest/download/latest.json`; the repository is public, so no
  token is needed.
- It checks 20 seconds after start and every hour, and on "Check for updates" in the Overview's App cell. The app's version stays in the status bar; a click opens the Overview.
- A newer release is downloaded quietly. Then a prompt asks: "Vidar 0.2.0 is ready. Restart to update the app
  and the service." The choices are Restart now and Later. Later hides the prompt until the next check.
- The app never installs on its own. A restart in the middle of an agent's turn would cut it off.
- `installMode: passive` shows the installer's progress without questions; it then reopens the app.

### 5. The service moves first, then the app

- On Restart now, the app sends `service_update { version }` (protocol 86) before it installs.
- Only the owner may send it (`team.ts`). No agent may send it (`vidar-control.ts`).
- While the service runs from a checkout (§6), `self-update.ts` does the move:
  1. refuses unless the checkout is on `main`;
  2. fetches the tag;
  3. sets uncommitted changes under `apps/` or `packages/` aside in a stash named for the release
     (amended 2026-12-17: a device bot fixed Vidar's code in place and its uncommitted change blocked every
     update; nothing is lost, and Home's Health shows the stash until it is popped or dropped);
  4. fast-forwards to it, or does nothing if the checkout already holds it;
  5. runs `bun install --frozen-lockfile`;
  6. acknowledges.
- Then the service starts its successor. The successor waits for the old process to end, keeps the same
  settings, and writes to `service.log` as the sign-in launcher does. The old service then exits.
- Local commits that are not in the release are never thrown away. A checkout that cannot move forward is
  refused with the reason.
- If the service refuses, the app does not install, and says why. "Update the app only" installs anyway, for
  the case where the service is already newer.
- When the app cannot reach the service at all (refused for another protocol, or not running), Restart now
  installs the app alone. That is how an app left behind by a protocol bump catches up.

### 6. The service goes into the installer next

Running the service from the development checkout is the transition, not the goal. A following pull request
puts the service in the installer:

- `bun build --compile` turns it into one `vidar-service.exe`, shipped as a Tauri sidecar beside the app.
- The sign-in launcher starts that exe.
- The installer's NSIS hooks stop the running service before installing and start it again after.
- Every release then carries both halves at one version, and §5's checkout move goes away.

The service already compiles that way (140 MB) and listens on its port. These parts need work and a check in
the real app before the switch:

- the Claude Agent SDK finds its native `claude` binary with `require.resolve`;
- the board worker is a second entry point;
- the CAD and PCB guides, and the PWA's `dist`, are read by relative path;
- native modules (`@resvg/resvg-js`, possibly Baileys) may not load from inside the exe.

## Consequences

- The "Update Vidar" shortcut and its script are retired once the owner runs the first release.
- The app installed today has no updater, so the first release is installed once by hand: download the
  installer from the release, or run the shortcut a last time.
- Every pull request title is part of the product's history. A wrong prefix changes the next version, and the
  title check catches the commonest mistake (a protocol bump without `!`).
- A release is published as soon as it is tagged. Its installer arrives about 20 minutes later. Until then
  the release before it stays marked latest, so the app's check finds nothing new instead of failing on a
  missing `latest.json` (the status bar said "update failed" during that wait); the release becomes latest
  once its installer is attached. A build that fails leaves the previous release latest.
- Several merges between two releases arrive as one update with one changelog.
- The owner's checkout of `main` moves forward when the service updates. That is what the shortcut did too.
  Work in progress belongs in worktrees.
