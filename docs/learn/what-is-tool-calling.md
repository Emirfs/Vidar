# What is tool calling?

A language model only produces text. It cannot open a file or run a command. **Tool calling** is
the agreement that lets it ask *us* to do those things: we describe some tools, the model answers
with a structured request instead of prose, we run the tool, and we send the result back.

## 1. We describe the tools
Every model call carries a list of tools. Each one is a name, a sentence about what it does, and a
**JSON Schema** of its arguments. This is the `edit` tool as cockpit sends it
(`packages/harness/src/tools.ts`):

```json
{
  "name": "edit",
  "description": "Change part of an existing file: replaces old_text with new_text. …",
  "parameters": {
    "type": "object",
    "properties": {
      "path": { "type": "string" },
      "old_text": { "type": "string" },
      "new_text": { "type": "string" }
    },
    "required": ["path", "old_text", "new_text"]
  }
}
```

The model was trained to read such descriptions. The schema is how it knows that `edit` needs three
strings and what they mean.

## 2. The model answers with a tool call
When the model decides it needs a tool, its answer contains a **tool call** block next to (or
instead of) text:

```json
{ "type": "toolCall", "id": "toolu_01", "name": "edit",
  "arguments": { "path": "note.txt", "old_text": "beta", "new_text": "BETA" } }
```

Nothing has happened yet. It is only a request. Each provider has its own wire format for this
(Anthropic says `tool_use`, OpenAI says `function_call`); `packages/llm` turns all of them into this one
`ToolCall` shape, so the harness never sees the difference (ADR 0009).

## 3. We run it, or refuse to
The harness checks the arguments against the schema (`validateArguments` in `packages/harness`), checks
that the path stays inside the project, and then runs the tool. Tools that change something
(`write`, `edit`, `shell`) first ask the user with an approval card.

Whatever happens, the model gets an answer. If the edit worked, it hears so; if `old_text` matched
twice, or the user said no, it gets an **error result** that explains why. A wrong call is not a
crash: it is information the model uses for its next attempt.

## 4. We send the result back
The result goes into the conversation as a `toolResult` message with the same id as the call:

```json
{ "role": "toolResult", "toolCallId": "toolu_01", "toolName": "edit",
  "content": [{ "type": "text", "text": "Edited note.txt (-1 +1 lines)." }], "isError": false }
```

Then we call the model again with the whole conversation, including its own tool call and our
result. It reads the result and decides what to do next: another tool call, or a final answer.
That repetition is the agent loop, explained in "How does the agent loop work?".

## Why the model cannot cheat
The model never touches the computer. It can only *ask*, and the harness decides what a request is
allowed to do: which tools exist, which paths are inside the project, which calls need the user's
yes. Everything the model learns about the files comes back through tool results that we wrote.
