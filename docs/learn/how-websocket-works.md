# How does WebSocket work?

A normal web request is a letter: the browser asks, the server answers once, and the line goes
quiet. If the server learns something new a second later, it cannot tell you until you ask again.

A **WebSocket** is a phone call. The client dials once, both sides stay on the line, and **either
side can talk at any time**. That is what Vidar needs: the service has to say "a run is waiting
for you" the moment it happens, without the app asking every second.

## The conversation in Vidar
```mermaid
sequenceDiagram
  participant App as Desktop app
  participant S as Service
  App->>S: connect ws://127.0.0.1:7420
  App->>S: hello (protocol v1, I am "desktop")
  S->>App: welcome (status)
  Note over S: another window connects
  S->>App: status (clients: 2)
```

Every message is one line of JSON with a `type`. The list of allowed messages lives in one place,
`packages/protocol/src/index.ts`, and both sides import it. That file is the **contract**: if it
changes, the service and every client change in the same commit.

## Three habits that keep it robust
1. **Check every message on arrival.** A frame is just text; it could be anything. `parseFrame` checks it against the schema (a Zod schema) and drops what does not fit. The service never leaves a bad frame unanswered: `clientFrameProblem` names what was wrong (`Bad ledger_query request: from: Invalid input: expected string, received number.`, `Unknown request type "x".`), the service prints it to its log as `Refused a client frame: …`, and answers. A frame with a request `id` gets a failed `ack` for that id (`ok: false`, the problem as `error`), the same answer a request that fails inside the service gets, so the app or CLI waiting on that id stops waiting at once instead of timing out. A frame without an id gets a `bad_frame` `error` message.
2. **Say hello first, with a version.** The app sends its protocol version. If the service speaks another one, it answers `protocol_mismatch` and hangs up, and the app shows "Needs update" instead of failing in strange ways later.
3. **Expect the line to drop.** `useService.ts` reconnects by itself: after 1 s, then 2, 4, 8, up to 15 s between tries. When the service comes back, the app is live again without a reload.

## Push, not poll
The app never asks "anything new?". The service **publishes** to every connected client when
something changes (today: someone connected or left). Uptime is not sent every second either: the
service sends its start time once, and the app counts from it.
