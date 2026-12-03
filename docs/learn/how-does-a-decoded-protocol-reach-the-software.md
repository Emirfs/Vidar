# How does a decoded protocol reach the software?

A device's bot keeps each protocol it works out on a **protocol card** (ADR 0021, ADR 0037). The software
that will drive the units is written from these cards, so a card says not only what the frames look like but
what each one does, and how sure the bot is of it.

## What a card holds

`ProtocolCard` in `packages/protocol/src/devices.ts`:

- **Facts:** medium, brand, model, frequency, encoding, frame layout, checksum, captured frames.
- **Commands** (`ProtocolCommand`): name ("Power on"), what it does on the unit, direction (board → unit,
  unit → board, both), an example frame in hex, its parameters ("mode=cool, temp=24"), its status and evidence.
- **Fields** (`ProtocolField`): byte ("3" or "3-4"), bits ("0-4"), name, values and their meaning
  ("0x10=16 … 0x1E=30"), unit, status and evidence.
- **Confidence:** guess, partial or confirmed for the whole card.

## A finding goes in at once, and counts once it is proven

The bot writes every command or field the moment it finds one, with `protocol_card` `op: "command"` or
`op: "field"` (`packages/harness/src/devices.ts`). It goes in as `guess`. The same name replaces the entry,
so the bot saves it again as `verified` once it has proof. `DeviceAgents.saveFinding` and `checkFindings` in
`apps/service/src/device-agents.ts` keep the rules:

- **verified needs evidence:** at least one `{ kind, detail }`, where kind is `bus` (the unit's answer frame),
  `camera` (a photo in the device's `camera/`), `owner` (the owner's words) or `other`. Without it the save
  is refused and the bot is told to give evidence or keep it a guess.
- **confirmed needs every command verified**, and at least one command.
- **A new guess on a confirmed card** makes it partial again.

The device bot's prompt says the same (`DECODING_RULES`), and tells it to search the web for the unit's
protocol and to use the other boards: the device tools take any device by name, so one board can listen
while another sends, and `agent_send` asks their bots.

## Where it lands

Every save writes the card again into the device's home, `protocols/` (`DeviceHomes.writeProtocols` in
`apps/service/src/device-homes.ts`):

| File | For |
| --- | --- |
| `<title>-<id>.md` | Reading: the facts, the Commands and Fields tables, examples, notes |
| `<title>-<id>.xlsx` | Excel: sheets Card, Commands, Fields, Examples (each frame split into bytes) |
| `<title>-<id>.json` | Software: the whole card with `format: "vidar.protocol/1"` and the device |
| `protocols.xlsx`, `protocols.json` | Every card of the device, with how many commands are verified |

In the app, the device's Protocols tab shows the same tables; the status column is amber for a guess and
green for verified, and its tooltip lists the evidence.
