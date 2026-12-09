# Why do my bots wait their turn, and how do I see how far they are?

Your bots share your model accounts. A subscription login takes only so many requests at once, and a limit
that is hit is hit for every bot on it. So the service decides when each bot may start a turn (ADR 0037). It
also tells you, on the Bots page and beside your chats, what each bot does and how far it is.

## Who decides when a bot works

Every bot is woken by `AgentWaker` (`apps/service/src/agent-waker.ts`). A wake is something like a card handed
to it, its periodic check, its goal, a GitHub event, or a message. Three rules keep the bots from flooding your
accounts:

1. **Two at a time.** Only `MAX_TURNS` (2) bots work at once on their own initiative. A third bot's wake
   waits in line, oldest first, and goes when a turn ends (`#next`). While it waits its state is `queued`
   and `queuePosition` is its place in line. A wake someone asked for never waits: your phone, another
   agent's message, or Start on a card. An agent that writes with `wait` keeps its own turn open until the
   answer comes, so making that answer wait for a free turn could leave both stuck.
2. **A failed turn is retried, not repeated.** When a model call fails, the chat writes an `error` row and
   ends the turn as `idle`. Before this change, a bot with a goal took that as a finished turn. Two seconds
   later it started the next step, hit the same limit, and did it again and again. Now the waker hears the
   chat's messages (`BotManager.chatMessage` → `AgentWaker.chatMessage`). A turn that ends with an error,
   and no tool call or answer after it, has *failed*. The waker reads its class (`classifyFailure`: limit,
   timeout, provider…) and waits:
   - for a limit, until the account the error names frees up (`retryDelay` reads "free in ~N min (…)", or
     "the server asked to wait Ns");
   - otherwise 1, 2, 4… minutes, at most 30.
   Then it sends a `retry` wake: "your last turn stopped on an error… go on from where you stopped". Cards,
   checks and goal steps that come in meanwhile wait and travel with the retry.
3. **It stops instead of trying forever.** After 5 failed turns in a row, the bot is `stuck`, and so is one
   that fails with an error that will not pass by itself (a login, a missing engine). Its own initiative
   holds, and you get an inbox item. **Retry now** (`bot_retry`) starts it again with the count reset.

Goal steps that do nothing also slow down. Two goal turns in a row without a tool call put the next step a
minute later, then 2, 4… minutes, up to 30.

## What the service tells the app

`BotView` (`packages/protocol/src/bots.ts`) carries:

- `turn`: when it started, what woke it, the tool it runs (`doing`) and its plan's progress (from its `todo`
  events);
- `typicalTurnMs`: the median of its recent turns;
- `failure`: class, message, attempts, `retryAt`, `gaveUp`;
- `queuePosition`.

## How "about 5 min left" is worked out

`botProgress` (`apps/desktop/src/botWork.ts`, with tests) turns that into words:

- With a plan: time so far ÷ steps done × steps left. Two of five steps in ten minutes means about fifteen
  more.
- Without one: its usual turn length less the time so far.
- A turn that has run past its usual length says "taking longer than usual" instead of a time.

It is an estimate from what the bot reported, not a promise.

## Where you see it

- **Bots › At work** (`BotsAtWork.tsx`): one card per bot, ordered with the ones that need you first. Each
  card shows its progress, what woke it, the approvals it waits on (Allow / Deny right there), its question
  (Answer opens the chat), and why it stopped. Buttons: Retry now, Stop turn, Pause / Resume, Turn on /
  off, and Message, which opens a line that sends it one. You never have to open the bot's chat. Bots that
  are off with nothing waiting fold into one list at the end ("8 off"), one line each with Message, Turn on
  and its conversation. The line under the page title counts them all: how many work on their own, how many
  are busy now and how many need you.
- **The agents panel beside a chat** (`AgentFollow.tsx`): when your chat writes to a bot or another chat,
  that agent's card shows the same lines. For a chat or run that is not a bot, `threadProgress` reads them
  from its thread: the turn starts at its latest message, and the plan is its latest one.
