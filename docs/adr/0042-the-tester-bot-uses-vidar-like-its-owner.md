# The tester bot uses Vidar like its owner

The owner cannot see every bug in Vidar alone and cannot keep up with what changes. They want a bot that
uses Vidar all the time the way they do, tests the interface with pictures, and points out what should
change. Its sense of "the way they do" comes from a `soul.md` built from their own history.

Most of what it needs exists:

- **Bots** (ADR 0022): a job, wakes, a periodic check, lessons, cards.
- **The preview pane** and its headless browser (ADR 0026), which give it:
  - Vidar's own UI in a page;
  - clicks and typing;
  - `ui_screenshot`, and `ui_responsive` with measured overflow at 375, 768 and 1280 px;
  - recorded flows that bring a page back to a state.
- **The owner's Claude Code sessions and memories**, imported (ADR 0029).
- **Proof and review of a goal** (ADR 0038).
- **The gates** (ADR 0041), so whoever fixes a finding works in a checked way.

The decisions below were made with the owner on 2026-12-07.

## Decision

### 1. The tester is a bot

- **A new role.** `BotRole` gets `tester`. `bot_tester_create` adds one bot, `@tester`, the same way
  `bot_team_create` adds the field team. Like every bot, it starts off.
- **Its job.** Written out in full, the owner edits it on the Bots page. Use Vidar as the owner would, in
  the test Vidar and in look-only mode on the real one. File what is wrong as findings. Check fixes. Never
  fix code itself.
- **Its turns.** They run like any bot's: YOLO inside its own places (§3), its periodic check, ADR 0037's
  turns and retries, and the slowdown past 80 % of the 5-hour window.

### 2. The soul: `soul.md`, distilled from the owner's history

- **Where it lives.** `soul.md` sits in the tester's folder, under Vidar's data folder and never in a
  repository. It goes into the bot's prompt under `## Who you stand in for`, before its job.
- **Drafting it.** `soul_draft` (owner only) writes a draft from four sources:
  - the owner's prompts in imported Claude Code sessions (ADR 0029), for the folders the owner ticks;
  - the memory cards of kind preference and feedback (ADR 0028);
  - the owner's own messages in Vidar's chats;
  - the bots' lessons (ADR 0022).

  The draft has fixed sections:
  - how the owner works and talks (language: Turkish in the app, short messages);
  - what they do in Vidar day to day, as **journeys** ("open the phone, check a board's state, label a key");
  - which devices and widths they use (the desktop window and the phone);
  - what bothers them, with their own examples;
  - what "done" means to them.
- **Keeping data out of it.** Text that looks like a secret (`looksSecret` in `memory.ts`), phone numbers,
  addresses and customer details are left out.
- **The owner approves it.** The draft shows on the tester's page. The owner edits it and approves it.
  Until a `soul.md` is approved, turning the tester on is refused with a note. The owner edits it again at
  any time.
- **It keeps learning.** What the owner corrects ("that is not a bug", "the phone matters more") becomes a
  lesson, as for every bot. `soul_draft` can run again later and shows what it would change.

### 3. Two places to test

**A. The test Vidar, for anything that changes something.**

- **What it is.** A second service and its web UI, owned by the tester:
  - its own working copy of the repository: a worktree on `bot/tester`, kept at `origin/main`;
  - its own data folder: `<tester folder>/vidar-data`, set with `VIDAR_DATA_DIR`;
  - its own port: `VIDAR_PORT`;
  - its own web UI: `dev:web` with `VITE_VIDAR_URL` pointed at that port.
- **How it starts.** The service starts and stops both, as it already runs dev servers (`DevServers`).
  `tester_env` reports their state and output.
- **Sample data.** A seed (`apps/service/src/seed.ts`) fills a new data folder with what the soul's
  journeys need: projects, chats with history, cards in every column, a bot, a fake device with a home.
  The tester may reset the data folder to the seed at any time.
- **Models.** None by default. The test Vidar's agent answers from the scripted fake model the tests
  already use (`testing.ts`). The owner may share one account with it on the tester's page, at the
  account's normal cost.
- **Freedom.** The tester may click, type, save and delete anything there. Nothing there is the owner's.

**B. The real Vidar, look only.**

- **What it opens.** The installed service's own built web app, the same files the remote listener serves
  (`webRoot`), opened through the preview proxy. It sees the owner's real conversations, board, devices and
  settings at their real size. The installed app's version is the one tested, not main's.
- **How it stays look-only.** That page's connection is the owner's but **read-only**:
  - `Team.authorize` (ADR 0015) lets only requests of need `read` through;
  - every other request is refused with "look only";
  - layout changes stay on that connection and are never stored, so pages and dialogs still open;
  - the service knows the connection by the preview proxy it came through, which the tester opened.
- **Proof against mistakes.** A save that is refused is not a finding. The look-only rule is enforced by
  the service, not by the bot's prompt, so a confused bot cannot change the owner's data.

### 4. How it tests: journeys

- **Journeys are recorded flows.** Each journey the soul names is kept as a recorded flow (`ui_flows`,
  ADR 0026) in the tester's conversation, one per place, A or B. The tester records a journey once by
  walking it, and plays it after that.
- **What one round plays.** It takes journeys in this order:
  1. after a merge (§6), journeys that touch what changed, found from the changed files and the pages that
     use them;
  2. the journeys played longest ago;
  3. one free walk, as the owner would wander.
- **What it checks along a journey:**
  - **Widths:** `ui_responsive` at 1280 and 375 px. That covers sideways overflow, cut text and tap
    targets under 24 px.
  - **The console:** errors and failed requests.
  - **Text:** English words in the Turkish UI, and missing or raw catalog keys.
  - **Speed:** pages slower than 3 s to settle.
  - **The soul:** anything against what it says bothers the owner, such as a dead end, a click that does
    nothing, two clicks where one should do, or a state that does not say what it is.
- **When it runs.**
  - Its periodic check: every 2 hours between 09:00 and 19:00 by default, both set on its page.
  - A merge to main (§6).
  - The owner's `@tester …` from the phone.
- **Its model.** A cheaper one by default, set on its page.
- **A daily cap.** At most 6 rounds a day by default; past the cap it waits for the next day.

### 5. Findings become cards with pictures

- **The record.** A **finding** (`ui_findings`, a new table) holds:
  - a title, what is wrong, and what the owner would expect (from the soul);
  - the place (test or real) and the page;
  - the width, and the journey that reaches it;
  - pictures: `before` at each width, `after` once fixed;
  - a fingerprint: page, element selector, kind;
  - a count of how often it was seen, and the dates;
  - a state: `open`, `approved`, `fixing`, `fixed`, `verified`, `rejected`;
  - its card.
- **Pictures.** Stored as files in the tester's folder (`findings/<id>/`). The app gets them through a
  token, as device camera pictures already are (ADR 0026, ADR 0038).
- **One card per finding.** A new finding opens a board card (`Task.findingId`) in Backlog, labelled
  `finding`, assigned to the owner, with an inbox item. The card shows the pictures, the width and a
  **Play** button for the journey.
- **No duplicates.** The same fingerprint found again only adds to the count and a fresh picture. It never
  opens a second card.
- **Rejecting.** When the owner rejects a finding, it becomes a lesson ("not a problem: …"). The same
  fingerprint is not filed again.

### 6. The fix loop: the owner approves, the agent fixes, the tester checks

- **Approving.** The owner approves a finding (Approve on the card, or moving it to To do). Its state
  becomes `approved`, and a run of Vidar's agent starts on it with the gates on (ADR 0041). The run gets:
  - its own worktree of the repository, on `fix/finding-<id>`;
  - a prompt that holds the finding, its pictures and its journey;
  - the instruction to open a pull request when done.

  The card links the run and then the pull request. The state is `fixing`, then `fixed` once the pull
  request is merged.
- **After a merge.** The service watches `main` with the owner's `gh` login (`EngineeringManager`, ADR
  0022 §8), now also for new commits on the default branch. On a new head the tester gets a `merge` wake
  (a new `WakeTrigger`) listing the changed files. Before the round, the test Vidar's worktree moves to the
  new head and both of its processes restart.
- **Checking a fix.** For each `fixed` finding, the tester plays its journey in the test Vidar at the
  finding's widths:
  - **Fixed:** an `after` picture, the state `verified`, the card Done with before and after side by side.
  - **Not fixed:** the card goes back to To do with a note and the new picture.
- **The real Vidar.** Look-only checks of the real Vidar only see a fix after the installed app is updated
  ("Update Vidar"). Until then they skip findings that are `fixed` but not yet `verified` in the test
  Vidar.

## Consequences

- **A protocol bump.** It covers:
  - the `tester` role, `bot_tester_create`, `soul_draft` and `soul_approve`, and `tester_env`;
  - `ui_findings` requests and frames, `Task.findingId`, and the `merge` wake;
  - read-only connections, and the tester's settings.

  It also brings migrations for `ui_findings` and for the tester's settings. Every client changes in the
  same commit, and the installed app needs a rebuild.
- **Cost.** Pictures cost tokens. The daily cap, working hours, the cheaper model and the 80 % slowdown
  bound it. The tester's page shows its spend per day, from the ledger.
- **A second Vidar on the computer.** Two more processes while the tester works, stopped when it is off.
  The test Vidar never shares a data folder, port or account login with the real one.
- **The soul is personal.** It stays on the owner's computer, in the data folder. It is not exported, not
  offered to the team, and never sent to a second PC.
- **Look-only has blind spots.** Dialogs that save, and anything only reached after a change, are tested in
  the test Vidar only. The real Vidar is for what real data looks like.
- **The tester never fixes code.** It does not merge, push or change the repository, so its YOLO cannot
  touch the owner's work. Fixes go through approved cards and the gates.
- **Learn notes:** "How does the tester bot use Vidar like me?", "Where does soul.md come from?" and "How
  does a finding become a fix?".

## As built (2026-12-08, protocol 83, migration 50)

Where the build differs from the decision above:

- **Look-only goes through a token page, not the preview proxy.** The service serves its built web app at
  `/look/<token>/` on loopback (`look.ts`), with that page's socket at `/look/<token>/ws`. The service marks
  the socket `lookOnly`; `lookOnlyRefusal` (`team.ts`) lets only reading requests through. Telling the
  connection apart by the proxy it came through was not needed.
- **The test Vidar runs its own processes, not `DevServers`.** `TesterEnv` (`tester-env.ts`) spawns the
  service and the web app itself, on free loopback ports, with `VIDAR_DATA_DIR`, `VIDAR_PORT`,
  `VIDAR_FAKE_MODEL=1`, `VIDAR_SEED=1` and `VIDAR_ALLOW_ORIGINS=loopback`. Sharing one of the owner's model
  accounts with it is not built: it always uses the fake model.
- **The soul's memory kinds are `preference` and `lesson`.** There is no `feedback` kind. The draft also
  reads imported Claude Code sessions whole (every imported session, not ticked folders). `soul_save` with
  `approve` replaces the planned `soul_approve`.
- **Findings' pictures** are under `<data>/tester/findings/<id>/` and served at
  `/findings/<token>/<id>/(before|after)-<width>.png` with the service's token, also through the remote
  listener.
- **The inbox item** for a new finding is of kind `task`, linked to its card.
- **Not fixed after all** sends the card back to Backlog, not To do: To do is how the owner approves.
- **The merge watch** is its own loop (`tester-watch.ts`), every 10 minutes: `git fetch`, compare
  `origin/main` with the commit seen last (`ui_state` `tester_main`), `gh pr list --head <branch> --state
  merged` for fixes in progress. It is not part of `EngineeringManager`.
- **A finding's card cannot be started directly.** `task_start` on it is refused; its fix starts only by
  approving it. An edit through the card dialog keeps the card's `findingId`; a client cannot set one.
- **Rounds (protocol 84):**
  - turning the tester on starts its first round at once;
  - **Run a round now** (`tester_round`, owner only) starts one at any hour;
  - after a restart, the check keeps its pace from the last round;
  - the page says why the check waits (`TesterView.waiting`).
- **Fixed by hand** (`finding_decide` with `fixed`): a finding fixed outside the fix loop becomes `fixed`
  with its card in Review, and the tester checks it on its next round.
- **The tester's browser** is always the headless one: its rounds never take over the owner's preview pane.
- **Not built yet:** a **Play** button on the card (the journey shows as text; the tester plays it with its
  `ui_flows` tool), and the tester's spend per day on its page.
