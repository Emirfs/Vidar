# What happens when an account hits its limit?

Every model call of cockpit's own agent goes through `call()` in `packages/llm/src/llm.ts`. It does not stop at the first account that says "429" or "usage limit".

1. **Pick the accounts to try.** `serve()` takes the provider's usable accounts in rotation order (`rotationOrder`: failover keeps the user's order, spread takes turns). If the chat or run is pinned to one account, that account goes first, unless it is limited or needs a login right now; then it is left out and the call starts on the next one. Pinning is a preference: the chat keeps its pin, and the pinned account is first again once its limit has passed.
2. **Try them one by one.** Each attempt streams into a buffer. If the provider answers with a limit error before any text arrived, `classifyFailure` (`packages/llm/src/failures.ts`) marks the account limited until the time the provider gave, `onSwitch` tells the caller, and the next account is tried. Once text has reached the user, the call never switches; the account is only marked.
3. **Fall back to another provider.** When no account is left, `drive()` looks up the provider's fallback model (Settings › Accounts › "When every … account is limited", stored by `provider_fallback_set`). If there is one, `onFallback` reports `All "Anthropic" accounts hit their limits; switched to openai/gpt-5.5.` and the same steps run on that provider. The chain stops at a provider it already tried, so two providers pointing at each other end with an error listing both. The conversation is converted for the new provider by `cleanHistory` (`packages/llm/src/wire/common.ts`), and thinking effort is sent only if the new model accepts it (`thinkingFields` in `thinking.ts`).
4. **Tell the user.** The engine (`callModel` in `packages/harness/src/engine.ts`) turns those callbacks into a `model` event with `switched: true` and the reason. Runs show model events; a chat (`ChatManager`, `apps/service/src/chats.ts`) adds the reason as a note under the conversation.

If nothing can answer, the error starts with "No Anthropic account could take this request" or "… is usable right now"; `classifyFailure` in `packages/protocol/src/failures.ts` files it as a `limit` failure, whose fix is to wait or add another account.

Accounts are told apart by their names, in the Account picker, the status bar's plan windows and the
reasons a call switched ("Account "Work" hit a limit…"). Two logins often both arrive as "Personal", so
each row in Settings › Accounts has **Rename** (shown on hover). It sends `account_rename`, and the
service calls `Llm.rename` (`packages/llm/src/llm.ts`). That changes only the label: the key or login, the
order and every chat or run pinned to the account stay as they were.
