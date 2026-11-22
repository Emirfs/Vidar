# How does team mode decide who may do what?

Every message a client sends reaches one function before anything happens: `Team.authorize` in
`apps/service/src/team.ts`. It gets the *actor* (who is asking) and the request.

## Who is asking

A WebSocket on the loopback listener (`127.0.0.1:7420`) is the computer's own app, so its actor is always the
owner (`LOCAL_OWNER`). A WebSocket on the remote listener was opened with a device token; when
`RemoteAccess` accepted it, it wrote the device's id and its user's id into the socket (`Connection.userId`).
For every message, `server.ts` looks that user up again (`team.actor`), so a role change applies to the very
next request, and a removed person's open socket is refused (and closed).

## Three questions, in order

1. **Does the role allow this kind of request?** `NEEDS` maps every request type to `read`, `member` or
   `owner`. A viewer may only read; a member may not do owner things like adding accounts, budgets or
   schedules. The map is a TypeScript `Record` over all request types, so a new request cannot be forgotten.
2. **Must it come from this computer?** Requests that change who may connect (remote access, team, workers)
   are refused on the remote listener even for the owner (`LOCAL_ONLY`).
3. **Is it theirs?** For members and viewers, `#owns` checks the object: the run's `ownerUserId`, the chat's,
   the task's creator or assignee, the inbox items' user, and for new runs the engine (Claude Code and omp
   only when shared), the machine (none) and the account (only shared ones).

A refusal is a `RequestError`; its words come back in the request's `ack`.

## What each person receives

`state(actor)` in `server.ts` builds the workspace for one user: `runs.summaries(userId)` lists their runs and
the runs of tasks; `chats.summaries(userId)` only theirs; the inbox, spend and budgets are theirs; accounts
are the shared ones. `publishState` sends one frame per user. Live events go through `publish(message,
visible)`: the loopback app gets everything, a remote socket only what `canSeeRun`/`canSeeChat` allow.

## Who pays

The ledger asks whose run or chat a model call belongs to (`Ledger.#userOf`), records the user with the call,
and for a member skips every account the owner has not shared, so even a rotation never lands on one.

## Try it

`apps/service/src/team.test.ts` invites a member and a viewer, pairs their "phones" through the real pairing
endpoint and checks each refusal.
