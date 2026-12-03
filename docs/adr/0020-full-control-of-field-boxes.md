# Full control of field boxes: every request the old host had, firmware updates as jobs

ADR 0017 connected cockpit to the ESP32 field devices but left out OTA updates, Wi-Fi changes, STM
bootloader updates, the camera and the arm. The owner asked for all of them: they had them in the old
system (the device firmware repo's Python host tools and a Hermes MCP server, with no approval prompts). cockpit
should show everything a board reports and send every request the firmware takes, without new firmware.

## 1. cockpit drives the boards the way the firmware's host tools do

The update and camera flows in `packages/devices` (`updates.ts`, `camera.ts`) follow the reference host
tools step by step (ESP push, STM app push, STM bootloader update, camera fetch), so a board sees the same
conversation whichever host drives it:

- **ESP firmware:** `ota_begin` with the signed manifest, `ota_data` six 2 KB chunks at a time, `ota_end`,
  the `online` event, `ota_status` until the new version runs confirmed. The board checks the signature
  before writing and rolls back by itself if the new image never reaches the cloud.
- **STM app:** through the ESP's bootloader bridge (`stm_bl`): enter, unlock with the manifest, `BL SYNC`,
  `ERASE`, `W`, `COMMIT` in batches of eight, `BOOT`, a health check (`STM STATUS` names the board's app, the
  version and its safety flag true), `CONFIRM`, health again. If it fails and a last good app is known, it
  goes back the same way.
- **STM bootloader:** a CRC-checked 8 KB backup first, then staged, checked, flashed by the STM app behind
  the ESP's signed gate (`STM BLU …`), read back, write protection restored, a boot test; a failure writes
  the backup back.
- **Camera:** `cam snap`, the `chunk` stream under the request's id, `cam get` for lost pieces, size and
  SHA-256 checked. `DeviceLink` routes `chunk` bodies to the request that asked for them.
- **Wi-Fi, arm, OLED, OTA state:** plain requests (`device_request`, a union of the allowed ones in
  `packages/protocol`); raw `ota_*`, `stm_bl` lines and `stm_blu` unlocks are never accepted from a client.

A board's kind (one of the STM32 bus adapter apps, the RF board or the arm box) comes from `devices.json`'s
`board` (or its label, as the host tools decide) and can be set on the Devices page. It decides the firmware targets, the health
check and the commands the app offers. It lives in `esp_devices.info` with the last status read, so the
database schema did not change.

## 2. Signed releases first; the signing key only when needed

A firmware image is installed with its `.manifest.json` beside it (a releases folder,
found next to an imported `devices.json`), signed on the PC that built it. cockpit checks that the manifest
describes the image and names this board's target; the board checks the signature. cockpit holds no private
key for that.

The ECDSA P-256 signing key can also be imported into the OS credential store (`firmware:signing`, read
once from a PEM file on the service's computer, never returned). Then cockpit signs images without a
manifest, and it is required for bootloader updates, because a failed one must sign the backup to put it
back. The signed text and signature format are the signing tool's, checked against real releases.

## 3. Updates are jobs, one per device

An update runs in the service, not in a request: `device_firmware` starts it and returns; the device's
`job` in `state` carries the stage and progress (at most every 400 ms while bytes flow), and a `firmware`
event tells the device's chat and Telegram topic how it ended. `device_firmware_cancel` stops it at the
next step. The last confirmed STM app is kept in `<data>/devices/<id>/` (the host tools' own "good" record is
read, never written); bootloader backups and photos go there too.

## 4. Who may do what

- The owner sends everything from the app directly, without a confirmation step: they asked for it in
  place, as with `device_command`. Firmware updates and the firmware settings read files of the service's
  computer, so they are taken only from the computer's own app.
- cockpit's agent gets `device_wifi`, `device_arm`, `device_camera` and `device_firmware` beside the four
  tools of ADR 0017. Reads (Wi-Fi lists, the arm's state and poses, photos, releases, a job's state) run
  freely; everything else (switching or adding a network, the portal password, any arm motion, starting an
  update) waits for the owner's approval. More STM reads count as reads now (`STM BUS STATUS|STATS|CFG|RXQ|
  READ n`, `STM RF RAW STATUS|READ n`, `STM BLU R`, `STM BUS MASTER STATUS`).

## Consequences

- **A bootloader update can brick a board.** Power loss during the half-second copy, or a bootloader that
  never starts the app, needs a cable (SWD). The app says so before it starts and in the job's error.
- **Anyone with the signing key can flash every board.** It stays in the credential store and goes nowhere
  else; without it cockpit can only install images someone signed already.
- **Hermes and cockpit can still share a board**, but not an update: two hosts streaming into one OTA or
  bootloader session break each other's. Run one update from one place.
- **Protocol 35.** The installed desktop app must be rebuilt with the service, as with every bump.
