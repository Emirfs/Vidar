# How does the health check find problems?

Every few minutes, and a few seconds after a box drops, comes back, updates or reports an error,
`FieldScanner` (`apps/service/src/field-scan.ts`) runs the health rules from
`apps/service/src/field-health.ts`. They are plain functions over each box's state and its history in
`device_events`, so no model is called until something is actually wrong.

## What the rules look for

- **Connection:** silent for 10 minutes (critical after 2 hours), or three drops within an hour.
- **Errors and crashes:**
  - an event named like an error, alarm, fault or panic;
  - a restart after a crash: the boards report ESP-IDF reset codes, and 4 (panic), 5–7 (watchdogs) and
    9 (brownout) count, while power-on and software restarts do not;
  - three restarts in an hour.
- **Updates:** an update that failed, a new image rolled back, or one still unconfirmed after 30 minutes.
  An STM that does not answer counts here too.
- **Signal:** weaker than the limit, but only if that is not the box's own normal. A box that has always sat
  at −85 dBm far from its access point is not a problem.
- **Drift:** firmware unlike most of the fleet, or a Wi-Fi network unlike the box's last backup.
- **Forecasts:**
  - a signal 8 dB below the box's usual over the last day;
  - three times more restarts than it usually has.

  Both warn before the box actually fails.
- **Many at once:**
  - two thirds of a site's boxes silent is one site outage (think power or network);
  - most of the fleet silent is one fleet outage (think broker or internet);
  - boxes on one firmware failing the same way is a firmware suspicion for `@engineer`.

## What happens with a finding

- **Opening:** a new finding opens an incident by `vidar` and hands it to the field technician bot when it
  is on (the lead otherwise). A firmware suspicion goes to the engineer.
- **Repeats:** a finding that is still there opens nothing new. If it gets worse, for example from warning to
  critical, the incident is counted again and goes up.
- **Clearing:** when the finding is gone, the incident is resolved with "The health check no longer sees it",
  unless you had it escalated to yourself.
- **Maintenance:** boxes and sites in maintenance are skipped.

The health checks start off: turning them on (Field records › Settings) raises everything that is wrong at that moment, so an upgrade never fills your phone by itself. The limits live on the same tab, folded under "Advanced" with their defaults; "Check now" runs the rules at once.

## Backups and rollouts

- **Backups:** once a day each online box is backed up: its STATUS, STM STATUS and saved Wi-Fi networks.
  Passwords never come back from a board, so they are not in a backup.
- **Rollouts** (`apps/service/src/rollouts.ts`) send a firmware release out in stages:
  1. The first box goes alone.
  2. Each box is backed up, updated, then watched with the same rules for 15 minutes, judged only on what it
     said since its update.
  3. If the box is healthy, the next boxes follow two at a time.
  4. A bad box stops everything. It gets its old image back (when that image is in the releases folder),
     and the technician gets a critical incident.
