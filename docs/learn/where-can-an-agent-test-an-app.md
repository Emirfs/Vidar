# Where can an agent test an app?

Only on a host that exists and is isolated from the person using the computer. **Settings › Projects → App test hosts** (`TestHostsPanel.tsx`) runs `detectTestHosts` (`apps/service/src/test-hosts.ts`) on the service computer and lists four hosts:

| Host | Counted as ready when |
| --- | --- |
| Android phone | `adb devices -l` lists a device in state `device` (not `unauthorized` or `offline`) |
| Android emulator | The SDK `emulator` program exists and at least one `.avd` virtual device is defined |
| iOS simulator | On macOS, `xcrun simctl list devices booted` names a booted simulator |
| Isolated Windows desktop | `WindowsSandbox.exe` exists (Windows Sandbox is enabled) |

A host that is missing says exactly what is missing. Every check is a real, read-only command or file lookup with a 10-second timeout; nothing is installed or started.

This makes two rules hold:

- **No simulated pass.** Without a ready host, there is nowhere to run a test, so no test runs and nothing can be reported as passed.
- **Your own desktop is never the test host.** Desktop app tests are planned for Windows Sandbox only, never the session you are working in.

Driving a ready host — launching the app, tapping, reading the screen and keeping screenshots as evidence — is the next step. It will be built and checked against a real device or sandbox.
