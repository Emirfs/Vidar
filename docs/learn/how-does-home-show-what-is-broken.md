# How does Home show what is broken?

Things break quietly: a schedule fails every 15 minutes, a provider refuses an account because the app's
version header is old, a login expires. Each of these writes a `failure` line to `service.log`, but nobody
reads the log until something is clearly wrong. **Health** puts them in one list at the top of Home.

## Where the list comes from
`Health` (`apps/service/src/health.ts`) builds the list each time the workspace state is sent, from three
places:

- **Schedules.** A schedule whose last fire failed is an error, and so is one that was turned off after
  three failures in a row. One whose last three fires were all held (a quota reserve, a turn still working)
  is a warning. The fires are already stored (`schedule_fires`), so nothing extra is kept.
- **Accounts.** The ledger tells Health how each model call ended and on which account
  (`Ledger.onCallEnd`). A call refused for the account's sake (a login that no longer works, a 403, a
  provider saying the client version is too old) is kept for that account until one of its calls goes
  through again. An account whose login expired is an error; one whose plan is used up for more than an
  hour is a warning (short bursts clear by themselves).
- **Failed turns and model calls.** `logFailure` in `apps/service/src/log.ts` tells whoever listens
  (`onFailure`) about every failure it writes. Health keeps the last 20 in memory, one per message (a repeat
  counts "2 times" and moves to the top), and shows the newest five of the last day. Only failures you must
  fix are kept: sign-ins, engines that would not start, and errors nobody recognised. Limits, timeouts and
  provider trouble clear by themselves or are retried.

Errors come first, then warnings, newest first. Only the owner gets the list.

## How an item goes away
- **Its cause clears.** The schedule's next fire works, the account's next call goes through, the plan's
  limit passes, the failure is a day old.
- **You dismiss it.** Dismiss (`health_dismiss`) hides it while its cause holds. Each item's id names its
  cause (`schedule:<id>:failed`, `account:<id>:login`), and once that cause is gone the dismissal is
  forgotten, so the same problem coming back later shows again.

Dismissals live in memory: a service restart shows them again, which is fine for problems that still hold.

## In the app
`HealthStrip.tsx` draws nothing while the list is empty. Otherwise one line, "2 problems", folds the
items: what kind, the name (a link to the schedule's dialog, the Accounts page or the conversation), what
went wrong, when, and Dismiss. Errors also put a red count in the lower corner of Home on the rail.
