# Labeling runs on the box, by buttons, in Vidar and in the field

To decode an air conditioner's bus, a listener box's frames have to be matched to what someone did: which
remote key was pressed and what the AC's screen showed after it. That used to run through the retired
Hermes Telegram panel (`/saha`), and since then through the device bot asking in prose ("press Temperature +
and tell me what the screen says"), which the owner answered by typing. The owner also works at customer
sites where they have no remote access, and boxes there first need to join the customer's Wi-Fi.

The owner asked for three things (2026-12-07): every answer a button instead of typing; labeling that works
at the site from the box itself, so a field visit can finish the decoding; and adding Wi-Fi networks by
joining the box's own network on first setup. Most boxes are online anyway, so the field path is the
fallback, not the main one.

## Decision

### 1. The run lives on the box (ESP 0.8.0)

One labeler in the firmware (`esp32/src/labeler.h` in field-ai-box) serves every surface. `press <key>`
opens a run: the box reads the STM's frame ring (`BUS STATUS`, `BUS READ`) and keeps the last clean frame of
each frame family before the press; then it reads on and keeps the first frame of each family that differs,
with the changed bytes. `value <value>` records what the screen showed. The run closes 35 s after the press
once it has a value (late frames still count), after 120 s without one, or when the next key is pressed.
Nothing goes on the bus. Boards whose STM app keeps no frame ring (the LG wired app keeps raw edges) record
the label alone.

Finished runs are appended to LittleFS and sent as `label` events; runs made offline go up in order once the
cloud is back. The box numbers its runs, so Vidar writes each one once to the device home's
`labels/labels.jsonl` however often it arrives.

### 2. The same buttons everywhere

- The box's own page (`http://192.168.4.1`, `local_web.h`): key buttons, the live hint, screen values.
- Vidar's Labeling tab on the device pane and the Devices page (`DeviceLabeling.tsx`), on the phone too.
- The device bot's `device_label` tool. Its job now says to ask with `ask` and options whenever the owner has
  to act at the board or say what they see, so the answer is a tap.

The keys and their values are one generic list for any brand (`LABEL_KEYS` in `packages/devices`, mirrored
on the box's page): power, temperature up and down, mode, fan, swing, turbo, sleep, timer, another key; any
key may also get "no change on the screen".

### 3. The box opens its own network

The box's network (`FIELD-AI-xxxx`, password on its OLED or from `wifi ap`) is up for 10 minutes after
every boot, after a 3 s BOOT press, on `wifi ap_open` and whenever no saved network is reachable; it stays
while a phone is joined. Its page adds, chooses and forgets networks without a restart. On the customer's
network the same page answers behind basic auth with the network password.

Label events do not wake the device bot: a site visit makes dozens of them. The Labeling tab has a button
that asks the bot to decode the runs when the owner wants it.

## Consequences

- Protocol 80: `label` requests, Wi-Fi `forget` and `ap_open`.
- The firmware and Vidar share the key ids; changing the list means changing both.
- Field-ai-box keeps its own Turkish page text; Vidar's text goes through its catalogs.
- A run's frames are evidence for protocol card findings (ADR 0038): a run's before and after frames with
  the owner's screen value count as the owner's word plus a bus frame.
