# How does the thread fold an agent's turn?

An agent's turn used to show as every event it produced, one card each: a "Thought" fold per model call,
a tool row per call, an answer between them, a checkpoint card at the end. A turn with ten calls was a long
column the reader had to scroll past to reach the answer. Now each turn is one block: what it thought, what
it did, what it said, and which files it changed.

## Finding the turns
The service still stores every event as it came (ADR 0003); folding is rendering only. `foldTurn` in
`apps/desktop/src/turnFold.ts` walks the rows the thread shows, in order. A row that starts a turn (the
user's message, or a `wake` for a device agent or a bot) stays as it is; every row after it, up to the next
one, belongs to one agent turn. The function is generic: a chat passes its messages (with board news
already folded by `foldNews`), a run its stored events, each with a small `read` function that says what a
row is (`chatRow` in `Conversations.tsx`, `runRow` in `RunView.tsx`).

Inside a turn the rows are sorted into:

- **thoughts**: every `thinking` event, one fold for all of them. The harness emits one per model call
  with `ms`, the time the call took (`engine.ts`); the fold adds up the main agent's, so "12 sn düşündü"
  is the whole turn's thinking. Helpers' thoughts show in the fold too, tagged with their name, but their
  time is not counted. Claude Code and omp send thoughts without a time: the fold then just says
  "Düşündü".
- **steps**: every tool call, with its result. Results are not rows of the thread, so `toolResults` maps
  each call to its result and when it arrived; a step's time is `tool_result.at − tool_call.at`. Text the
  agent wrote between calls ("Reading the file first.") goes into the steps too, so the fold reads as the
  story of the work.
- **rest**: what shows as it is, below the folds: the answer after the last call, approval and question
  cards, notes and errors.
- **checkpoints**: the turn's changed files.

A failed call or an error marks the turn `failed`; the last turn of a busy conversation is `live`. Either
one opens its folds, so a failure or the work in progress is never folded away.

## Drawing a turn
`AgentTurn` in `apps/desktop/src/Turns.tsx` draws the block. Each tool row has a verb for its kind
(`toolKind`: Okudu, Aradı, Düzenledi, Çalıştırdı; another tool shows its own name), its main input in
mono, and its time. An edit is a card: `editDiff` reads the change from the call's input (Vidar's
`old_text`/`new_text`, Claude Code's `old_string`/`new_string` or MultiEdit list, anchored `ops`, or a
written file's `content`) and shows up to eight lines; `editCounts` takes the tool's own "(-3 +9 lines)"
when its result says it.

The file chips come from the turn's `checkpoint`. When a turn ends, the harness's `Checkpoints.endTurn`
compares each file it changed with the copy it kept from before the turn; `lineCounts` counts the lines
added and removed (common lines at both ends dropped, then the longest common run of the middle), so a chip
reads `mqtt_link.c +9 −3`. Binary files get no counts. A click on a chip opens the changes in the right
panel on that file (see [how-does-the-right-panel-show-what-a-chat-changed.md](how-does-the-right-panel-show-what-a-chat-changed.md));
the undo link puts the files back as before.

## Thinking while it happens
Stored thoughts arrive when a model call ends. While it runs, the service streams them in `agent_stream`
frames, which `useStream("chat:<id>")` hears without redrawing the thread (see
`why-a-streaming-answer-redraws-only-itself.md`). `LiveThinking` shows them at the end of the thread with
"Düşünüyor… 0:08", the clock starting when the first piece arrived; once the answer starts streaming it
folds to how long it thought, and the stored thought replaces it.

## Fold, open or hidden
The look settings set `data-thinking` on `<html>`. `useThinkingMode` watches that attribute with one
shared `MutationObserver`: `hidden` drops the thinking folds, `open` starts them open, anything else folds
them. The classes `.turn`, `.turn-user`, `.turn-agent`, `.turn-think` and `.turn-tools` are the hooks the
chat styles (Okuyucu, Omurga, Konsol in `styles/look.css`) use.

## Whose turn
Each turn's first fold starts with the conversation's face (`TurnFace`, from `chatFace` in `Face.tsx`, size
xs): the bot's or the box's colour, Vidar's grey otherwise. The live turn shows the conversation's mood now
(busy, waiting); earlier turns are awake. A face in the slot hides the small thinking ring beside it.
