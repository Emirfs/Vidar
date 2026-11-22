# cockpit talks to model providers itself

Supersedes ADR 0005 (provider layer on pi-ai). Decided at the user's request: cockpit depends on no other
agent's model library.

`packages/llm` owns the whole path to a model: its conversation types (`messages.ts`), a client per wire
protocol (Anthropic Messages, OpenAI-compatible chat completions, Google Gemini) with streaming, the model
catalog with prices, and the subscription logins (OAuth). Accounts, rotation, limits and secrets stay where
they are.

## Consequences

- No third-party agent library sits between cockpit and a provider; a provider change is fixed here.
- Wire protocols and login flows are cockpit's to maintain: each provider's documented API, and the
  public login flows the providers' own tools use.
- The model catalog (ids, context windows, prices) is cockpit's data file and needs updating when
  providers add models.
- Everything outside `packages/llm` imports only `@cockpit/llm` types; tests script answers with
  `@cockpit/llm/testing`.
