# How does the agent ask several questions at once?

When the agent cannot decide something alone, it calls its `ask` tool and waits. Often it has more than
one thing to ask: which database, how many retries, whether an old endpoint stays. Written as one numbered
question, all three would share a single answer box, so the user would have to answer them in one line.

## One call, one set

The `ask` tool (`packages/harness/src/questions.ts`) takes either `question` for one question or
`questions` for two to five. Each question in the list has its own options and its own `allow_text`.

For a list, the tool picks a set id and asks every question at the same time through the engine's
`askQuestion` (`packages/harness/src/engine.ts`). Each becomes its own `question` run event with a `set`
field: the shared id, the question's place (`index`, from 0) and how many there are (`count`). The tool
waits for all of them (`Promise.all`) and then gives the model one result:

```
The user answered:
1. Which database should the new service use?
   → Postgres
2. How many retries before a job counts as failed?
   → 3
```

Because each question is still a normal `question` event with its own id, nothing else had to change to
answer it: `run_reply_question` and `chat_reply_question` answer one question at a time, and the run stays
`waiting` until the last one is answered.

## The card

The desktop app (`apps/desktop/src/RunView.tsx`) groups the events by `set.id` while it indexes a thread
(`indexEvents` → `questionSets`). The card is drawn at the first question of the set; the others draw
nothing. Each question gets a numbered row with its options as chips and its own field. Picking a chip or
typing fills that question's draft; "Send 3 answers" sends one reply per question. A lone question works
as before: one click on an option answers it.

Once everything is answered, the card folds into the thread's log as "question → answer" lines.

## Elsewhere

Telegram, WhatsApp and voice calls still ask one question at a time. They read `set` only to say where a
question stands: "asks (question 2 of 3)".
