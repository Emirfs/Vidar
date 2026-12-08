# Where does the tester bot click?

The tester bot (`@tester`, ADR 0042) uses Vidar the way you would, to find what is wrong with its
interface. It needs somewhere it may change anything, and it should also see your real data. So it has two
places, and the service, not the bot's prompt, decides what each may do.

## The test Vidar: a second Vidar that is not yours

`TesterEnv` in `apps/service/src/tester-env.ts` runs a second Vidar on this computer:

- **Its own copy of the code.** A git worktree of the repository you set on the tester's page, on the
  branch `bot/tester`, reset to `origin/main`. Your own checkout is never touched.
- **Its own processes.** `bun apps/service/src/main.ts` and the web app (`bun run --cwd apps/desktop dev`),
  each on a free loopback port. The service is started with:
  - `VIDAR_DATA_DIR`, a data folder under the tester's own folder;
  - `VIDAR_PORT`, its port;
  - `VIDAR_FAKE_MODEL=1`, so its agent answers from the tests' scripted model (`fake/echo-1`) and costs
    nothing;
  - `VIDAR_SEED=1`, so an empty data folder gets sample data (`seed.ts`): a project, three chats, a card in
    every column and a memory card;
  - `VIDAR_ALLOW_ORIGINS=loopback`, so its web app on another port may connect.
- **Its controls.** `tester_env` (start, stop, reset, update) from the tester's page, or the bot's own
  `tester_env` tool. **Reset** throws the data folder away and seeds it again. **Update** moves the copy to
  the newest `origin/main`, installs packages if `bun.lock` changed, restarts both processes and returns the
  changed files, so the tester knows which pages to look at again.

The tester may click, type, save and delete anything there. Nothing in it is yours.

## Look-only: your real Vidar, read but never changed

`LookPages` in `apps/service/src/look.ts` serves the built web app (`apps/desktop/dist`) at
`http://127.0.0.1:<port>/look/<token>/`. The token is new every time the service starts, and only your app
and the tester get the address (`tester_env` with `look`).

The page it serves carries one line more than the normal app:

```html
<script>window.__vidarLook="/look/<token>/ws"</script>
```

`pwa.ts` reads it and connects there instead of the normal socket. In `server.ts` that socket is upgraded
with `lookOnly: true`, and every request on it passes `lookOnlyRefusal` (`team.ts`) first:

- reading requests (opening a chat, a card, a page) go through;
- anything that would change something is refused with "Look only";
- the page adopts your layout once but never sends `layout_set`, so its open panes stay its own.

So a confused bot cannot change your data even if it tries: the refusal comes from the service.

## When it goes

- **When you turn it on**, its first round starts at once (`testerRound` in `bots.ts`).
- **Run a round now**, on its Test Vidar tab, starts another whenever you like (`tester_round`).
- **Its check** runs only between the hours set on its page, every so many minutes, and at most so many
  rounds a day (`Tester.takeRound` in `tester.ts`). The tab says when the check is waiting, and why: outside
  its hours, or the day's rounds are used up.
- **After a restart** the check keeps its pace. The next one comes an interval after the last round (at least
  a minute away), not a whole interval after the service started (`#arm` in `bots.ts`).
- **A merge to main or your message** wakes it anyway; these rounds count toward the day too.

A wake runs in YOLO (`agent-waker.ts`), so starting the test Vidar does not wait for an Allow.

## Its browser

The tester's `ui_*` tools always use the service's headless browser (`uiAccessFor(..., { headless: true })`
in `server.ts`), never your preview pane. A round in the background does not take over your window.
