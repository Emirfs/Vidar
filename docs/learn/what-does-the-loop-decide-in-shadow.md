# What does the loop decide in shadow?

Three small judgments in Vidar's loop could one day save an approval card, a model call or a few thousand
characters of context. Before any of them is allowed to change what the agent does, the loop asks them on the
side and writes down the answers. That is **shadow mode**: asked, recorded, ignored.

## One question, three ways to answer it

`decide()` in `packages/llm/src/decide.ts` takes a **state** (text the decision may look at) and a
**question** with a fixed answer space: yes/no, or one of named options. It returns an answer and how sure it
is (0 to 1). It tries its backends in order and takes the first answer:

1. **Rules** of the loop itself, exact and free (a part of an output with an error line in it is needed).
2. **A decision model** such as TypeSafe's Jev, through OpenRouter's Decisions API (`Llm.decisions` in
   `llm.ts`). It writes no text; it returns typed answers with probabilities, usually in well under a second.
3. **A cheap chat model** asked to answer with one JSON object (`chatBackend`).

A backend that fails, or answers outside the question, is skipped; when none answers, there is no decision.

## The three points

| Point | When it is asked | The question | What it is checked against later |
| --- | --- | --- | --- |
| `command` | a `shell` call the command rules cannot place (`unknown`) | read, risky or ordinary? | the owner's approval, when there was one |
| `output` | a tool output over 16 000 characters, whose middle is archived (`budgetedOutput`), cut into parts of about 2 000 characters; never one part alone | does this part hold what the agent needs for what it said it is doing? | whether the agent brought the archive back with `context_get` |
| `prewalk` | after a prewalk hand-off, a test command fails or the cheaper model repeats a call | should the planning model take the turn back? | (distribution only for now) |

The state of each question holds the agent's own words before the call (its intent) and the owner's latest
message, because a part of an output only matters relative to what the agent is looking for.

`ShadowDecisions` (`packages/harness/src/decisions.ts`) asks without waiting: the tool call goes on at once,
and the answer is written when it comes. Nothing in the loop reads it.

## Turning it on

It is off. The owner turns it on in the service's local settings, then restarts the service:

```sh
VIDAR_DECISIONS=jev            # rules, then Jev (needs an OpenRouter account in Vidar)
VIDAR_DECISIONS=jev,chat       # … then a cheap chat model:
VIDAR_DECISIONS_CHAT_MODEL=anthropic/claude-haiku-4-5
VIDAR_DECISIONS_JEV_MODEL=typesafe/jev-1.14   # the default
```

With it on, each decision's state goes to that provider. Records are appended to `decisions.jsonl` in the data
folder.

## Reading the records

`bun run decisions` (`decisionReport` in `decisions-report.ts`) prints per point what was asked and who
answered, then for each threshold what the decision would have done:

- **output:** how many parts and characters would have been left out, and how many of them belonged to an
  output the agent later brought back (counted strictly: every part of it). That last number must be 0 at
  the threshold chosen.
- **command:** how many commands would have been called `read` though the owner denied them. Also 0.

Those thresholds, from Vidar's own records, are what a later change may use. ADR 0053 says why it starts this
way.

## Not tried yet

These have run with scripted backends in tests only. No real Jev call has been made (no OpenRouter key was
checked), so the request shape follows OpenRouter's documentation and has not been seen working end to end.
