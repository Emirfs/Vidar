# Why does Home grow at the foot of the sidebar?

Home used to be a fixed part of the right panel: its cards stood beside every chat, whether anything waited
or not. Now the right panel is there only while something is open in it, and Home has a small place of its
own at the foot of the sidebar's list (`SideHome.tsx`; ADR 0045, amended 2026-12-18). It stays out of the
way while all is well and grows when something needs you.

## Two states
- **Quiet.** One row: "Home" with "3 working" or "Nothing waits". `SideHome` counts the runs that are
  starting or working and the chats that are working.
- **Grown.** As soon as there is a notice, the row grows by itself into a short list. A notice is two lines,
  who and what, with a dot in front: amber for something that waits for your answer, red for a Health error,
  a hollow amber ring for a Health warning. The list shows three notices (`SIDE_NOTICES_SHOWN`), then "and
  N more". The head carries an amber count of what waits and a second count of Health items. Once the last
  notice is answered the row is quiet again.

## What counts as a notice
`sideNotices(workspace, waiting)` in `sideNotices.ts` builds the list from two sources:

1. Everything in Home's Waiting for you lane, which `waitingFor` in `Home.tsx` collects: approvals and
   questions, goals in review, held agent conversations, stopped bots, open incidents, an online box's
   faults not marked seen, budgets
   and a downloaded update. A conversation with several asks is one line, its first ask: each notice has a
   key (`chat:<id>`, `goal:<bot>`, `budget:<id>`) and a key is listed once.
2. Every Health item (`WorkspaceState.health`), errors before warnings.

`sideNotices.test.ts` checks both: one line per conversation, and Health after what waits.

## Why working agents do not count
An agent at work needs nothing from you, and neither does a finished answer. If they made the row grow, it
would be grown most of the day and you would stop looking at it. So growing means one thing: something
waits for you or something is broken. Working agents still show, as the number on the quiet row and as
cards on the Home board.

## When the list is out of sight
The summary sits in the list, so it goes when the list goes: with the sidebar hidden (`look.sidebar` is
`none`) and with the phone's drawer closed. Then the tab strip's sidebar button carries the waiting count
(`listHidden` in `App.tsx`). With only the rail showing, the rail's Home icon has its badges as before.

## A click opens the board
The summary only tells; it has no buttons of its own. A click opens the Home page (`{ page: "home" }`),
where each thing has its buttons in place. While the Home board is on screen the summary stays small
(`boardShown`): the board already says it.
