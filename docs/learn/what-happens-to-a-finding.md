# What happens to a finding?

A **finding** is a problem the tester bot saw in Vidar's interface. It moves through states, from "the
tester saw it" to "fixed and checked". These live in `apps/service/src/findings.ts` (ADR 0042 §5–6).

## Filed, with pictures it takes itself

The tester files a finding with its `finding` tool (`packages/harness/src/tester.ts`), op `file`. It gives
a title, what is wrong, what you would expect, the kind (layout, error, text, speed, flow), the place (test
or real), the page and the widths. The tool then takes the pictures itself: for each width it sets the
preview's viewport, takes a screenshot, and puts the width back at the end (`pictureWidths`). Without a
picture nothing is filed.

`Findings.file` then:

- **works out a fingerprint** (`fingerprintOf`): the kind, the place, the page's path without the port, and
  the element's selector (or the title, lower-cased). Other words for the same problem give the same
  fingerprint;
- **if it is new**, stores it (table `ui_findings`), saves the pictures as `before-<width>.png` under
  `<data>/tester/findings/<id>/`, opens a card in Backlog (labels `finding` and its kind, `Task.findingId`)
  and adds an inbox item;
- **if it was seen before**, only counts it and keeps the fresh picture: never a second card;
- **if you rejected it before**, refuses to file it.

The app shows the pictures through `/findings/<token>/<id>/before-375.png`; the token is the service's own,
as for camera pictures.

## You decide on the card

A finding's card shows what the tester saw with its pictures, and three buttons (`finding_decide`):

- **Not a problem**, with a note why. The finding becomes `rejected`, the card goes to Done, and the tester
  gets the lesson "Not a problem: … Do not file it again."
- **Approve the fix**, or moving the card to To do. `startFix` in `server.ts`:
  1. fetches and adds a worktree of the repository on `fix/finding-<id>` from `origin/main`, under
     `<data>/fixes/<id>`;
  2. starts Vidar's agent there as the card's run, in YOLO with the gates on, with `fixPrompt`: the
     finding, where its pictures are, and "open a pull request, never merge it";
  3. moves the card to In progress. The finding is `fixing`.
- **Fixed by hand**, for a finding fixed outside this loop (by you, or in another pull request). Use it
  once the fix is on main. The finding becomes `fixed` and its card goes to Review, as after a merged fix,
  and the tester checks it on its next round.

A finding's card has no plain Start: the service refuses `task_start` on it, so a fix always runs on its
own branch.

## After you merge

Every 10 minutes `watchMain` (`tester-watch.ts`) fetches and compares `origin/main` with the commit it saw
last. When main moved, for each finding still `fixing` it asks `gh pr list --head <branch> --state merged`.
Merged ones become `fixed` and their card goes to Review. The tester gets a `merge` wake listing the changed
files and the fixes to check.

The tester plays the finding's journey again and calls `finding` op `verify`, which takes `after` pictures:

- **fixed:** the finding is `verified` and its card Done, with before and after side by side;
- **not fixed:** it is `open` again with the note and the new picture, and its card is back in Backlog.

If a fixed finding is filed again later, it reopens on its own: the fix did not hold.
