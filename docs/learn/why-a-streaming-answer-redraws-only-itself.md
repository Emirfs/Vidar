# Why does a streaming answer redraw only itself?

Because the answer arrives in small pieces, dozens a second, and each piece should cost the work of
drawing that one answer, not the whole chat. A chat with forty long answers above the new one used to
redraw and re-read every one of them for every piece.

## Where the pieces go
The service sends a chat's answer as it is written in `chat_delta` frames, and an agent's live writing
and thinking in `agent_stream` frames. Everything else the service sends (the workspace, a chat's stored
messages, runs, devices) lives in `ServiceProvider`'s state in `apps/desktop/src/store.tsx` and reaches
components through one React context, `useStore()`. A change to that state redraws every component that
calls `useStore()`: nearly the whole app.

So the pieces do not go there. `ServiceProvider` keeps them in two `LiveTexts` objects, one for chats'
drafts and one for agents' streams. A `LiveTexts` is a map plus listeners per key: `set(key, value)`
stores the new text and calls only that key's listeners. Components read a key with `useDraft(chatId)` or
`useStream("chat:<id>")`, which subscribe through React's `useSyncExternalStore`. A piece for one chat
wakes the components showing that chat's draft, and nothing else.

## Who shows the draft
`Conversation` (in `Conversations.tsx`) no longer reads the draft. A small `DraftAnswer` row at the end
of the thread does, so a piece redraws that row and its `MarkdownText`. The thread's scroller
(`ThreadScroll` in `RunView.tsx`) follows the growing answer with one `ResizeObserver` set up once; it no
longer needs to hear about each piece.

When the stored message arrives (`chat_message`), the draft is cleared and the message joins the thread
like any other.

## Not redrawing the rest by accident
Other things still redraw the thread now and then: a stored message, a workspace update. For those:

- each row (`MessageView`) is wrapped in `memo`, and what it is given stays the same object while nothing
  changed (`host`, the event index, the `useSpeaker()` result);
- `MarkdownText` keeps its parsed Markdown in `useMemo` keyed on the text, the plugins and the
  components, so even when it redraws it reads the Markdown again only if the text changed.

## What it measured
With forty long Markdown answers in a chat and an answer streamed in 80 pieces (dev build, so React's
strict mode counts each render twice):

| Between the first and the last piece | Before | After |
| --- | --- | --- |
| Whole-app renders (`ServiceProvider`) | 10 | 2 |
| Thread rows (`MessageView`) | 890 | 174 |
| Markdown parses | 450 | 158 |

After, the parses are all the draft's own (two per piece); the rows come from one workspace update during
the turn, not from the pieces. Before, each render was so slow that the 80 pieces were drawn in only 5
batches.
