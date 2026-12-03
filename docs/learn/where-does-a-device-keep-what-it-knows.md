# Where does a device keep what it knows?

In its **device home**: a folder of its own, `Documents/Vidar/Devices/<name>` by default (ADR 0035). A
device's bot used to keep its notebook and protocol cards as SQLite rows and its work only in one long
chat. That chat is summarised again and again, so details got lost. Now the folder is the memory and the
chat is only the record of a conversation.

## 1. Finding a device's folder

`DeviceHomes` (`apps/service/src/device-homes.ts`) has one root and no table. When a device gets its home
(`ensure`), the folder is named after its label (`Office box (RF)` → `office-box-rf`, Turkish letters folded by
`slugOf`). The device's id goes into `.vidar/device.json`. The service never looks a folder up by name: on
first use it reads every `device.json` under the root and maps id → folder. That is why:

- renaming a device keeps its folder (only `README.md` changes);
- removing and adding a board again finds its old folder;
- nothing about homes needs a schema migration.

## 2. Who writes what

| File | Writer | When |
| --- | --- | --- |
| `README.md` | service | made, renamed, or when the board says `online` with new facts |
| `events/<day>.jsonl` | service | every board event (`listener.event` in `server.ts`) |
| `journal/<day>.md` | service | every message of the device's chat (`chats` `message` hook in `server.ts`) |
| `protocols/*.md`, `*.xlsx` | service | every `protocol_card` save (`DeviceAgents.saveCard`) |
| `camera/` | service | every photo (`DeviceManager.cameraFolder`) |
| `MEMORY.md`, `NOTES.md`, `reports/` | bot | whenever it works |

Every service write goes through `inHome` in `server.ts`. A full disk or a locked file logs an error and
the event or chat goes on.

## 3. How the journal is written

`journalText` turns one chat message into Markdown:

- a `wake` event becomes a heading with the time and trigger (`## 14:02:11 · event`);
- the prompt the wake sends arrives next as a user message. It is skipped because it repeats the wake;
- a `tool_call` becomes one line with its input cut to 200 characters;
- a failed `tool_result` adds `- failed: …` under it;
- the bot's answer is quoted.

So `journal/2026-12-02.md` reads like a lab notebook of that day.

## 4. How memory gets into the next wake

`DeviceAgents.context` builds the part of the device bot's system prompt about its device.
`DeviceHomes.context` adds:

- the home's path;
- what each file is for;
- the whole `MEMORY.md`. Past 12,000 characters (`MEMORY_CHARS`) it is cut, with a line telling the bot
  to tighten it.

The bot is told to rewrite `MEMORY.md` before its turn ends: what it is doing, where it stopped, what comes
next. A wake after the chat was summarised or cleared still starts from where the work stopped.

The notebook works the same way. `device_notes` reads `NOTES.md` and writes it, and each write also adds
a version to SQLite for history. If the bot edits `NOTES.md` with its file tools, the file wins.

## 5. Excel without a library

An `.xlsx` is a zip of a few XML files. `writeXlsx` (`apps/service/src/xlsx.ts`) writes them and zips them
with `fflate`, which the service already ships:

- `[Content_Types].xml`, the relationships, `workbook.xml` and `styles.xml`;
- one `sheetN.xml` per sheet, with cells as inline strings, numbers or booleans;
- a bold, frozen first row.

A protocol card's sheet has a `Card` page and an `Examples` page. On the `Examples` page `bytesOf` splits
each hex frame into one byte per column (`B0`, `B1`, …), so frames can be compared column by column. The
bot's own tables go through `device_sheet` and must stay inside its home.
