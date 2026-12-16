# How does the retro learn from how I use Vidar?

When something in Vidar annoys you — you correct an agent, repeat the same instruction, or say it did the
wrong thing — Vidar notes it, collects these notes about once a week into findings, and fixes the ones you
approve (ADR 0050).

**Noticing.** A conversation of yours that goes quiet is distilled into memory (`Distiller`, `distill.ts`). The
same model call also returns *friction* items: what went wrong, what you expected, a quote, where (`area`),
whether a memory card or code would fix it (`layer`), and a suggestion. `parseFriction` reads them and the
`Retro` (`apps/service/src/retro.ts`) keeps each as a row of `retro_signals`. No extra call is made, and team
members' conversations never give signals. Friction from Claude Code sessions can only become a memory fix,
because it did not happen in Vidar.

**Grouping.** About once a week — when three or more signals wait — or when you press "Run the retro now"
(`retro_run`), the retro asks one model call to group the waiting signals and match them to known findings. A
new group needs at least two signals; a lone one waits up to 30 days for a partner. Each new finding gets a
card in Backlog labelled `retro` and an inbox item "From your use: …".

**Deciding.** On the card's "From your use" panel you approve, reject ("Not a problem…") or mark it fixed by
hand (`retro_finding_decide`). Approving a memory finding writes a pinned `preference` card that every session
reads. Approving a code finding starts a run of Vidar's agent on branch `fix/retro-<id>`, which opens a pull
request and stops there.

**Merging.** Every ten minutes the retro checks that pull request. When every check has passed, Vidar merges it
as its GitHub App; if a check fails, the card says which, and it waits for you.

**Checking it worked.** A code fix counts as live once you have updated Vidar and the merge is in the running
service. If the same friction shows up after that, the finding opens again. Fourteen quiet days later it is
verified and the card goes to Done.
