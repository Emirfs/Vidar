# How does Vidar read a board on USB?

Through `SerialHub` (`apps/service/src/usb-serial.ts`, ADR 0035 phase 3). It lists the computer's serial
ports, keeps one monitor open per port linked to a device, and writes every line to the device home's
`serial/<day>.log` and to the owner's windows.

## 1. Bun has no serial port, so a helper holds it

On Windows each open port is a small child process. PowerShell compiles about twenty lines of C#
(`HELPER`) over .NET's `SerialPort`:

- a thread copies the port's bytes to stdout;
- stdin takes commands: `W <base64>` writes bytes, `R` pulses reset, `Q` closes.

The script goes to PowerShell base64-encoded (`-EncodedCommand`), so no quoting can break it. On Linux
and macOS the helper is `stty … raw` and `cat` on the device file. There is no reset there.

## 2. Why opening the port does not reboot the board

An ESP32-S3's own USB (vendor `303A`, product `1001`) treats the port's two control lines as a reset
button. Opening a port with .NET's default settings briefly drives RTS on with DTR off, and that resets
the chip. The bench boards printed `rst:0x15 (USB_UART_CHIP_RESET)` the moment a test opened them. The
helper opens with **DTR on and RTS off**, which never makes that pair.

`R` makes the pair on purpose, for 150 ms: DTR off, RTS on, then back. That is `device_serial` op
`reset` and the identify step below.

## 3. Lines, not bytes

`#take` cuts what arrives at newlines and removes ESP-IDF's colour codes and control characters (`clean`).
A line with no newline yet shows after 300 ms. Each device keeps its last 1,000 lines in memory for the
bot (`read`). Windows get new lines in batches every 250 ms as `device_serial` frames, and
`store.tsx` keeps 1,000 per device. The home's log marks each line:

- `<` the board printed it;
- `>` it was sent to the board;
- `#` it is a note of Vidar's.

## 4. Which board is on which port?

A port is linked to a device in its home's `.vidar/device.json` (`usbPort`), never in SQLite. The owner
picks a port in the box's pane (its ⋯ menu: "Change its USB port"), or presses "Find boards on USB" on the
Boxes board (`device_usb_identify`, `identify`):

1. take the ESP ports that are not linked;
2. for each one: open it, reset the board, and wait up to 45 s for an `online` event over MQTT from a
   device not linked yet;
3. link that device to the port, close the port, and go on to the next one.

The boards reboot one at a time. That is the price of finding them without any firmware change.

## 5. Flashing

`device_flash` (`flash`) needs esptool. `systemSerial.esptool` looks for:

1. `VIDAR_ESPTOOL`;
2. `esptool` on PATH;
3. `python -m esptool`.

Vidar never installs it. The flash goes like this:

1. the monitor closes so esptool can take the port;
2. esptool runs `write_flash <offset> <image>` at 921600 baud;
3. progress becomes `#` notes in the serial stream every 10 %;
4. a copy of the image goes to the home's `firmware/`;
5. the monitor opens again.

`0x10000` is an ESP-IDF app image, and `0x0` is a merged image.

## 6. What the bench boards print

Today the two bench boards print only the ROM's boot lines on USB: their firmware logs to its UART, not
to the USB port. Everything the firmware prints on USB from now on lands here by itself, with no change in
Vidar.
