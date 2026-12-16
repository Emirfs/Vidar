# 0050. The retro learns from the owner's use

Status: accepted (2026-12-16)

## Context

On 2026-12-16 the owner asked for Vidar to get better at how *he* uses it: "self improvement". Memory
distillation (ADR 0028) already learns facts and preferences from his conversations, and the tester (ADR 0042)
finds interface problems from journeys it plays. Nothing turned his real friction — a correction, a complaint,
the same instruction again and again, an agent that did the wrong thing — into a fix of Vidar itself.

He chose how far it may go:

- a fix that is a memory card is proposed and waits for his approval; it is never applied on its own;
- a fix that is code: on his approval Vidar's agent opens a pull request, and Vidar merges it as its GitHub App
  once CI is green.

## Decision

A retro (`Retro`, `apps/service/src/retro.ts`) gathers friction signals from the owner's conversations, groups
them about once a week into retro findings, and fixes each finding the owner approves. Protocol 112
(`packages/protocol/src/retro.ts`); migration 63 adds `retro_signals` and `retro_findings`.

### 1. Signals come from the distillation

- The `Distiller`'s one model call per quiet conversation (`distill.ts`) also returns friction items in the same
  JSON array: `{kind: "friction", area, what, expected, quote, layer, suggestion}`, at most three per part.
  `parseCards` ignores them (friction is not a memory kind); `parseFriction` reads them. No extra model call.
- Only the owner's conversations give signals; a team member's never do.
- Each signal is a row of `retro_signals`: when, the source ref (`chat:`, `run:`, `claude-code:`), the model and
  account, the item, and the finding it went to (empty while it waits).
- A signal from a `claude-code:` session happened in Claude Code, not in Vidar: its finding can only be a
  `memory` finding, enforced in code.

### 2. The retro

- The retro's watch (every ten minutes) runs it when at least three signals wait and the last retro is at least seven days old.
  "Run the retro now" (`retro_run`) runs it over whatever waits, one signal or more.
- It uses the owner's memory route, as distillation does, else the model and account of the newest waiting
  signal's conversation.
- One call. In: the waiting signals, oldest first, at most 80, and the known findings (id, state, title, what;
  rejected ones too). Out: groups `{sameAs?, title, what, expected, area, layer, suggestion, signals}`.
- A group `sameAs` a known finding adds to it (count, last seen, evidence). When that finding is fixed or verified
  and a signal is newer than its `liveAt`, it opens again ("Seen again after its fix") and its card goes back to
  Backlog. A signal older than `liveAt` — from before the fix reached the owner — only counts. A rejected finding
  only counts.
- A new group becomes a finding only with at least two signals. A lone signal waits up to 30 days for a second
  one, then it is dropped.
- A new finding gets a card in Backlog (labels `retro` and its layer, assigned to the owner, `retroFindingId`)
  and an inbox item "From your use: <title>".

### 3. The owner decides

On the card (`retro_finding_decide {findingId, decision, note?}`); moving the card to To do approves it.

- **Memory, approve:** the suggestion becomes a pinned, general `preference` card (source `retro:<id>`, tag
  `retro`), so every session reads it in its fixed block. The finding is `fixed` with `liveAt` now and its
  `memoryId`; the card goes to Review. Undo is the memory page's own undo.
- **Code, approve:** a worktree of Vidar's repository (the checkout the service runs from) on
  `fix/retro-<id>` from origin/main, in the data folder (`fixes/<id>`), and a run of Vidar's agent (YOLO, gates
  on) whose prompt holds the finding and its evidence. It opens a pull request titled `fix: …` and never merges.
  The finding is `fixing`; the ack's `createdId` is the run.
- **Reject:** `rejected`, card to Done. Later signals of it only count.
- **Fixed by hand:** `fixed` with `liveAt` now, card to Review.

### 4. Merge when green

Every ten minutes the retro looks at each `fixing` finding through the owner's `gh` in the repository:

- no pull request yet: it waits;
- merged, by anyone: `fixed`, card to Review, the merge commit remembered;
- closed unmerged: `open` again, with a note;
- open, every check finished and passed, at least one check: merged by Vidar's GitHub App
  (`GithubAccess.merge`, squash, the reviewed head SHA, title `<PR title> (#n)`), then `fixed`. When the app is
  not set up or not installed on the repository, or GitHub refuses, the note says why and the pull request waits
  for the owner;
- a check failed: note "CI failed: <names>", still `fixing`; the owner opens the run and asks for a fix, or closes
  the pull request.

### 5. Live and verified

- A memory fix or a fix by hand is live at once. A merged code fix is live (`liveAt`) at the first watch at which
  its merge commit is in the running service's checkout — after the owner updated Vidar (ADR 0044).
- A `fixed` finding live for more than 14 days with no signal since is `verified`; its card goes to Done.

### 6. Limits and safety

- Only the owner sees findings and decides (`team.ts`); agents never send `retro_finding_decide` or `retro_run`
  (`vidar-control.ts`).
- Nothing changes Vidar's behaviour without the owner's approval of that finding. Agents still cannot loosen
  gates.
- A merge still needs GitHub's branch protection to agree; Vidar never works around a refusal.
- A release still needs the owner (the release pull request, then Restart now); ADR 0044 is unchanged.

### 7. Cost

The distillation's answer grows by a few short items. The retro is one call a week, or one per "Run the retro
now".

## Considered alternatives

- **A separate model call per conversation to look for friction.** Rejected: distillation already reads every
  quiet conversation once; asking the same call costs a few output tokens instead of a second read.
- **Applying memory fixes on their own.** Rejected by the owner: he approves each one.
- **Merging under the owner's own `gh` login.** Rejected: ADR 0036 merges as the app, so the history shows Vidar
  merged it (`<slug>[bot]`), not the owner; GitHub's branch protection still decides.
- **Reusing `ui_findings`.** Rejected: a tester finding is about a page at a width, with pictures before and
  after; a retro finding is about the owner's use, with quotes from his conversations.

## Consequences

- The owner's friction reaches a card without him filing it; he only decides.
- A finding seen again after its fix opens itself, so a fix that did not work does not stay closed.
- Code fixes need the GitHub App installed on Vidar's repository to merge on their own; without it they wait for
  the owner.
- Friction quality rests on the distillation model; two signals and the owner's decision keep one bad read from
  becoming a change.
