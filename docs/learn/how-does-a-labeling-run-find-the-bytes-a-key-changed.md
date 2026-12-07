# How does a labeling run find the bytes a key changed?

An air conditioner's bus carries the same few frames over and over. When someone presses Temperature + on
the remote, some of those frames come back with a byte or two different. A labeling run (ADR 0040) finds
those bytes, and writes down which key it was and what the screen said, so a bot can later say "byte 4 of
the `0707` frame is the set temperature".

## 1. Before the press

The run lives on the ESP (`esp32/src/labeler.h` in field-ai-box). Picking a key calls `label_press`:

1. It asks the STM app `BUS STATUS`. The STM keeps a ring of decoded frames with a sequence number each;
   `head` is the next number it will write.
2. It reads up to the last 48 frames before `head` with `BUS READ` and keeps, per **frame family**, the last
   clean one. A family is a frame's first two bytes plus its length (`0707/13`). Frames with a parity,
   stop, jitter or loss flag, or that the box sent itself, are skipped: they say nothing about the unit.
3. It remembers `head` as the cursor. Everything after it came after the key was picked.

## 2. After the press

`label_loop` runs on every pass of the firmware's main loop. Every 400 ms `lbl_poll` reads from the cursor
on. For each clean frame it finds the family; the first frame that differs from the family's "before"
becomes its "after", with the milliseconds since the press. A family that only shows up now is kept as a
new frame. When the page or Vidar asks for `state`, `lbl_json` compares before and after byte by byte and
lists the changed ones as `[index, before, after]`: that is the live hint `b4 B0→B2`.

## 3. Closing

The screen value comes with `label_value`. The run still watches the bus until 35 s after the press,
because some families answer late. Then `lbl_finish` writes the run as one JSON line to `/labels.jsonl` on
the ESP's flash. A run with no value closes after 120 s; picking the next key closes the open one early.

## 4. Getting to Vidar

`label_sync` runs while the box is online. Prefs keep `lbl_n`, the last run number, and `lbl_sent`, the last
one Vidar got. It sends the oldest unsent line as a `label` event; a run made at a site with no internet
just waits. In Vidar, `DeviceHomes.label` (`apps/service/src/device-homes.ts`) appends it to the device
home's `labels/labels.jsonl`, once per run number, boot and time since boot, so a resend is ignored. The
event does not wake the bot (`QUIET_EVENTS` in `apps/service/src/bots.ts`); the bot reads the file when it
works on the protocol, or when the owner taps "Have its agent decode the runs".
