# What does the advisor do?

The advisor is a second model that looks over the agent's shoulder. When the agent is about to change
files or run a command, the advisor reads what led there and says whether it sees a problem. It never
acts itself: it has no tools, it only writes findings that show up on the run's or chat's timeline.

It is switched on per agent profile: a profile with `advisor: provider/model` in its front matter
(see "Agent profiles") gets one. The code is `advise()` in `packages/harness/src/advisor.ts`.

## What it sees
One model call, built from three things:

- the user's last request, so it knows what the agent is supposed to do;
- the last 12 messages of the conversation, each cut short (tool output to 600 characters), because
  the end of the conversation is what explains the next step and a long transcript costs money;
- the calls about to run: tool name, call id and arguments (cut to 2,000 characters).

The call goes to the advisor model with the run's or chat's `sessionId`, so the ledger counts its
cost under the same run or chat.

## What it answers
The system prompt (`ADVISOR_SYSTEM_PROMPT`) asks for JSON and nothing else:

```json
{ "advice": [{ "level": "blocker", "text": "This deletes the migrations folder.", "callId": "w1" }] }
```

| Level | Meant for |
| --- | --- |
| `nit` | a small improvement |
| `concern` | a likely mistake or a risky step worth knowing about |
| `blocker` | damage: lost work or data, a security problem, a change clearly against the request |

An empty list is the normal answer: most steps are fine.

## Reading the answer carefully
Models do not always follow the format, so `advise()` is forgiving about the wrapping and strict
about the content:

- It takes the text from the first `{` to the last `}`, so code fences or a sentence around the JSON
  do no harm.
- An entry with an unknown level or no text is dropped.
- A `callId` is kept only if it names one of the pending calls; a made-up id would point at nothing.
- At most 5 findings, each at most 500 characters.

If the call fails (a wrong model, no usable account) or the answer is not readable, `advise()` returns no
advice plus the reason, and the engine shows one error per turn: "The advisor (…) could not review: …;
calls ran without review." A stopped call is just no advice. The advisor can never make a run fail.

## What you see
Each finding becomes an `advice` run event. The timeline shows it as a small card (`AdviceCard` in
`apps/desktop/src/RunView.tsx`): the level (*Nit*, *Concern*, *Blocker*), the text, and the tool and
its arguments when the finding names a call. A blocker card is red. Chats show the same card, since
they share `EventCard`.

A blocker on a pending call also changes what the agent loop does: that call waits for your approval
even when the approval mode would have let it run on its own.
