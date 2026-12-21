# How does the agent plan, ask and remember?

The agent loop ("How does the agent loop work?") calls a model and runs tools. On top of that loop the
`vidar` engine has six helpers that make long work possible. They live next to the loop in
`packages/harness/src/` because each one needs the loop itself, not just a file or a command.

## 1. Rules and skills (`context.ts`, `prompt.ts`)

Before the first model call the engine looks for **rules**: `AGENTS.md` and `CLAUDE.md` in the run's
folder, then in its parent, and so on up to the root of the drive. The nearest file comes first in the
system prompt, because rules close to the code are the most specific. All rules together are capped at
30,000 characters; a `CLAUDE.md` that repeats its `AGENTS.md` word for word is left out.

**Skills** are folders with a `SKILL.md`, looked for in `<folder>/.vidar/skills`,
`<folder>/.claude/skills`, `~/.vidar/skills` and `~/.claude/skills`, in that order (the first skill
with a name wins). Only each skill's name and description go into the prompt, read from the file's front
matter:

```text
---
name: review
description: Reviews a change before merge.
---
```

When a task matches, the model calls the `skill` tool to load the whole `SKILL.md` (or another file of
that skill). That keeps the prompt short however many skills are installed.

## 2. The plan (`todo.ts`)

The `todo` tool holds the model's plan: `items` replaces the list, `mark` changes steps by number
(`{ item: 2, status: "done" }`). After each change the engine emits a `todo` run event with the whole
list. The run view shows the latest one pinned above the timeline, so you see at a glance where the
agent is. The tool also returns the list to the model, which keeps it honest about what is done. The loop
does not let the agent end a turn with steps still open: see "Why does the agent not stop with steps of
its plan left?". Each step also names where it shows up and how it will be checked, and becomes done only
with proof: see "How does the agent move through its gates?".

## 3. Questions (`questions.ts`)

Sometimes only you can decide. The `ask` tool sends a `question` event (question, options, whether you
may type) and the run goes `waiting`, exactly like an approval. The run view shows the question with a
button per option and a text field; Ctrl+K lists the options too. Your click sends
`run_reply_question`; the engine emits `question_answered` and hands the answer to the model as the
tool's result. Stopping the run cancels the question: the model gets "stopped before the user answered".

## 4. Checkpoints (`checkpoints.ts`)

Every tool calls `beforeWrite(path)` right before it changes a file. The first time in a turn that a
file is touched, the engine keeps its bytes (or notes that it did not exist). When the turn ends it
compares them with the file now and, if anything changed, emits a `checkpoint` event: the turn number and
each file as `added`, `modified` or `deleted`.

The run view shows that list with **Undo changes of this turn**. It sends `run_undo`, which writes the
old bytes back and deletes files the turn created. Undoing a turn also undoes every later turn first,
newest first, because later changes were made on top of it. The engine then tells the model, in front
of your next message, which files went back.

Limits, on purpose:

- Snapshots live in the engine's memory. When the run ends, or the service restarts, undo is gone.
- One run keeps at most 64 MiB of snapshots; past that the oldest checkpoints are dropped.
- Files the `shell` tool changes are not seen: a command does not say which files it touches.
- Undo works only while the run is idle, never in the middle of a turn. It overwrites what you changed
  in those files since, which is why the button asks first.

## 5. Compaction (`compaction.ts`)

Every model call reports how many tokens its prompt used. Before the next call the loop adds a rough
estimate of what came since (the answer and the tool results just added). When that passes 75% of the
model's context window (from the model list, 128,000 if unknown), the call first **compacts**:

```text
[user, assistant, result, assistant, result, …, assistant, result]
        older part ──────────────┘ └── kept part (≈ 25% of the window)
```

The cut always falls right before a user or an assistant message, never between a tool call and its
result. One extra model call, without tools, reads the older part as a plain transcript and writes a
summary with fixed sections (goal, instructions, done, files and facts, decisions, open work). The
summary, the current plan and, when needed, your latest message word for word replace the older part.
A `compacted` event shows as a divider in the timeline. When the provider refuses a call as too long
anyway, see "What happens when the conversation does not fit?".

## 6. Helpers (`subagents.ts`)

The `task` tool starts **helper agents**: each gets its own fresh conversation, a prompt the main agent
wrote, and the same model and account. Helpers whose prerequisites are done run side by side, four at most;
each has 60 model calls before it must answer. By default they get only the
tools that need no approval (read, search and the like); with `write: true` they also get the tools
that change files, and every change still waits for your approval in the parent run. A helper's `tools`
list limits what it may call, not what it is sent, so all helpers share one cached prompt
("Why do helpers share one cached prompt?"). Their tool calls
appear in the run's timeline tagged with the helper's name. They cannot ask you questions, plan, or start
helpers of their own. The `task` tool returns each helper's final answer to the main agent, which is the
only one that talks to you.

One `task` call can include both independent work and handoffs. Give each helper a unique name and
list any prerequisites in `dependsOn`, naming earlier entries. For example, `review` can depend on
`locate` while `docs` runs independently. `review` gets the final answer from `locate`, not its tool
history or the findings from `docs`. It starts as soon as the answer and a worker slot are available.
A failed prerequisite blocks its descendants without making a model call; independent work continues.
Unknown, duplicate helper names and forward references are rejected before any helper starts.

An assignment may specify `tools: ["read", "grep"]` to send just those schemas or `tools: []` to reason
without tools. The child cannot invoke tools outside that set. Asking for an unavailable tool (for
example `shell` without write access) fails that assignment before it makes a model call. A child
without the `skill` tool still sees the project's rules, but not a catalog of skills it cannot load.
A tool-free assignment gets the evidence in its task and the applicable project rules, not the shell environment, file-editing procedure or an instruction to cite lines it cannot read. The parent is still responsible for supplying enough evidence.

The **Agent work** diagram in chats and runs shows one row per helper. Follow the lines from
the main agent or earlier rows to see the handoffs. The state is reported by the scheduler; it
is not guessed from tool activity. Token counts include input, cache reads/writes and output
reported by that helper's model calls. They are not billed spend. The batch ID keeps two calls
with identically named helpers apart when the desktop reconstructs the graph from stored events.
