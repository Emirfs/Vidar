# ESP devices talk to cockpit over public MQTT brokers with end-to-end AES-GCM

The owner has ESP32 boards (field-device: an ESP32-S3 with an STM32, an OLED and a radio) installed at sites
anywhere. Their firmware already reaches the owner's Hermes system: it connects out to a public MQTT broker
over TLS and exchanges JSON envelopes encrypted with a per-board key. cockpit's agent should read and control
these boards, and the owner should reach each one from Telegram while away, without reflashing anything.

## 1. cockpit adopts field-device's wire protocol as device protocol v1

cockpit speaks the existing protocol byte for byte (`packages/devices`; the protocol is defined by the
device firmware and is not part of this repo):

- Topics `fieldai/<id>/up` (board → hosts) and `fieldai/<id>/down` (hosts → board) on `broker.emqx.io:8883`
  and `broker.hivemq.com:8883`. The board sits on whichever broker it reached last and fails over by
  itself, so cockpit keeps a connection to both, subscribes on both, publishes every request on both, and
  accepts replies and events from either.
- Envelope `{"v":1,"d":<id>,"n":<base64 nonce>,"c":<base64 ciphertext‖tag>}`, AES-256-GCM with the board's
  32-byte key, a random 12-byte nonce and the topic as additional data, so a message cannot be replayed on
  another board's topic.
- Inside, every body carries `seq` (microseconds, strictly increasing per sender) and `t` (seconds); a
  receiver drops a body whose `t` is more than 300 s from its clock or whose `seq` is not above the last one.
- Requests carry an `id`; the board answers `{"type":"reply","id":…,"data":…}`. Events (`online`,
  `heartbeat` every 60 s, `usb_host`) are `{"type":"event","event":…}`.

cockpit's own MQTT 3.1.1 client (QoS 0, TLS, keepalive, reconnect with backoff) is about 300 lines, like the
Python host's `MiniMQTT`, so no dependency is added. A test vector produced by the Python host's `seal` with
a fixed key and nonce proves the bytes match.

## 2. Why not a WebSocket to cockpit's remote listener

A board could dial cockpit's remote listener (ADR 0014) instead. Rejected:

- The existing boards would need new firmware, flashed on site.
- The listener would need to be reachable from every site: a tunnel or Tailscale on each board's network
  side, and cockpit's computer awake behind a stable address. A public broker needs only outbound internet,
  which every site has.
- The broker decouples the two: a board stays reachable while cockpit restarts, and Hermes and cockpit can
  both talk to the same board.

## 3. Keys and requests

Each board's key is in the OS credential store under `device:<id>`; SQLite (`esp_devices`, schema v14) holds
the label, aliases, liveness, the last `online` facts, the device's chat and its Telegram topic. A key can be
typed in (`device_add`), read straight from a field-device `devices.json` on the service's computer
(`device_import`, never returned or logged), or generated for a new board (`device_generate`, shown once in
the ack for flashing). Every device request is owner-only; importing a file is taken only from the
computer's own app.

The service's MQTT link connects only while at least one device exists, so a cockpit without devices never
touches the network for them.

## 4. The agent's tools and approvals

cockpit's own engine gets `device_list`, `device_status` (`STATUS` and `STM STATUS`), `device_command` (one
line from the firmware's `allowed()` list, refused locally otherwise) and `device_display` (OLED rows 2-7,
folded to ASCII) through a narrow `DeviceAccess` the service hands it; the harness never sees keys or
brokers. Reads run freely: `STATUS`, `PING`, `GPIO`/`GPIO LIST`/`GPIO READ`, the STM's `GPIO LIST`/`PORT`/
`READ`, `STM RF STATUS`, `STM BLU INFO`. Everything else (GPIO mode and level, the OLED, the radio's mode,
config, receive queue and TX, the bus, the bootloader) waits for the owner's approval through the usual
approval cards, in the app or as Telegram buttons. Claude Code and omp do not get these tools.

Out of scope this round: OTA updates, the camera, the arm and STM bootloader updates (`ota_*`, `cam`, `arm`,
`stm_bl`, `stm_blu` requests). The Wi-Fi request (`wifi`) is not offered either.

**Later:** ADR 0020 adds all of them: firmware updates as jobs, Wi-Fi, the camera and the arm.

## 5. One Telegram topic per device

Bots can open topics in a private chat once their threaded mode is on in @BotFather. cockpit opens one topic
per device in the paired chat (`createForumTopic`), like Hermes does. A topic is its own `Gateway`, limited
to the device's chat: a cockpit chat per device, created by the first message in the topic, whose system
prompt names the device. Its answers, approvals and questions come back in the topic; the device's
`online`, `offline` (cockpit's watchdog: nothing for 150 s) and `usb_host` news is posted there and noted in
that chat. Without threaded mode Telegram refuses the topic; device news then goes to the main chat with a
`[label]` prefix and the Gateways view says why. WhatsApp has no topics; device news is not sent there.

## Consequences

- **Public brokers can go away or be flooded.** Availability depends on EMQX's and HiveMQ's free brokers;
  anyone can publish to the topics. Unauthenticated traffic is dropped, but a flood can still delay or drop
  real messages. A private broker would need new firmware (its address is compiled in).
- **The board skips the broker's TLS certificate check** (the firmware calls `tls.setInsecure()`), so TLS
  protects nothing against an active attacker. Confidentiality and integrity rest on
  AES-GCM with the per-board key alone; anyone with a board's key controls it.
- **Hermes and cockpit can both talk to the same board.** `seq` is time-based (microseconds, kept strictly
  increasing across restarts by persisting the last one), so requests from both pass the board's replay
  guard as long as both clocks are right; a host whose clock runs far ahead would lock the other one out
  until real time catches up. Replies are matched by `id`, so neither host takes the other's answers. Both
  get every event.
- **The clock matters.** Messages more than 300 s off are dropped both ways; the board takes its time from
  NTP and stays silent until it has it.
