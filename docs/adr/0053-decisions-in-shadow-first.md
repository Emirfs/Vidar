# Decisions in the loop are asked in shadow first

Some choices in Vidar's loop could be made by a fast, cheap judgment instead of a fixed rule or a full model
call: whether a shell command only reads, which parts of a long output the agent needs, whether a cheaper
model in a prewalk turn should hand back. Decision models (a "System One" model such as TypeSafe's Jev,
reached through OpenRouter's Decisions API) answer such a typed question with a probability in a fraction of a
second, for a fraction of a cent.

A published harness that let such a model choose tools before its thresholds were tuned lost 19 points of
success, and the one end-to-end trial of filtering tool output below the size limit ended worse than no
filter. Thresholds taken from someone else's setup do not carry over.

## Decision

- **One call, `decide()`** (`packages/llm/src/decide.ts`): a state, a typed question (yes/no, or a choice of
  named options), back an answer and its probability. Backends in order: the loop's exact rules, a decision
  model (`Llm.decisions`, OpenRouter's `POST /api/v1/decisions`), a cheap chat model asked for JSON. The first
  answer wins; none, or all failing, is no decision.
- **Shadow first, everywhere.** The three points (`packages/harness/src/decisions.ts`) ask beside the work and
  record the answer; the loop does exactly what it did before. A decision may act only in a later change, at a
  threshold read from these records (`bun run decisions`), and only to save something (a card, characters,
  a model call), never to grant a right the approval mode does not.
- **Records are not run events.** They go to `decisions.jsonl` in the data folder, not into the timeline: a new
  `RunEvent` kind would break every installed client that parses the timeline, and the records are for
  tuning, not for the owner's thread.
- **Off by default; the owner turns it on** (`VIDAR_DECISIONS`): the state holds the owner's words and tool
  output, and with it on that goes to a third provider.
- **Fail safe.** A decision that fails, times out or answers outside its question is no decision; the work
  never waits for one.

## Consequences

- Turning a decision into behaviour is its own change, with its threshold from the records and the eval set
  to show nothing was lost.
- The Decisions API's request shape is OpenRouter's documented one; TypeSafe's own `POST /v1/systemone` is not
  used, so one OpenRouter account serves both chat and decision models.
