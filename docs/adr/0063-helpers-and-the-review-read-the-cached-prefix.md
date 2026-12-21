# 0063. Helpers and the completion review read a cached prefix

Status: accepted (2026-12-21)

## Context

ADR 0062 made the main agent's prompt the same bytes for a whole conversation. The work beside it still
started cold:

- **Helpers** (`task` tool). `helperPrompt` began with `You are "<name>"`, then the working directory and the
  date. A task's `tools` list narrowed the schemas each helper was sent, so two helpers with different lists
  differed in the tools, the first part of Anthropic's prefix. No two helpers shared a cached byte: each first
  call read nothing from the cache and wrote a new entry for the whole prompt. On OpenAI each helper had a key
  of its own (`<chat>:helper-<n>`, ADR 0061). Every ready helper started at once, with no cap and no limit on
  its calls. Helpers went to whatever account rotation picked, while the cache they could read lived on the
  account the parent's call went to.
- **The completion review** (ADR 0041 §5) was one call on a fresh prompt (`REVIEW_SYSTEM_PROMPT` plus a
  brief), sent with `cacheLifetime: "none"` and its own key. It read none of the conversation it was judging,
  and paid full price for what it sent.

omp gives a subagent the parent's static prompt blocks with the per-spawn text last, "so spawns of the same
agent share the static prompt prefix as a cache hit" (`task/executor.ts`), routes side requests under the
parent's session, caps concurrency and requests per subagent, and caps a child's effort at its parent's. Its
summaries and handoffs are side requests on the cached prefix. Following ADR 0010, the ideas are taken and
the code is our own.

## Decision

### 1. One system prompt and one tool set per access level

`helperPrompt(context, access)` holds nothing about one helper: who helpers are, the computer and its shell,
the tool rules, the access rule (read, or write with approval), the answer rules, the call budget, and the
folder's rules and skills. Every helper with the same access gets the same bytes. What is its own goes in its
first message, as a `<system-reminder>` in front of its task (`helperBrief`): its name, the working directory,
today's date, and the tools its task allows when it limits them.

Every helper is sent the same tools: the read set, or the write set with `write: true`, filtered by the
turn's profile as before. A task's `tools` list now limits what the helper may **call**: a call outside it is
refused with a result that names the allowed tools (`notAssigned`), and the helper goes on. `context_get`
stays callable whenever the list is not empty, so what the loop archived stays within reach. A name outside
the set (`shell` for a read-only helper) still fails the helper before it starts. `[]` means no tool calls,
not no tools.

### 2. One key and the parent's account

On OpenAI, a session's helpers share `<session>:helpers` as `Context.cacheKey`, apart from the session's own
key: their prefixes now match each other, not the chat's. Each helper's calls try the account the main agent's
latest answer came from first (`answeredBy`), when the helper's model is on that provider. It is the
preference `CallRequest.accountId` already gives: a limited account, or one that needs a login, gives way to
the provider's rotation.

### 3. Caps

- At most `HELPERS_AT_ONCE` (4) helpers of one `task` call run at once; the others wait in order, and a
  helper still starts only once its `dependsOn` helpers are done. `task` runs alone, and code mode cannot call
  it, so one call's cap is the session's.
- Each helper has `HELPER_CALLS` (60) model calls. The 60th call's tool calls are refused with
  `HELPER_BUDGET_SPENT`, which asks for the answer; if the next call still calls tools, the helper fails.
- A helper's thinking is its parent turn's when it starts (`Agent.thinking`). It never thinks harder than
  that turn, a steer that raises the level reaches only the main agent, and every call of the helper sends
  the same level, so its own cache holds.

### 4. The completion review is a side turn on the conversation's own model

When the reviewer is the conversation's model, the review is the conversation's next request (`requestOf`:
its system prompt, tools, messages, thinking and cache settings) with one more user message:
`REVIEW_SIDE_TURN` (not the user, do not call tools, do not go on with the work), `REVIEW_INSTRUCTIONS` (the
former system prompt's rules) and the brief. It goes to the parent's account. Its cache lifetime and key are
the conversation's, so it reads everything before its own message from the cache, as a summary does. Its
answer does not join the conversation; its gaps come back as before.

A profile's `reviewer` or `advisor` model has no cache of the conversation: sent the whole conversation, it
would pay full price for all of it. It gets the brief alone, with `REVIEW_INSTRUCTIONS` as its system prompt,
`cacheLifetime: "none"` and the key `<session>:review`, as before this decision.

### 5. The helper list follows each helper's state

`HelperTracker` (`apps/service/src/helpers.ts`) lists a helper when its `helper_state` says `working`, not
when the `task` call names it, so a helper waiting for a place or a prerequisite is not shown as working. Its
`done`, `failed` or `blocked` state ends it; the call's result ends any still working. No protocol change.

## Consequences

- Sibling helpers' first calls read the tools and system prompt (an estimated 9k tokens with the read set,
  from character counts) that the first of them wrote, instead of each writing its own; the test
  "helpers share a cached prefix" in `engine.test.ts` shows the bytes match. A helper with a short `tools`
  list now sends the whole set; that costs cache reads, not writes.
- A helper may waste a call on a tool its task does not allow; the refusal tells it which ones it has.
- On the conversation's model the review pays a cache read for the conversation plus its brief, instead of
  the full price of its brief. Another reviewer model costs what it cost before.
- On the conversation's model the review sees the whole conversation, not only the brief. Its instructions
  tell it to judge the plan and proofs against the owner's words, and not to go on with the work.
- ADR 0061 §4's key `<session>:helper-<n>` is replaced by `<session>:helpers`; the review uses the
  conversation's key on its model and `<session>:review` on another.
- A helper that never started (its batch was stopped while it waited) is never listed.
