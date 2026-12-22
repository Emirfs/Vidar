# 0067. Vidar's own work is served to any engine

Status: accepted (2026-12-22)

## Context

The owner asked why his agents feel worse than in omp or Tern and whether to keep building, fork or start
over. The answer came from what he does in Vidar, counted in `vidar.db` and the ledger on 2026-12-22.

What the agents call (10,075 tool calls of his chats, runs and bots):

| Tools | Share of calls |
|---|---|
| Core coding tools every coding agent has (shell, read, edit, search, plan…) | 89.9 % |
| ESP boards (`device_*`, `protocol_card`) | 4.7 % |
| Jira | 0.1 % |
| The rest (other agents, memory, the app itself, mail, CAD…) | 5.3 % |

Where the money went since 2026-11-20 (`$3,867` in the ledger): 56 % on developing Vidar itself, 14 % on the
firmware repositories that are his job, 3 % on the device bots. In the same weeks Vidar's repository got 707
commits and the firmware repository he works on most got 18.

What the bots' wakes look like, over the seven days before 2026-12-22 (`wake` events of their chats):

| Bot | Wakes | What they were |
|---|---|---|
| A watcher whose whole job is to run one script and pass on its output | 1,908 periodic checks | The script printed "nothing" nearly every time |
| A device bot on a board that restarts in a loop | 278 board events, 104 periodic checks | `online`, `offline` and the same fault again and again; checks that ended "nothing new" |

So two things are true at once. What only Vidar has is small and is not the model loop: the boards over MQTT,
the bots that are woken, the agents writing to each other, the shared memory, Jira on the board, the phone.
And most of the effort went into the part that every coding agent already does and that omp and Claude Code do
better: the loop, the model layer, caching, thinking levels, the plan, helpers.

The roadmap's step 4 said the opposite: "Vidar's own engine stays and takes omp's useful ideas in its own
way". Each idea taken that way is code to keep up with a moving target.

## Decision

### 1. The loop is replaceable; what only Vidar has is not

Vidar keeps what only it has and offers it to whichever engine thinks. Its own engine is not removed by this
decision, and it gets no new features until the test below is done: thinking levels, the plan's review, helper
agents and the like come with an engine that already has them, or are built after the test says the own engine
stays.

The test (one day, the roadmap's next step): the same two real jobs, a device bot's analysis round and a
firmware update of the test board, on Vidar's engine, on Claude Code and on omp, compared by result and by
cost in the ledger. If an outside engine does at least as well, bots and new chats move to it and the own loop
and model layer are deleted afterwards. If not, the own engine stays and its roadmap goes on.

Two things are built now because they are needed whichever way the test ends.

### 2. A wake check: the service looks before a model is called

A bot and a schedule may carry a `check` (`WakeCheck` in `packages/protocol/src/wake-check.ts`): a command,
and optionally a pattern for "nothing new". The service runs the command itself, in the shell the agent's
`shell` tool uses (`runWakeCheck`, `apps/service/src/wake-check.ts`):

- nothing printed, or output matching the pattern: nothing starts, no model is called, and the view's
  `quietAt` says when;
- anything else: the bot is woken, or the schedule fires, with what the command printed in the message;
- a non-zero exit or no end within two minutes is never "nothing new": a bot is woken with the failure (once
  for the same failure in a row), a schedule records a failed fire, so three in a row turn it off and Health
  shows it.

For a bot the command runs only once nothing would hold the wake back (its hours, an offline board, a nearly
spent plan window, an error being retried), so a command that remembers what it reported does not report into
nothing. For a schedule it runs after preflight and not while the schedule's run still works on the last fire.
"Run now" always starts.

A check is a command the service runs outside any turn and its approvals. An agent that asks for one through
`vidar_do` (`bot_set` or `schedule_set` with a `check`) waits for the owner in every approval mode.

A new fire status for a quiet check was not added: an older client would fail to parse the whole state. A
quiet check stores no fire at all, which also keeps the last real fires in view.

### 3. A board that repeats itself wakes its bot once

`online`, `offline` and `fault` (told apart by fault code) from a board whose bot has no goal in progress wake
it once; the same event again wakes it after an hour, then after two, four… up to a day while it keeps coming,
with the count of those held, and counts as new once it stayed away that long (`#repeated` in `bots.ts`). The
events are in the device's history either way. A bot working on a goal hears every event: it may be waiting
for the board to come back.

### 4. Vidar's own tools are an MCP server

The service answers the Model Context Protocol on its loopback address (`McpEndpoint`,
`apps/service/src/mcp-server.ts`):

- `http://127.0.0.1:7420/mcp`: an agent outside Vidar. The boards, the memory and Jira, and it lists and reads
  the other agents. It cannot write to them: they would have nobody to answer.
- `http://127.0.0.1:7420/mcp/as/<handle>`: that bot. Its device as the device tools' home, its cards, lessons,
  recipes and goal, and it writes to other agents in its own name. Its job and its device's context come with
  the handshake.
- `http://127.0.0.1:7420/mcp/as/run:<id>`: that run of the owner's, which writes to other agents as itself.

The tools are the ones Vidar's own agent calls, built from the same access objects, with the same rules as the
handshake's instructions (`servedTools`, `packages/harness/src/served.ts`): one implementation, whichever
engine calls. These five groups are what the owner named as what he cannot work without; the mail, GitHub,
CAD, circuit board and app tools are not served yet.

Approval moves to the caller. Claude Code and omp ask their own user before a tool call, so a call that
arrives runs. A call the tool refuses is refused; a call that waits for the owner in every mode (a bot told to
ask first, Jira set to ask) is refused with the reason, because the server cannot show an approval card. No
tool is marked read-only: a tool's tier says when Vidar's loop asks, not that a call changes nothing.

The address is the loopback listener's, with its rule: a program on this computer may connect, a web page (an
`Origin` the app does not have) may not. No token is added: the same listener's WebSocket already does
everything for whoever reaches it. The remote listener does not serve MCP.

The server keeps no session. A tool call's answer is a Server-Sent Events stream with a comment line every 15
seconds, since asking another agent and waiting for its answer can take longer than an HTTP client waits for
response headers; a client that does not accept a stream gets JSON.

## Consequences

- With a check command, a bot whose news comes from a script costs a model call only when there is news. The
  watcher above becomes the reviewer bot's own check and is turned off.
- The same memory cards reach Claude Code and omp outside Vidar, which the roadmap's "One memory" step asks
  for.
- Engine adapters do not yet hand the MCP address to the runs they start, so a Claude Code or omp run inside
  Vidar gets these tools only when its own configuration names the server. That wiring belongs to the test.
- Protocol 124 only adds: `check` on a bot, on `bot_set` and on a schedule, `quietAt` on their views.
- Repeated-event state and `quietAt` live in memory: after a restart the first repeat wakes the bot again.
