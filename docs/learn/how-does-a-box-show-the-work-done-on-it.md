# How does a box show the work done on it?

Its pane has a **Work done** section. The section reads the box's device home (see
[where-does-a-device-keep-what-it-knows.md](where-does-a-device-keep-what-it-knows.md)) and turns those files
into cards. It only reads; it never writes to the home. Above every section sits the **status line**, which
says in words how the box is right now.

## 1. The status line

`statusLine` in `apps/desktop/src/deviceWords.ts` builds the line from the device's summary:

- **Online**, or **Offline, last seen 30 min ago**;
- the software version (`info.firmware`);
- while it is online, the signal as a word from its dBm (`signalWord`): -60 or better is strong, -70 or
  better is good, -80 or better is weak, anything lower is very weak, and no reading is unknown;
- **No faults**, the one fault's text (`faultTitle`, from `FAULT_TEXT` in `DeviceFaults.tsx`), or
  **2 faults**.

Each part also has a tone, and a bad part shows in amber. The helper is pure, so `deviceWords.test.ts`
checks the words without a window.

## 2. The sections

`Side` in `DevicePane.tsx` lists Status, Bot (chat and steps), Work done, Protocols and Labeling. The wire,
cameras, files and memory sit under **More**. A wide side shows the list on the left. A narrow one (a pane
of the device wall, a phone) shows the same sections as a row of tabs, with More as a menu. The choice is
kept per device under the old key `vidar.devicePane.tab.<id>`. A tab remembered from before still works:
`SECTION_OF` maps the old `chat` and `agent` tabs to Bot.

## 3. Asking for the work done

The pane sends `device_worklog` with a `view`. The service answers with `worklog` in the ack, through
`DeviceHomes.worklog` in `apps/service/src/device-homes.ts`:

| View | What it reads | Limit |
| --- | --- | --- |
| `journal` | the days in `journal/`, and one day parsed into entries | 1 MB of the day |
| `notes` | `NOTES.md`, `MEMORY.md`, `README.md`, `COMMISSIONING.md` (those that exist) | 256 KB each |
| `reports` | the files in `reports/`, each marked text or not | — |
| `report` | one text file in `reports/` | 256 KB (a log's end) |
| `events` | the newest lines of the last 3 `events/*.jsonl`, heartbeats left out | 1 MB per file, 200 events |

Every limit lives in `WORKLOG_CAPS`, so a large log cannot stall the service. A report's name must stay
inside `reports/`, so `../MEMORY.md` is refused. A spreadsheet or a picture is refused too: it has a NUL byte
in its first 4 KB, or bytes that are not UTF-8.

## 4. Reading a journal day

The service writes the journal itself (`journalText`). `parseJournal` reads that format back:

- `## 15:20:22 · message` starts an entry. The heading must have a time, so a `## Plan` line inside the
  owner's message does not split the entry. The word after the dot is `message` or the wake's trigger.
- The lines before the first step are the owner's message, or the wake's text.
- `` - 15:20:24 `device_status` {} `` is a tool step. An indented `  - failed: …` under it marks it failed.
- `- 16:09:55 to Field technician: …` and `from …` are messages with another bot.
- `- 16:09:58 error: …` is an error.
- `> ` lines are what the bot said. The last quote is its answer; earlier quotes become "said" steps in
  their place.

Entries come back newest first. `DeviceWorklog.tsx` shows each one as a card:

- the title is the owner's message, or the wake in words ("Its goal");
- the body is the answer, rendered by `MarkdownText`;
- under it, a folded "9 steps · 1 failed".

## 5. Goals and events

This part does not read the home for everything. The goal comes from the device's agent (`agent.goal`),
the incidents from the field state, filtered by `deviceId`. The events come from the home's files. `eventText`
puts each event into a sentence with a tone, for example:

- "Came online" with its Wi-Fi, signal and software;
- "Fault: The STM32 does not answer";
- "Software updated: STM 0.3.0".

## 6. Protocol cards from two places

The Protocols section asks `protocol_view_list`. `DeviceHomes.protocolViews` takes the cards from the
database (`protocol_cards`) and the JSON files in the home's `protocols/`. Those files may be Vidar's own
`vidar.protocol/1` files, its `protocols.json` index, or cards in Zuro's shape:

- Zuro writes `name` where Vidar writes `title`;
- `does` where Vidar writes `meaning`;
- `verified: true` where Vidar writes `status: "verified"`;
- one evidence string where Vidar keeps a list;
- `byte: 2` where Vidar writes `byte: "2"`;
- values as an object where Vidar writes a line of text.

`protocolView` brings both shapes into one view. `mergeProtocols` joins copies by id. The newer `updatedAt`
wins and the other copy fills what it lacks. On a tie the database wins, so a stale file never hides a card
the bot just saved. Each row's state is a tag. A row with evidence opens it on a click, as a row of its own
under it.
