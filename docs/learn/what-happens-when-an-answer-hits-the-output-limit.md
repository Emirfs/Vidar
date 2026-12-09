# What happens when an answer hits the output limit?

Every model call asks for at most so many output tokens (`max_tokens` on Anthropic's wire). When the model
reaches that number it stops mid-word and the provider says so: stop reason `max_tokens`, which Vidar calls
`length`. Two things decide how often that happens and what follows.

## 1. How large the limit is
`outputBudget` (`packages/llm/src/wire/common.ts`) asks for the model's own maximum from the catalog (128,000
tokens for Claude Opus 5.5), unless the prompt leaves less room in the context window. It cannot wait for the
provider to count the prompt, so it estimates it with `estimateContextTokens` (`packages/llm/src/tokens.ts`):
text at about four characters a token, and every image at `IMAGE_TOKENS` (1,600), about what providers bill
for a screenshot.

Images used to count at the length of their base64 data. A screenshot is hundreds of kilobytes of base64 but
about 1,600 tokens, so seven `ui_screenshot` results made a 264k-token chat look larger than a 1M window,
and the budget fell to its floor of 1,024 tokens. With thinking on, 1,024 tokens is not enough for one
sentence: answers stopped mid-sentence and tool calls went out half-written. Compaction
(`packages/harness/src/compaction.ts`) uses the same estimate to choose where to cut.

## 2. What the agent does when an answer is cut
`runTurn` in `packages/harness/src/engine.ts` looks at each answer's stop reason:

- **Cut while writing text.** The cut part stays in the conversation as it is, and a hidden message,
  `CONTINUE_AFTER_CUT`, asks the model to go on exactly where it stopped. The user sees the answer go on in a
  second message. A message the user sent meanwhile goes in instead of the hidden one.
- **Cut while writing a tool call.** The calls finished before it run as usual. The cut call does not run: its
  arguments are incomplete (half a file, broken JSON). Its result is `CUT_CALL`, which asks the model to make
  the call again and split large content into several smaller calls.
- **Cut again and again.** After `MAX_OUTPUT_CONTINUES` (3) continuations in a row, the agent stops going on by
  itself and reports which limit it hit: "The model hit its output limit (4096 tokens) 4 times in a row; its
  answer is cut off." A whole answer in between starts the count again.

A helper agent's cut answer is different: it fails the helper, so the helpers that depend on it do not
start from a half-written result.

## 3. What you see
The error row's text says "output limit", so the app sorts it into the `agent` failure class (see *What
happens when a turn fails?*). When that error is the chat's last word and the chat rests, a **Continue**
button sits next to the fix (`FailureHint` in `apps/desktop/src/RunView.tsx`). It sends "Continue" with this
device's approval mode and thinking level, like a message typed in the box.

The tests in `packages/llm/src/tokens.test.ts` and the "output limit" tests in
`packages/harness/src/engine.test.ts` show each path.
