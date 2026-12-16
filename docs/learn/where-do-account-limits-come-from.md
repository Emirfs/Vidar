# Where do the account limits come from?

Open **Settings → Accounts** and expand **Provider quota**. Two sources write the same snapshot.

The plan's usage endpoint, the one Claude Code's `/usage` reads: `GET https://api.anthropic.com/api/oauth/usage` with the login's bearer token and the `anthropic-beta: oauth-2025-04-20` header (Claude Code's own binary names this path and these fields; [a community reference](https://github.com/rohanprichard/claude-overnight/blob/main/docs/oauth-usage-endpoint.md) documents both answer shapes). It answers `five_hour`, `seven_day` and `seven_day_opus`/`seven_day_sonnet` with `utilization` (0–100) and `resets_at`, or a newer `limits[]` list (`session`, `weekly_all`, `weekly_scoped` with `percent`); `usage.ts` reads both. ChatGPT logins have no such endpoint: Vidar signs in with "Sign in with ChatGPT", whose token Codex's `wham/usage` refuses, and OpenAI offers no other way to read plan usage ([openai/codex#54219](https://github.com/openai/codex/issues/54219)). The Usage page lists such a login under "Plans Vidar cannot read" with what Vidar itself used through it this week. `PlanUsagePoller` in the service reads every Claude login every five minutes, 30 seconds after a known window resets, and when ↻ is pressed; it is not a model call and costs nothing. An endpoint that refuses a login is left alone for six hours (a 429 for as long as it asks), and the failure is written to the log once. Because the endpoint counts every use of the plan, Claude Code or the Claude app used outside Vidar shows within minutes.

Response headers on an ordinary model call or a 429 update the snapshot between readings. The snapshot belongs to the account that actually made that attempt, including failed attempts before failover. The database retains the last reported snapshot; signing in again clears it.

Anthropic OAuth reports utilization fractions in its [observed 5h/7d header family](https://github.com/fivelidz/claude-pulse/blob/main/docs/RATE_LIMITS.md); these fields are not a public API guarantee. OpenAI OAuth may return [Codex window headers](https://github.com/openai/codex/blob/main/codex-rs/codex-api/src/rate_limits.rs), which already report percentages and supply their own window lengths. If this connection does not return those headers, the dashboard cannot know plan usage. Other providers show unsupported, and local endpoints have no provider plan window. An API token bucket or a retry cooldown is not a subscription allowance.

The timestamp is the last observation, not the time the panel was opened. Values older than 15 minutes are labeled stale; a window past its reported reset shows as started over with no share, never its old one, since a reset does not establish 0% usage. A missing window or reset is unknown. The parser does not retain credentials, header dumps, model messages, or inferred balances. This is an account-visibility feature, not a scheduling promise or permission to move capacity between accounts.

## Why a 429 does not always mean the plan is spent

Anthropic sends `anthropic-ratelimit-unified-reset` on every subscription response, not only when the plan refuses a call. `wire/http.ts` therefore treats it as a wait only when `anthropic-ratelimit-unified-status` is `rejected`, and then names the spent window in the error (`[plan limit reached: seven_day]`). A 429 while the plan still says `allowed` is a short-term request limit, typical when several bots call on one login at once: the account is set aside for `BURST_WAIT_MS` (30 seconds), and a call with no other account to switch to sits the wait out instead of failing.

A lock is stored with the account, so it survives a restart. When the service starts, `liftContradictedLocks` (`packages/llm/src/llm.ts`) lifts any lock whose account's last plan report shows room in every window: such a lock came from a short-term 429, not a spent plan. Signing in to the account again lifts its lock too.

## Whose windows does the row under a chat show?

The chosen account's, when the chat has one. Under Automatic it is the account that answered the chat's latest call: Vidar's engine names it in its `model` event (`accountId`), the service keeps it as `ChatSummary.answeredBy`, and the usage row reads that account's windows. Before, Automatic showed whichever account of the provider reported last, so a bot working on the other login moved the numbers of every chat. The bots' pacing (`quotaOf` in `server.ts`) reads the same account.

A new chat that takes "the latest chat's model" (a device's chat, a device's bot, a gateway's first chat, a drafted Jira comment) takes only the model. The account chosen in one chat stays with that chat; the others use the provider's rotation, so one pick no longer pins every bot to the same login.

## Why bots no longer crowd one login

Under failover every call goes to the first usable account. When several bots call at once, that login draws short-term 429s although its plan has room. `serve` in `llm.ts` now counts the calls each account is serving: a login already serving `PARALLEL_PER_ACCOUNT` (3) goes after the provider's idle accounts, so the extra call takes the next one, and failover goes back to the first account once it is free. A chosen (pinned) account still goes first.

A 429 that came without a wait or plan header used to lock the account for 15 minutes as "hit its usage limit". `shortTermLimit` looks at the account's plan report from the same response (or one under 15 minutes old): when every window is below 100 % and the provider did not say "plan limit reached", the lock is the 30-second burst wait and the chat's note says "hit a short-term request limit (its plan still has room)".
