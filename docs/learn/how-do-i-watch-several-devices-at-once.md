# How do I watch several devices at once?

Open each one in a **device pane** and put the panes side by side (ADR 0035 phase 4). "Watch" on a
device's row opens its pane to the right. "Watch all" on the Devices page opens every device in a new tab
as a grid: the **device wall**.

## 1. A pane is a view like any other

`PaneView` (`packages/protocol/src/layout.ts`) gained `{ page: "device", deviceId }`. `Workspace.tsx`
draws it with `DevicePane`, so a device pane can be split, resized, zoomed or moved to a tab like a chat.
The tab and its panes are saved with the layout, so the wall is still there after a restart.

`gridTab` (`apps/desktop/src/layout.ts`) builds the wall:

- the number of columns is the square root of the number of devices, rounded up;
- each row is split into equal panes (`evenly`: a third, then half of the rest);
- the rows are split the same way.

Two devices sit side by side, four make 2×2, nine make 3×3. `Nav.openGrid` adds that tab.

## 2. What a pane shows

`DevicePane.tsx`:

- **The header.** Online or offline, the USB port and whether it is read, a firmware update's progress,
  and buttons for Chat, Read status, Reset (through USB) and Folder.
- **Tiles.**
  - The signal comes with a sparkline of the last six hours. `useTelemetry` takes its points from
    `device_events_list` (a sample every 15 minutes) and the live heartbeats in `store.tsx`.
  - Any other number a heartbeat carries gets a tile of its own, so a firmware that starts sending
    `heap` shows it with no change here.
  - Uptime is carried forward from the last message.
- **The wire.** One stream, newest at the bottom: the board's MQTT events (heartbeats hidden unless
  ticked) and the lines on its serial port (`device_serial` frames, plus `device_serial_read` when the
  pane opens). You can filter it by source or text and pause it. It stops following new lines while you
  scroll up. The line at the bottom sends either a USB line or an MQTT command, whose reply joins the
  stream.
- **The side.** The bot's bar on top (see "How do I steer a device's bot from its pane?"), then tabs:
  - **Chat:** the device's chat with its bot, to talk to it and step in.
  - **Steps:** the bot's live thinking and its decision log.
  - **Status:** the bot's latest word, the ESP and STM32 status read, the firmware update, recent events.
  - **Memory:** `MEMORY.md`, the notebook and the end of today's journal, re-read whenever the bot takes a step.
  - **Files:** the home folder by folder (`device_home_list`, `device_home_read`; text and pictures
    only, never outside the home).
  - **Protocols.**
  - **Cameras.**

## 3. Narrow and wide

The pane is a CSS size container (`container-type: inline-size` on `.dp`). Under 820 px the wire and the
side are stacked; above it they sit side by side. That is why a 2×2 wall on a laptop and a single pane on
a wide screen both read well. Nothing is measured in script.

Under 600 px the whole pane scrolls, so the stacked wire and agent keep a height a chat can be read in.
The header's **The wire** button hides the wire and gives the bot the whole pane; the choice is kept per
device in the browser.
