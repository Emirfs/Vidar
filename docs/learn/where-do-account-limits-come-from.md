# Where do the account limits come from?

Open **Settings → Accounts** and expand **Provider quota**. Vidar reads selected response headers on an ordinary model call or a 429. It never opens a billing session to check a gauge. The snapshot belongs to the account that actually made that attempt, including failed attempts before failover. The database retains the last reported snapshot; signing in again clears it.

Anthropic OAuth reports utilization fractions in its [observed 5h/7d header family](https://github.com/fivelidz/claude-pulse/blob/main/docs/RATE_LIMITS.md); these fields are not a public API guarantee. OpenAI OAuth may return [Codex window headers](https://github.com/openai/codex/blob/main/codex-rs/codex-api/src/rate_limits.rs), which already report percentages and supply their own window lengths. If this connection does not return those headers, the dashboard cannot know plan usage. Other providers show unsupported, and local endpoints have no provider plan window. An API token bucket or a retry cooldown is not a subscription allowance.

The timestamp is the last observation, not the time the panel was opened. Values older than 15 minutes or past their reported reset are labeled stale; a reset does not establish 0% usage. A missing window or reset is unknown. The parser does not retain credentials, header dumps, model messages, or inferred balances. This is an account-visibility feature, not a scheduling promise or permission to move capacity between accounts.

## Why a 429 does not always mean the plan is spent

Anthropic sends `anthropic-ratelimit-unified-reset` on every subscription response, not only when the plan refuses a call. `wire/http.ts` therefore treats it as a wait only when `anthropic-ratelimit-unified-status` is `rejected`, and then names the spent window in the error (`[plan limit reached: seven_day]`). A 429 while the plan still says `allowed` is a short-term request limit, typical when several bots call on one login at once: the account is set aside for `BURST_WAIT_MS` (30 seconds), and a call with no other account to switch to sits the wait out instead of failing.

A lock is stored with the account, so it survives a restart. When the service starts, `liftContradictedLocks` (`packages/llm/src/llm.ts`) lifts any lock whose account's last plan report shows room in every window: such a lock came from a short-term 429, not a spent plan. Signing in to the account again lifts its lock too.
