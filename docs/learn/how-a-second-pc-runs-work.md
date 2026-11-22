# How does a second PC run work?

Two cockpit services, one on each computer. The main one is where you look; the second one (the *worker*)
runs agents for it.

## Joining

1. On the main computer, Team › Machines › "Add a second PC" sends `worker_pair`. `Machines.openPairing`
   opens a one-time code and shows the command `bun run cockpit worker join <url> <code>`.
2. On the second PC, that command (`apps/service/src/cli.ts`) connects to the local service and sends
   `worker_join`. `WorkerLink.join` (`worker.ts`) posts the code to `<url>/worker/join`.
3. The main service's `RemoteAccess` hands it to `Machines.join`, which checks the code and answers with a
   new token. Only its hash is stored; the worker keeps the token in the OS credential store.

## Staying connected

The worker opens `wss://<url>/worker` with the token. Because the worker dials out, it works behind a router
or through the main computer's tunnel. It sends `hello` with what it offers, then a `heartbeat` every 15
seconds. `Machines` marks it offline when the socket closes or three heartbeats are missed, and the worker
reconnects with backoff.

## A run on the second PC

Starting a run with a `machineId` makes `RunManager.start` ask `Machines.engine` for that machine. It returns
an ordinary `Engine` whose `start` sends `run_start` over the socket. So the main service stores the run, its
events, approvals and cost exactly as for a local run; the board and inbox do not know the difference.

On the worker, `WorkerLink` starts the run with its own `RunManager` and real engine. Every event the engine
emits goes back as `run_event` with the main run's id (except the prompt, which the main service already
recorded), and the main side feeds it into the run's sink. Answering an approval on the main computer calls
the forwarding handle's `answer`, which sends `run_answer`; the worker passes it to its run.

## When it goes away

If the worker disappears, `Machines` emits `status: interrupted` into each of its live runs, so tasks move to
Review with the reason, and the worker stops those runs on its side.

## Try it

`apps/service/src/machines.test.ts` starts two services in one process, joins one to the other and runs a
scripted engine through it, approval and disconnect included.
