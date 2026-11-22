# Model calls go through pi-ai, behind our own `llm` package

The own harness must reach many providers (Anthropic, OpenAI, Google, OpenRouter, GitHub Copilot,
DeepSeek, Kimi, local servers) and log in with subscriptions (Claude Pro/Max, ChatGPT, Copilot) as
well as API keys. `@earendil-works/pi-ai` (MIT, the layer Pi and omp are built on) already has the
wire protocols, OAuth flows, token refresh and cost tables for 40+ providers. Writing those ourselves
would be most of the phase and none of it is what we want to learn. The agent loop, the tools, accounts,
account rotation and budgets are ours.

pi-ai is imported only by `packages/llm` and, for message types, `packages/harness`. Everything else
talks to the `Llm` interface in `packages/llm/src/types.ts`, so pi-ai can be patched or replaced
behind it. Customizing is possible at three levels: our own providers via pi-ai's `createProvider`,
per-request headers and payload hooks, or a fork.

pi-ai keeps one credential per provider. Several accounts on one provider are therefore several
pi-ai `Models` collections, each with a credential store that holds one account's credential.
Secrets live in the OS credential store (`Bun.secrets`: Windows Credential Manager, macOS Keychain,
libsecret), never in SQLite or the repo.

## Consequences
- Subscription logins in a third-party app may conflict with the provider's terms; the risk is the account owner's. API keys carry no such risk.
- A pi-ai upgrade can change behaviour under us; pin its version and upgrade deliberately.
