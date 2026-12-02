# How does a firmware update reach a field box?

The same way every other message does: in sealed letters through the public MQTT broker (see "How does an
ESP board talk to Vidar?"). What makes an update different is that it is long, it can break the board,
and the board must be able to refuse it.

## Why the board trusts an image

Every image comes with a *manifest*: its target (which kind of board it is for, e.g. `esp` or `stm-mhi`),
its version, its size, its SHA-256 and a signature. The signature is made with the firmware signing key
(an ECDSA P-256 private key that stays on the PC) over the text
`fieldai-fw|<target>|<version>|<size>|<sha256>`. The board has only the matching public key, compiled in,
so even someone who stole the board's AES key cannot install their own firmware.

`signManifest` and `verifyManifest` in `packages/devices/src/firmware.ts` do exactly what field-device's
`host/the signing tool` does. `parseManifest` checks that a `.manifest.json` really describes the `.bin` beside
it before anything is sent.

## The ESP32's own firmware

`pushEspFirmware` in `packages/devices/src/updates.ts`:

1. `ota_begin` with the manifest. The board checks the signature first and refuses (`bad_signature`,
   `wrong_target`) before writing a byte.
2. `ota_data` with 2 KB pieces, six at a time. The board writes them strictly in order and answers how far
   it got (`written`); if one got lost, the next round starts from there.
3. `ota_end`: the board checks the SHA-256, switches to the new slot and reboots.
4. Vidar waits for its `online` event (it started listening before step 3, so it cannot miss it), then
   asks `ota_status` until the new version runs and is no longer `pending_verify`.

The new image counts as good only after it joined Wi-Fi, reached the broker and opened a real message. If
it does not within five minutes, or crashes, the board's ROM goes back to the old image by itself and says
`rolled_back` in its next `online`. So a bad ESP image cannot strand a board.

## The STM32 app behind the ESP

The STM32 has a small bootloader, and the ESP passes bootloader lines to it (`stm_bl`). `pushStmApp`:
enter the bootloader, unlock the bridge with the manifest (the ESP checks the signature and hashes every
byte it forwards), `BL ERASE`, `BL W <offset> <hex>` in 128-byte pieces, `BL COMMIT <size> <crc>` (the
bootloader checks the CRC-32), `BL BOOT`. Then a health check: `STM STATUS` must name this board's app,
the new version, and its safety flag (for an air conditioner gateway, that its bus output is idle) must be
true. Only then `BL CONFIRM`. If anything fails, the last app this board confirmed (kept by Vidar under
`<data>/devices/<id>/`) is put back the same way.

## The STM32 bootloader itself

The riskiest one. `updateStmBootloader` first reads the whole 8 KB back (`STM BLU R`) and checks its CRC:
that is the backup. It then stages the new one, checks it, removes write protection if it was on, lets the
STM app copy it over (`STM BLU FLASH`, half a second), reads it back, puts protection back and tests that
the new bootloader starts the app. On failure it signs the backup and writes it back, which is why this
update needs the signing key in Vidar. A power cut during the copy still needs a cable (SWD).

## In the service and the app

`DeviceManager.firmware` (`apps/service/src/esp-devices.ts`) checks the image, its manifest and the board's
target, then runs the flow in the background as the device's *job*. Every step updates `job.stage`,
`done` and `total`, which reach the app in the next state frame (at most every 400 ms while bytes flow).
The Devices page's Firmware tab (`DeviceDetail.tsx`) shows it as a progress bar with Cancel. When the job
ends, a `firmware` event goes to the device's chat and Telegram topic.

To send one release to many devices, the Devices page has Rollouts under the list (`Rollouts.tsx`): the
canary first, then the rest a few at a time, each backed up before and watched after its update (see "How
does the health check find problems?"). Both live on the Devices page, so firmware is always found there; the
field overview only shows that a rollout runs.
