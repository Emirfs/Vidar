# How does a field box tell what is wrong with it?

Since ESP firmware 0.7.0 a field box does not wait to be asked. It keeps a short list of numbered faults,
F01 to F11, and tells Vidar each time one starts or ends. Vidar keeps the list, explains every code, shows it
on the device pane and opens an incident for the serious ones.

## On the box

`esp32/src/faults.h` in field-device holds the list. A fault is *raised* when the box sees the problem and
*cleared* when it is gone. Faults that describe something that happened, not a lasting state (a crash, a
watchdog restart), clear by themselves after a hold time. Every raise and every clear goes out as a `fault`
event. Those events are queued while the box is offline and sent once it is back.

Most codes come from the box's **STM watch** (`esp32/src/stm_link.h`):

- Every 30 s it reads the STM app's `STATUS`. Three misses in a row raise F01 (silent), and the ESP pulses
  the STM's reset line once.
- If the STM's bootloader announces that it holds with no bootable app, F02 goes up. The ESP then writes the
  last good STM app it keeps in flash back by itself, checks its health, and confirms it. The result is a
  `stm_recovery` event. When the restore fails, F03 goes up.
- If the app's uptime goes back, the STM restarted. A `stm_restarted` event says why, and F05 goes up when
  its own watchdog did it.

The box also knows which STM board it carries and refuses STM images for any other (F07 while it does not
know, F08 when the STM's app is for another board).

`online` and `heartbeat` carry the active codes (`"faults": ["F01"]`) and the watch's view of the STM
(`"stm": {...}`). A Vidar that was not listening when a fault started still learns about it within a minute.

## In Vidar

`apps/service/src/esp-devices.ts` turns these messages into `info.faults` and `info.stm` on the device
(`faultsOf`):

- A `fault` event adds or removes one entry, with its detail and since when.
- A heartbeat's bare codes replace the list but keep the details already known.
- `STATUS` brings the list in full.

`deviceEventText` turns a fault, a restore or an STM restart into one plain line for the device's chat and
its Telegram topic.

When a box reports F07 (board unknown) while its device has a board kind, Vidar tells the box its board with
a `stm_watch` request (`#ensureBoard`), at most every 10 minutes. A box that already knows its board is
never told another one.

`FAULTS` in `packages/devices/src/fieldai.ts` is the one place that says what each code means and where to
look first. The service, the agent's `device_watch` tool and the health check read it. The device pane shows
the same texts in the user's language (`DeviceFaults.tsx`), and a test keeps the two in step.

The health check's `box_fault` rule (`apps/service/src/field-health.ts`) opens one incident per box while
any STM or board fault (F01–F08) is active. It is critical for F01, F02, F03 and F08, and a warning
otherwise. ESP crashes, rollbacks and weak Wi-Fi keep their own rules. The `fault` events themselves no
longer count as error events, so one problem does not open two incidents.

## What it is not

These are the box's own problems. The air conditioner's error codes (MHI E01 and the like) come from the
bus. They will be decoded by the STM app and shown separately.
