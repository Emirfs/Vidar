# Every device has a home folder

A device's bot (ADR 0032) keeps what it knows in three places the owner cannot browse: its notebook and
protocol cards are rows in SQLite, its folder is `<data>/bots/<handle>` inside the app's data, and its work
is a single chat that never ends. The chat is compacted again and again (bots have no handover), so details
of a protocol it decoded last week are summarised away, and every wake pays for a long history. The owner
wants each board's work kept as files: its logs, what it did, its memory and where it stopped, and the
protocols it decoded as reports and Excel sheets. Two boards are on the bench today (both ESP32-S3 on USB,
COM8 and COM9); more boards and a robot arm with cameras will follow.

## Decision

Every ESP device has a **device home**: a folder of its own that holds everything Vidar and its bot know
and did on it. The files are the memory; the chat is only the record of a conversation.

- **Where.** Under a root folder, `Documents/Vidar/Devices` in the owner's home by default (outside the
  app's data, so it is easy to open, back up or put in git; `VIDAR_DEVICE_HOMES` overrides it). Each device
  gets a folder named after its label when it is added (`office-box`, with the id's end when that name is
  taken); a rename keeps the folder. A home is found by the id in its `.vidar/device.json`, so nothing
  about homes is in SQLite and there is no schema change. Removing a device leaves its home on disk.
- **What is in it.**

  | Path                         | Written by | What                                                                           |
  | ---------------------------- | ---------- | ------------------------------------------------------------------------------ |
  | `README.md`                  | service    | Who the board is: id, label, aliases, board kind, firmware, Wi-Fi, port        |
  | `MEMORY.md`                  | bot        | Working memory: state, where the work stopped, next steps, open questions      |
  | `NOTES.md`                   | bot        | The notebook (`device_notes`): what the bot learned about this board           |
  | `journal/<day>.md`           | service    | Every wake: when, why, each tool call in one line, and what the bot answered   |
  | `events/<day>.jsonl`         | service    | Every board event as it arrived, heartbeats included                           |
  | `protocols/<name>.md`, `.xlsx` | service  | One report per protocol card; `protocols/protocols.xlsx` lists them all        |
  | `reports/`                   | bot        | Write-ups, tables and sheets the bot makes (`device_sheet` for `.xlsx`)       |
  | `camera/`                    | service    | Photos from the board's cameras                                               |
  | `serial/<day>.log`           | service    | What the board printed on USB (from the USB phase on)                         |
  | `firmware/`                  | bot        | Images the bot built or flashed                                                |

- **The bot works there.** A device bot's folder is its device's home, so its file and shell tools, its
  recipes (`.vidar/skills`) and anything it writes land there. A bot from before moves its old folder's
  contents over once.
- **The notebook and cards become files.** `device_notes` reads and writes `NOTES.md` (the last versions
  stay in SQLite for history). Saving a protocol card writes its report and sheet and rebuilds the index
  sheet. Existing notebooks and cards are written out once at start.
- **Memory comes from the files.** The bot's system prompt names the home and what each file is for, and
  never changes (so the prompt cache holds). The bot is told to read `NOTES.md` before deep work and to
  rewrite `MEMORY.md` before its turn ends.
- **Wakes start fresh (phase 2).** Right before a wake goes out, the bot's conversation is cleared
  (`chat_clear`; the messages stay visible) and the wake brings `MEMORY.md` (up to 12,000 characters), the
  end of today's journal and the last board events. A wake costs about the same on the hundredth day as on
  the first. Not while the owner talks with the bot: within 20 minutes of the owner's last message in its
  chat, wakes go on in that conversation. A device's events that arrive within 5 seconds wake it once. A
  bot's prompt keeps its newest 25 lessons (all of them in `LESSONS.md` in its folder), its 15 most used
  recipes and at most 12 open incidents and maintenance windows.
- **Excel without a dependency.** `.xlsx` files are written by a small writer over `fflate`, which the
  service already ships: strings and numbers, a bold header row, column widths.

## Phases

Built in five phases, each shown to the owner before the next:

1. **Device homes:** the folder, the files above, the notebook and cards as files, the journal and event
   logs, `device_sheet`, `DeviceSummary.home`.
2. **Wakes from memory:** a device bot's wake starts from `MEMORY.md`, today's journal and the recent
   events instead of the chat history; the chat stays as the visible record. Events that arrive within a few
   seconds wake it once. Lessons, recipes and incidents in its prompt are capped.
3. **USB:** the service finds boards on USB (Espressif, CP210x, CH340, FTDI), ties a port to its device,
   streams what the board prints to `serial/` and to the app, and gives the bot `device_serial` (read, send
   a line) and `device_flash` (write an image over USB with esptool, as unasked as `device_firmware`).
4. **Device panes:** a pane per device (`{ page: "device", deviceId }`), side by side or in a grid of any
   size: live numbers with small charts, the wire (MQTT requests and replies and the serial lines,
   paused or filtered), the bot's steps as they run, its memory and journal, and its home's files.
5. **Cameras:** camera tiles in a device's pane and panes of their own for the robot arm's cameras, with
   snapshots kept in its home.

## Consequences

- The owner can open a board's folder and read what was done on it without Vidar running; the bot can
  lose its whole chat and still know where it stopped.
- The home is outside the app's data: Vidar's backups do not cover it, and the owner may edit it; the bot
  treats what it finds there as its own notes.
- A device's home outlives the device. Each home carries `.vidar/device.json` with the device's id, so
  adding the same board again (or losing the settings row) finds its old folder instead of starting another.
- Files the owner puts in a home are read by the device's bot like its own notes, so the folder should
  not hold secrets; keys stay in the credential store.
