# How do I watch several devices at once?

Open each one in a **device pane** and put the panes side by side (ADR 0035 phase 4). "Watch" on an opened
box opens its pane to the right. "Watch all" on the Boxes board opens every device in a new tab as a grid:
the **device wall**.

## 1. A pane is a view like any other

`PaneView` (`packages/protocol/src/layout.ts`) gained `{ page: "device", deviceId }`. `Workspace.tsx`
draws it with `DevicePane`, so a device pane can be split, resized, zoomed or moved to a tab like a chat.
The tab and its panes are saved with the layout, so the wall is still there after a restart.

`gridTab` (`apps/desktop/src/layout.ts`) builds the wall:

- the number of columns is the square root of the number of devices, rounded up;
- each row is split into equal panes (`evenly`: a third, then half of the rest);
- the rows are split the same way.

Two devices sit side by side, four make 2×2, nine make 3×3. `Nav.openGrid` adds that tab.

## 2. Telling the boards apart: each device's face

Every device gets a colour and a box face:

- **The colour.** `deviceHue` (in `Face.tsx`, since boxes and bots share the face colours) sorts the devices by when they were added and gives the first ten a hue from
  a fixed list of ten far-apart hues; past ten the golden angle picks the next. The order never changes
  while a device lives, so its colour is the same on every screen. CSS turns the hue into `--id` with
  `oklch(...)`: every hue has the same lightness, so no board looks louder than another.
- **`DeviceFace`** (`BoxFace.tsx`) draws the box face in that colour: a small device with a screen, an LED
  and an antenna. It is the pane's tab icon and sits at the top left of the pane. A ring goes out once each
  time the board says something (an event, a heartbeat, a serial line: `useBeat` keys a small element on
  the newest one, so it remounts and its animation plays once); its eyes glance over the work while the bot
  thinks or acts, it looks worried with a red LED while a fault is active, and it sleeps while the board is
  offline (see `how-does-the-boxes-board-show-every-box.md`).

The pane's left stripe, its sparklines, the `usb` column of its wire and the bot's live line wear the same
colour.

## 3. What a pane shows

`DevicePane.tsx`, top to bottom:

- **The face and two lines beside it.** First the chips: online, the USB port, STM32 silent, the fault code,
  a firmware update's progress, then the numbers a glance needs as plain values (`Readings`): the signal,
  the uptime and when the board was last heard (an offline board shows only the last). The chip line is one
  row: what does not fit is cut, so the states come first. Then a menu (⋯) with Read status, Open its chat
  in a pane, Open its folder and Copy its id, and under a line, in red, **Reset the board**. Reset asks
  first: the header's buttons turn into "Reset Mitsubishi" and **Keep**, the focus on Keep, so Enter or
  Escape leaves the board running. The device's name is the pane's own title, so it is not repeated. Then
  the bot's line (see "How do I steer a device's bot from its pane?").
- **Faults**, one row each; the hint shows in a roomy pane and is the row's tooltip otherwise.
- **The wire's newest line** (`WireTicker`) while the wire itself is hidden. It slides in as each line
  arrives; a click opens the wire.
- **Tabs:** Chat, The wire (when it is not beside), Steps and Status, then **More ▾** with Labeling, Memory,
  Files, Protocols and Cameras. A tab picked from More takes its place in the bar ("Files ▾"), so the bar is
  one short row even in a narrow pane. The open tab is kept per device in the browser. The Status tab has the
  numbers as **tiles**: signal (with a sparkline of the last six hours), STM32, uptime, last heard, then any
  other number a heartbeat carries.
  - `useTelemetry` takes the points from `device_events_list` (a sample every 15 minutes) and the live
    heartbeats in `store.tsx`. A firmware that starts sending `heap` gets a tile with no change here.
  - Uptime is carried forward from the last message.

**The wire** is one stream, newest at the bottom: the board's MQTT events (heartbeats hidden unless
ticked) and the lines on its serial port (`device_serial` frames, plus `device_serial_read` when it
opens). Filter it by source or text, pause it; it stops following while you scroll up. Its bar is one row
while it fits; on a phone the text filter takes a row of its own. Its last line sends a USB line or an MQTT
command, whose reply joins the stream. That line shows with the Wire tab, and beside the Steps or Status
tab. Beside the Chat tab it folds behind a **Send a line** button in the wire's bar, so the pane has one
Send in sight, the chat's: talking to the board goes through its agent.

## 4. In the wall: every board whole

Each pane in the wall is the whole board, the same pane a board alone gets: its header, its bot's line, its
tabs and its chat. Two or three boards side by side can each be read, answered and steered without zooming
one first; the pane only lays itself out for the room it has (section 5). A double-click on a pane's header
still zooms it to the whole tab when you want more room, and Restore panes gives the wall back.

(A first version, PR #40, drew each board in the wall as a small card with an Open button. That made you
zoom into a board to reach its tabs, so the card is gone.)

While the chat is the open tab, the bot's line shows its last tool call by its target, as the chat's rows do
(`toolInputLine` from `RunView.tsx`: "edit MEMORY.md", a command, an address), not its raw input.

The pane's ⋯ menu holds the rest: read status, its chat, its folder, its id, rename (its names in place of
the chips), another USB port, reset and remove (both ask first). The USB picker shows only while a board
has no port. An offline board has **Check again** beside the menu (`device_refresh`): the face wakes while
it asks, and a board that still does not answer says so plainly. Its **Details** section (under More) holds
`DeviceDetail.tsx`: the agent's settings, the identity card, commands, the display, Wi-Fi and firmware.

## 5. Big pane, small pane

A pane on its own and one of nine in a 3×3 wall have very different room. `usePaneSize` follows the pane's
size with a `ResizeObserver`, and `tierOf` names it (`data-tier` on `.dp`):

| Tier | When | What changes |
| --- | --- | --- |
| roomy | at least 640 × 640 | at 900 px wide the wire stands beside the tabs |
| glance | narrower or lower | the wire is a tab; the composer keeps one row (the folder, commands and usage hide) |
| tight | under 420 px high | the fault rows go too (the header's fault chip stays) |

Nothing scrolls the pane as a whole: the header lines take what they need and the open tab gets the rest,
so the chat stays readable in every tier. The header's **The wire** button (roomy panes only) puts the
wire beside the tabs or back into its tab; the choice is kept per device in the browser.
