# What is an LLM call?

Under every agent there is one plain HTTP request, repeated: send the conversation so far, get the
model's next message back. Nothing is remembered between calls. The "memory" of a chat is that the
client sends the whole conversation every time.

## The request, by hand
This is a complete call to Anthropic's Messages API. Every other provider has the same shape with
different field names.

```sh
curl https://api.anthropic.com/v1/messages \
  -H "x-api-key: $ANTHROPIC_API_KEY" \
  -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{
    "model": "claude-haiku-4-5",
    "max_tokens": 512,
    "system": "You are a helpful coding agent.",
    "messages": [
      { "role": "user", "content": "What is 2 + 2?" }
    ]
  }'
```

The answer:

```json
{
  "role": "assistant",
  "content": [{ "type": "text", "text": "4" }],
  "stop_reason": "end_turn",
  "usage": { "input_tokens": 21, "output_tokens": 5 }
}
```

Four things to notice:

| Part | Meaning |
| --- | --- |
| `system` | Instructions that frame the whole conversation. cockpit puts the project folder, OS and the project's `AGENTS.md` here. |
| `messages` | The conversation so far, alternating `user` and `assistant`. To continue, append the answer and your next message and send it all again. |
| `stop_reason` | Why the model stopped: it finished (`end_turn`), ran out of `max_tokens`, or wants to use a tool (`tool_use`, see *What is tool calling?*). |
| `usage` | Tokens read and written. This is what you pay for, or what fills a subscription's limit. |

## Tokens
A token is a piece of a word, roughly 4 characters of English. Because the whole conversation is sent
on every call, **input tokens grow with every turn**. Providers soften this with a *prompt cache*: the
unchanged beginning of the conversation is cheaper to read again (`cache_read` in usage).

## Streaming
Waiting for the whole answer feels slow. With `"stream": true` the server sends the answer in small
pieces (server-sent events) as the model writes it. cockpit uses streaming but shows complete messages.

## Who does this in cockpit
`packages/llm` makes the call through **pi-ai** (ADR 0005), which knows each provider's exact request
format, login and prices. On top, `packages/llm` picks *which account* pays for the call and moves to
the next account when one hits its limit. The agent loop in `packages/harness` decides *what* to send.
