# A second PC joins as a worker over the remote listener

The owner wants to start runs and tasks on another computer of theirs (a desktop with more power, a machine
with other tools) from the main cockpit, and see their events and answer their approvals there.

## 1. The worker is another cockpit service, connecting out

The second PC runs the same service. It joins with a one-time code the main service shows (`worker_pair`), by
`bun run cockpit worker join <url> <code>` or its Team page. The code is traded at `POST /worker/join` on the
main service's remote listener (sharing the pairing endpoint's 5 attempts a minute) for a worker token
(`cpw_…`, 256 bits). The main service keeps only its SHA-256 (`workers`, schema v12); the worker keeps the
token in its OS credential store (`worker:main`) and the address in the `worker` row of `gateways`.

The worker then opens one WebSocket to `/worker` on the main service's remote listener with
`Authorization: Bearer cpw_…`, and reconnects with backoff. The connection goes out from the worker, so it
works through Tailscale or a Cloudflare tunnel with no open port on the worker. A worker token opens only
`/worker`; a device token cannot open it.

Inbound connections from the main service to the worker were rejected: they would need a listener and an open
port on every worker.

## 2. Its own frames, defined in the protocol package

`packages/protocol/src/machines.ts` defines both directions. The worker says `hello` with what it offers
(engines and their availability, home folder, projects, recent folders), then a `heartbeat` with the same
every few seconds (15 s); three missed heartbeats or a closed socket make it offline. The main service sends
`run_start`, `run_send`, `run_answer`, `run_reply`, and `run_undo`/`run_stop`, which the worker answers with a
`result`. The worker sends `run_event` and `run_raw` back by the main service's run id.

## 3. A worker run is an ordinary run with a forwarding engine

`Machines` (`apps/service/src/machines.ts`) gives `RunManager` an `Engine` for a machine that forwards to the
worker, so a run there is stored, listed, followed by tasks and the inbox, and answered exactly like a local
one. The worker runs it with its own `RunManager` and real engine, so it shows in the worker's app too, and
sends every event back except the user's prompts, which the main service records itself. A worker can report
only runs it was given. Runs and tasks carry a `machineId`; only the owner can choose a machine.

## 4. Offline means interrupted

When the worker goes offline, the main service marks its live runs `interrupted`, and the worker stops them,
since nobody can answer their approvals any more. Removing a worker deletes its token, closes its socket
(4003) and interrupts its runs.

## Consequences

- Joining gives the main service full control of runs on the worker: any engine, any folder. Join only a
  main service you own.
- A run on a worker uses the worker's engines, logins and accounts; its spend is in the worker's ledger, and
  the main run shows the cost the events report.
- Both services must speak the same protocol version; a mismatch closes the link (4001).
