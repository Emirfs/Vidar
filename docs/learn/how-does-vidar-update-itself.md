# How does Vidar update itself?

A merged pull request travels to the installed app in four steps: a release pull request, a release, a
download, and a restart that moves the service and the app together (ADR 0044).

## 1. Merged titles pile up in a release pull request

Pull requests are squash-merged, so each title becomes one commit on `main`. Titles follow Conventional
Commits: `feat: …` for something new, `fix: …` for a repair, and `!` before the colon for a change that breaks
the protocol (`feat!: …`). `pr-title.yml` checks this on every pull request.

On every push to `main`, release-please (`release.yml`) reads the commits since the last release. It keeps
one pull request open, "chore: release 0.2.0", with:

- the next version, written to `apps/desktop/package.json`, `apps/service/package.json`, `Cargo.toml` and
  `Cargo.lock`;
- a new section in `CHANGELOG.md`, with the titles grouped under Features and Fixes.

Each merge updates the same pull request, so a day's work becomes one release. The version goes up by a patch
(0.2.0 → 0.2.1) for features and fixes, and by a minor (0.2.1 → 0.3.0) when a title has `!`. A protocol bump
always has `!`, so a new minor means "the app and the service must move together".

## 2. Merging it makes the release

Merging the release pull request tags `v0.2.1` and creates the GitHub release. The same workflow then builds
the Windows installer on a GitHub runner. `tauri-action` signs it with the owner's updater key, which is kept
in the repository's secrets. It uploads three assets:

- `Vidar_0.2.1_x64-setup.exe`;
- its signature;
- `latest.json`, which names the version, the installer's address and the signature.

The key exists only so the app can tell that an installer really came from the owner. The app holds the
matching public key, in `tauri.conf.json`.

## 3. The app finds it and downloads it

`apps/desktop/src/updater.ts` asks the Tauri updater plugin for
`releases/latest/download/latest.json`. It does this 3 seconds after the app starts, every 5 minutes, when
the window comes back into focus (at most once a minute), and when the owner clicks the version at the
bottom right of the status bar. If the version there is newer than the app's own, the plugin downloads the
installer in the background and checks its signature. The status bar then says "0.3.2 ready · Restart",
and that click is Restart now.

## 4. Restart moves the service, then the app

`UpdatePrompt.tsx` shows "Vidar 0.2.1 is ready" with Restart now and Later. Restart now does two things in
order.

First, the app sends `service_update { version: "0.2.1" }`. The service runs from the owner's git checkout,
and `apps/service/src/self-update.ts` moves it:

1. it refuses when the checkout is not on `main`, or has uncommitted changes under `apps/` or `packages/`;
2. it fetches the tag `v0.2.1`;
3. it fast-forwards to the tag; a checkout that already holds it stays where it is;
4. it runs `bun install --frozen-lockfile`;
5. it answers the app.

A moment later the service starts a copy of itself on the new code (`spawnSuccessor`) and exits. The copy
waits for the old process to let go of the port (`waitForPredecessor`).

Second, the app installs. On Windows the installer closes the app, shows its progress, and opens the new app.
The new app connects to the new service, both on the same protocol.

If the service refuses, the app does not install and shows the reason. Close keeps everything as it was.
"Update the app only" installs anyway: that is for a service that is already newer. If the app cannot reach
the service at all, Restart now installs the app alone. That is how an app left behind by a protocol bump
catches up.

## What comes next

The service will move into the installer as one compiled program (`bun build --compile`), so the checkout
step disappears. ADR 0044 §6 lists what has to work first.
