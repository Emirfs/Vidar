# How does the agent keep notes and rewind?

A long session fills the model's context window. The loop already **compacts** (an extra model call
summarises the older messages, `compaction.ts`), but a summary can lose a detail the agent needed, and
some work fills the window within a single turn. Two tools of the main agent help with that. Both live in
`packages/harness/src/` and only change the agent's own context, so they never ask for approval (tier
`read`).

## 1. Context notes (`notes.ts`)

The `notes` tool is a small notebook: `read` returns it, `write` replaces it whole. It holds at most
16 KB; a larger write is refused with the size, so the agent shortens it and tries again.

The trick is *where* the notebook lives: not in the conversation but at the end of the system prompt,
under "Your notes". The engine rebuilds the prompt whenever the notes change (`showNotes` in
`engine.ts`), so every model call sees them, and a compaction, which only replaces messages, cannot
summarise them away. They sit last so the long stable part of the prompt before them still hits the
provider's prompt cache.

Each write is also reported as a conversation change `{ kind: "notes", text }`. Chats store it as a
`context` row and runs as a `run_context` entry. When a chat or a run starts again after a restart,
`notesFrom(history)` (`conversation.ts`) finds the latest one and the engine puts it back into the
prompt; `toModelMessages` skips these changes, because notes are not messages.

Helper agents get no notebook: they live for one task and answer once.

## 2. Rewind (`rewind.ts`)

Exploring is noisy: ten greps, five file reads, a dead end. Once the agent knows what matters, it calls
`rewind` with a report (up to 8,000 characters), as the only call of its model message: next to other
calls it is refused ("Call rewind alone, …"), because folding would also fold their results away. The
loop keeps the call's result like any other and then folds the turn (`rewoundMessages`):

```text
before:  user "Fix the login bug"
         assistant grep …   → result
         assistant read …   → result
         assistant rewind   → result
after:   user "Fix the login bug

               [You rewound your exploration of this turn. Your report:]
               The bug is in auth.ts:42 …"
```

The report joins the turn's own user message rather than following it, so user and assistant messages
still alternate, which some providers insist on. Nothing is left without a tool result
(`closeOpenToolCalls`). The new conversation goes out as a `compacted` change, so storage and replay
behave exactly as after a compaction, and the timeline shows a `compacted` event with the number of
messages folded.

## 3. When the agent uses them

`prompt.ts` adds one line per tool to the system prompt, only when the agent has that tool this turn (an
agent profile can leave tools out): keep what must not be lost in the notes; rewind after a long
exploration, alone, with everything still needed in the report.
