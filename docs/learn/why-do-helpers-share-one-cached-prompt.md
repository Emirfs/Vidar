# Why do helpers share one cached prompt?

When the agent splits work with the `task` tool, each helper is a new conversation: tools, a system prompt,
one message with its task. The provider's prompt cache reads back a request's beginning cheaply, but only
the bytes that match one it has seen ("Why does saving tokens start with the prompt cache?"). So Vidar builds
every helper's beginning from the same bytes, and only the task message differs (ADR 0063).

## 1. What used to differ
The system prompt began with `You are "find-config"`, so the very first line was different for every
helper. A task's `tools` list also cut the tool schemas down per helper, and the tools come first in the
request. Two helpers shared nothing: each one's first call wrote its whole prompt into the cache, on a
Claude subscription at twice the input price.

## 2. Same head, own message
`helperPrompt(context, access)` in `packages/harness/src/prompt.ts` takes only the folder's rules and
skills and the access (`read`, or `write` with approval). Everything about one helper goes into its first
message, built by `helperBrief`:

```
<system-reminder>
You are the helper "find-config".
Working directory: C:\work\shop
Today's date: 2026-12-21
Your task allows only these tools: read, grep, context_get.
</system-reminder>

Find where the API base URL is configured.
```

Every helper is sent the same tools too: the read set, or the write set with `write: true`. Its `tools` list
now decides what it may *call*. `runHelper` in `engine.ts` stores it as `Agent.callable`, and `performCall`
answers a call outside it with `notAssigned`: "Not run: your task allows only these tools: …". The helper
reads that and goes on.

So the first helper writes the tools and the system prompt into the cache, and its siblings read them.
`engine.test.ts` ("helpers share a cached prefix") builds both helpers' Anthropic bodies with `anthropicBody`
and checks that `tools` and `system` are the same bytes, up to the breakpoint on the system prompt.

## 3. Same place
A cache entry lives with one account, and on OpenAI on the machines one key leads to.

- Helpers try the account the main agent's latest answer came from first (`answeredBy` and `accountFor` in
  `engine.ts`). If that account is limited, rotation picks another, as for any call.
- On OpenAI all helpers of a chat share the key `<chat>:helpers`.

## 4. Limits
- **Four at once.** `runBatch` in `subagents.ts` starts at most `HELPERS_AT_ONCE` helpers; the rest wait in
  order, and `dependsOn` still holds.
- **Sixty calls each.** After `HELPER_CALLS` model calls a helper's tool calls are refused with "answer now".
  If it calls a tool once more, it fails, and the main agent sees why.
- **No harder thinking.** A helper keeps the thinking level its parent turn had when it started
  (`Agent.thinking`).

## 5. The completion review does the same
The review at the end of a planned turn used to be a fresh prompt. Now, when it runs on the conversation's
own model, `completionReview` takes the conversation's next request (`requestOf`) and adds one user message:
`REVIEW_SIDE_TURN`, `REVIEW_INSTRUCTIONS` from `review.ts` and the brief (the owner's words, the plan, the
files). Everything before that message is read from the cache, the same way a summary is written. The test
"the completion review turns a gap into an open step" checks that the review's messages start with the
previous request's messages, byte for byte.

A profile's `reviewer` (or `advisor`) model has no cache of the conversation, so sending it the whole
conversation would cost its full price. That model gets the brief alone, under `REVIEW_INSTRUCTIONS` as its
system prompt, and writes no cache (`cacheLifetime: "none"`).

## 6. The helper list
The conversation list follows each helper's `helper_state` event (`HelperTracker` in
`apps/service/src/helpers.ts`), so a helper still waiting for one of the four places is not shown as working
("How do helper agents show up in the conversation list?").
