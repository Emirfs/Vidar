# Team mode: users with roles, decided on the service

Until now cockpit had one user. Team mode lets the computer's owner invite other people, and that means a
paired device is no longer automatically the owner. These choices are recorded together because they decide
who may make agents edit files and run commands on the owner's computer.

## 1. Users and roles live in the service; the owner is fixed

`users` (schema v12) holds every person. The computer's owner is the row `owner`, created by the migration;
everything stored before team mode (runs, chats, tasks, inbox items, devices) becomes theirs through
column defaults, so nothing is rewritten. There is exactly one owner: invites give `member` or `viewer` only,
and the owner can be neither removed nor demoted.

- **owner**: everything.
- **member**: their own chats, runs and tasks; the shared board; approvals and questions of their own runs
  only; this computer only (no second PC); Claude Code and omp only when the owner shares them (they use this
  computer's logins); cockpit's own engine only with accounts the owner marks shared.
- **viewer**: reads what a member may see, changes nothing.

## 2. An invite is a pairing code bound to a new user

`team_invite` creates the user and opens the remote listener's one-time pairing code (ADR 0014) bound to that
user; the device that uses it belongs to them. `remote_pair` with a `userId` pairs more devices for someone.
No new credential type was added: a person is only ever as strong as their device tokens, which stay hashed,
rate-limited and revocable. Removing a person deletes their devices (their connections close with 4003) and
inbox items, and hands their runs, chats and tasks to the owner.

## 3. Every request is decided on the service by role

`Team.authorize` (`apps/service/src/team.ts`) runs before every request. A table names what each request type
needs (`read`, `member`, `owner`); a new request type does not compile until it is placed in it. Then
ownership is checked: a member may steer only runs they started, open only their own chats, change only tasks
they created or are assigned to, and touch only inbox items routed to them. The app hides what a role cannot
use, but hiding is never the protection.

What each connection receives is filtered too: the state is built per user (their runs and chats, the board,
their inbox, spend, budgets and devices, shared accounts only, no gateway or worker settings, never a pairing
code), and run and chat events go only to sockets whose user may see them. The loopback listener is always the
owner.

## 4. Changing who may connect stays on the computer

Inviting, removing, changing roles, pairing and revoking devices, and joining or removing second PCs are taken
only from the loopback app, even from the owner's own phone, as ADR 0014 already did for remote access. A
stolen token of any role cannot add people, devices or machines.

## 5. Spend per user

Each model call counts for the user whose run or chat made it (`usage.user_id`); calls read from other
engines' logs have none and count as the owner's. A budget can cover one user, and a member's calls skip every
account the owner has not shared (`accounts.shared`).

## Consequences

- Protocol v14 (`team_*`, `account_share`, `remote_pair.userId`, owners on runs, chats and tasks, assignees,
  `state.team`), schema v12.
- A member running on the owner's computer still runs agents in folders of that computer: roles limit what
  they can steer in cockpit, not what an allowed agent can touch. Invite people you would give a shell to.
- The board is shared: anyone can see every task and the runs of tasks; run views and chats outside tasks stay
  private.
