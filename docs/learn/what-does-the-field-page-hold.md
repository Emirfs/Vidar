# What does the Field page hold?

The Field page (`apps/desktop/src/FieldPage.tsx`) is what you and the field bots know about the field.
Behind it is `FieldManager` in `apps/service/src/field.ts`.

## Incidents

An incident is a problem someone follows until it is over: "Klima keeps dropping", "customer says the AC is
warm". Each one has:

- a severity (info, warning or critical);
- a status: open, being fixed, waiting, needs you, or resolved;
- the box and site it is about, and the bot on it;
- a log of every step, with who did it: `you`, `@tech`, or a device's agent.

A bot opens one with the `incident` tool when it finds a problem. When the same problem comes back while it
is still open, it is counted again ("seen 3 times") rather than opened twice. If it is now worse, its
severity goes up.

Handing an incident to a bot wakes that bot ("[Health check] Incident …"). The bot sets it to being fixed,
writes each step into the log, and resolves it with what fixed it, or hands it to you ("Needs you").

Warnings and critical ones show up in your Inbox and on Telegram or WhatsApp when they open, when they need
you, and when they are resolved. You can switch this off with "Field incidents" under Telegram & WhatsApp.

## Sites and boxes

A site is a place with boxes: the customer, the address, who to call, notes. The contact details stay on
this computer.

Each box has an identity card: its site, what it drives (e.g. "MHI VRF outdoor unit 2"), when it was
installed, and notes. Bots read and fill these in with the `site` and `box` tools.

## Maintenance

Start a window on a site or a box when someone works there ("filter change, 2 hours"). Until it ends:

- nothing is raised for it, unless you open an incident yourself;
- its device agent is not woken by its events;
- the bots leave it alone; `box` shows them the window.

From your phone: `/maintenance North plant 2 filter change`, and `/maintenance end North plant`.

## A box's history

Devices › a box › History lists what the box said: online, offline, firmware, and anything else its firmware
sends. Heartbeats are kept as a telemetry sample every 15 minutes (signal, uptime, boot count, reset
reasons). Each box keeps its newest 2000 records in `device_events`. Bots read the same history with
`box_history`, which is how they can see a box that drops every evening or a signal that keeps getting
weaker.
