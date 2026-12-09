# How does an ESP board talk to Vidar?

Neither side calls the other. Both connect out to a public MQTT broker, a free post office on the internet,
and leave sealed letters there for each other.

## The post office

MQTT is a small protocol: a client connects, says which *topics* it wants to hear (`SUBSCRIBE`), and sends
messages to topics (`PUBLISH`). The broker passes each message to everyone listening on its topic. A board
listens on `<prefix>/<id>/down` and writes to `<prefix>/<id>/up` (`topicDown`, `topicUp`); Vidar does the opposite.

Vidar's client is `MqttClient` in `packages/devices/src/mqtt.ts`: it writes the few packet types by hand
(`connectPacket`, `subscribePacket`, `publishPacket`), cuts the incoming byte stream into packets
(`PacketReader`), pings the broker every half minute so the connection stays open, and reconnects with a
growing pause when it drops. `DeviceLink` (`link.ts`) keeps one client per broker, because a board moves to
the second broker when the first fails.

## The sealed letter

Anyone can read and write on a public broker, so every message is sealed with the board's own key (32 random
bytes that only the board and Vidar know). `seal` in `envelope.ts` encrypts the message with AES-256-GCM,
which both hides it and detects any change. The topic name is mixed in as "additional data", so a letter for
one board cannot be posted to another. `open` reverses it and throws for anything that does not check out.

Inside every letter are `seq` (a timestamp in microseconds that only ever grows) and `t` (the time in
seconds). `ReplayGuard` drops letters older than five minutes or with a `seq` it has already seen, so
nobody can record a "turn the pin on" letter and post it again later. `SeqClock` makes Vidar's own `seq`:
the clock, or one more than last time, saved in the database so it keeps growing after a restart.

## Asking and answering

`DeviceLink.request` adds a random `id`, seals the request, posts it on both brokers and waits up to
8 seconds. The board answers with `{"type":"reply","id":…}`; the link finds the waiting request by that id.
Letters with `{"type":"event"}` (`online`, `heartbeat` every minute, `usb_host`) go to the service.
A camera photo is too big for one letter: the board sends it as `{"type":"chunk"}` letters under the
request's id, and the link hands them to the request that asked (`RequestOptions.chunk`).

## In the service

`DeviceManager` (`apps/service/src/esp-devices.ts`) keeps the list of boards in SQLite and their keys in the
OS credential store (Windows Credential Manager) under `device:<id>`. It only connects to the brokers while
at least one board exists. Any letter that opens marks the board online; a watchdog marks it offline after
150 seconds of silence.

The agent reaches boards through tools in `packages/harness/src/devices.ts`. `device_status` sends
`STATUS` and `STM STATUS`. `device_command` checks the line against the firmware's own list
(`isAllowedCommand`) and asks for your approval unless it only reads (`isReadOnlyCommand`). `device_display`
writes to the small screen, also after approval. `device_wifi`, `device_arm`, `device_camera` and
`device_firmware` read freely and ask before changing anything (switching Wi-Fi, moving the arm, an update).

The agent can also add boards itself with `device_add`. `import` takes a `devices.json`, or
the project folder, where it finds `devices.json` or `private/devices.json`. The service stores the keys in
the credential store and the agent never sees them. `new` creates a board with a fresh key, shown once, to
flash into its firmware. The owner's chats and Vidar runs always get the device tools, even before the
first board exists, so "add the ESP devices in my devices folder" works from any conversation. Adding is a
`write` call, so in YOLO it runs without asking.

## In the app

The Devices page (`apps/desktop/src/DevicesPage.tsx`) lists the boards from `state.devices`: a filled dot
while a board is online, when it was last seen, its board kind and the firmware it reported. "Watch" opens
the board live in a pane beside the page; the row's ⋯ menu holds the rest. Its "Details" opens
`DeviceDetail.tsx` under the row: an overview of everything the board reported ("Read status" asks
`STATUS` and `STM STATUS` and keeps them, `device_refresh`), a command box with the commands its board's
firmware has (`COMMANDS` in `packages/devices/src/fieldai.ts`), the OLED, Wi-Fi, the camera and the arm on
an arm box, and firmware updates (see "How does a firmware update reach a field box?"). "Open device chat"
asks for the board's own chat (`device_chat`), the same one its Telegram topic talks to. "Add" above the list opens a menu:
add one board by its id and key, import a `devices.json`, or generate a key. A key typed in goes to the
credential store and never comes back; a generated key is shown once, for flashing.

## From Telegram

Each board gets a topic in your chat with the bot. What you write there goes to that board's own Vidar
chat, so the agent knows which board you mean. Its answers, approval buttons and the board's online and
offline news come back in the same topic.

## Try it

`packages/devices/src/envelope.test.ts` checks a letter sealed by the reference implementation byte for byte.
`apps/service/src/esp-devices.test.ts` starts a fake broker (`FakeBroker`) and a fake board (`FakeDevice`)
and walks the whole path: online, status, an approval, offline, and a message from a Telegram topic.
