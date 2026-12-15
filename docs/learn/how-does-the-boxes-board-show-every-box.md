# How does the Boxes board show every box?

The Boxes place (`apps/desktop/src/DevicesPage.tsx`, styled in `styles/boxes.css`) is a board like Home: a
card per box in columns, then a strip per box for the last 14 days. Opening a card shows the box's own
screen inside the board.

## Which column

`columnOf` (`boxBoard.ts`) asks `boxMood` first:

| Mood | When | Column |
| --- | --- | --- |
| `off` | the box is offline, whatever else is true | Offline |
| `fault` | online, with an active fault or its STM32 not answering | With a fault |
| `work` | online, its bot thinks or acts, or a firmware update runs | Online |
| `on` | online and idle | Online |

Offline comes first on purpose: a box that went silent a week ago with a fault is asleep, not in trouble.
Its faults are only shown while it is online. "By site" puts the boxes in a column per site from their
identity cards (`box_profiles`), the boxes without one last; the choice is kept in the browser.

## The box face

`BoxFace` (`BoxFace.tsx`, CSS at the end of `styles/faces.css`) draws a small device in the box's colour
(`deviceHue`): a screen with two eyes, an LED and an antenna. `data-mood` moves them: `on` looks around now
and then, `work` glances over the work with a fast blue LED, `fault` frowns with a red screen, a red LED
and a shiver, `off` closes its eyes, darkens the LED, lets the antenna droop and lets a "z" drift up.
`DeviceFace` binds it to a device: its colour, its mood, and a ring that goes out once each time the board
says something (a key built from the newest event or serial line remounts the ring). The same face is the
tab icon of a device pane and the face at the top of the pane.

## What a card says

- the name, then what it drives (its identity card) and its board kind;
- a sentence from `statusSentence` (`deviceWords.ts`): offline and when it was last seen; online with its
  problem; else online with its software and signal;
- its faults as red chips (`faultTitle`);
- its reading as a small line: `readingLine` puts the stored samples first and adds the heartbeats this
  window heard after the newest of them, so the line moves as heartbeats come in; dashed once it is silent;
- when it was last heard;
- its bot: the last step of its chat's turn and the turn's time, else its state and goal;
- on hover, a line to its bot: it goes to the box's chat (`chat_send`), made first if there is none.

## The last 14 days

Nothing new is stored for the strip. The field already keeps, per box, every event but heartbeats and a
heartbeat sample every 15 minutes (`device_events`, the newest 2000). `device_history { from, cellMinutes }`
reads each box's records since `from` and `historyCells` (`apps/service/src/device-history.ts`) cuts them
into cells:

1. it rebuilds when the box was online from its `online` and `offline` events, like the reports' uptime:
   an `offline` counts from when the box went silent (`silentMs` before it), and without any change the box
   was all along what it is now;
2. each cell is `none` before the box was added, `off` with no online time, `fault` when a sample named an
   active fault or a `fault` event was not a clear, `flap` when it was online only part of the cell or went
   offline in it, else `on`;
3. `drops` counts the times it went offline.

`latestReading` picks the line for the card: a sample field named like `temp` when the box sends one,
else `rssi`, over the 10 hours before its newest sample (up to now while it is online).

The board asks from local midnight 13 days ago in 2-hour cells, again every 5 minutes and when a box
changes column. Each strip ends with a note (`historyNote`): when it was last heard for an offline box,
its faults, how often it dropped, or that it never did.

## Opening a box

A click on a card or a strip shows `DevicePane` inside the board under a bar: "Boxes" with Esc to go back
(unless a field or a question has the key), the boxes' faces to switch, and Watch to open it in a pane
beside. An offline box has "Check again" in its header (`device_refresh`): the face wakes while it asks,
and if the board still does not answer the pane says "still no word". Ctrl+K's "Device: …" and errors of
actions run from Ctrl+K open the box there (`requestOpenDevice`, `showDeviceError`).
