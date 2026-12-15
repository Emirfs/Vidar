# How does a message carry a picture?

The composer's + menu, a paste and a dropped screenshot turn into **attachments** (`packages/protocol/src/attachments.ts`):
an image (`kind: "image"`, its type and base64) or a text file (`kind: "text"`, its name and text).
`chat_create`, `chat_send` and `run_send` take up to 8 of them next to the text; with them the text may be empty.

## In the app
`apps/desktop/src/attachments.ts` reads what you give it. A picture larger than 1568 px on a side (what
models read in full) or 1.5 MB is drawn again on a canvas, as PNG, or JPEG when PNG stays too big. Any
other file must be text (no zero bytes, at most 200 000 characters). "Screenshot" reads the clipboard
(`navigator.clipboard.read`); pasting into the box does the same without the menu. "Log from the box"
asks the service for the box's last serial lines (`device_serial_read`) and makes them a text file named
after the box and the time.

## In the service
`ChatManager.send` and `RunManager.send` pass the attachments to the agent with the text
(`RunHandle.send(text, controls, queue, attachments)`), also when the message waits in the queue. Only
Vidar's own agent takes them; a Claude Code or omp run refuses them with a message. The stored message
keeps only each attachment's kind and name (`ChatMessage.attachments`, the run's `message` event), so the
thread shows chips under your bubble without holding the picture twice.

## In the agent
`userContent` (`packages/harness/src/engine.ts`) builds the user message: your text, then each text file in
a `<file name="…">` block and each picture after a `[image: name]` line, as an image block
(`ImageContent` in `packages/llm/src/messages.ts`). That message is what the chat stores as the model got
it, so after a restart the conversation replays with the picture in it.

## @ files
Typing `@` asks `files_suggest` for files under the conversation's folder (`apps/service/src/files-suggest.ts`):
a breadth-first walk of at most 20 000 entries that skips `.git`, `node_modules` and build output, best
match first (a name that starts with what you typed, then one that holds it, then a path, then the letters
in order). A picked file is a mention, not an attachment: the agent reads it with its own tools.
