# A device's agent is a bot

Vidar had two kinds of agent that work on their own: a device agent (ADR 0021), one per ESP device, woken by
its board's events; and bots (ADR 0022), named teammates with a job, among them the field technician
(`@tech`), who looks after every device. Both ran in YOLO with the same device tools, through the same
`AgentWaker`, with nearly the same panel (live, decision log, plan). They did not know about each other: a
board going offline woke the device agent, and the incident the health check opened for the same drop woke
`@tech`. The only link was one sentence in `@tech`'s job ("deep work on one device's protocol goes to that
device's own agent"). The owner found the two hard to tell apart.

## Decision

A device's agent is a bot with the role `device` and a `deviceId` (`Bot.deviceId`, protocol 65).

- **Made with the device.** Adding a device makes its bot, off (`DeviceAgents.adopt`, from the device
  listener's `added`). Its model is the device chat's, else the latest chat's, else the first one offered; with
  no model yet the bot is made later (the next start, or turning the agent on). Its handle comes from the
  device's name (`north-vrf`, a number when taken); a renamed device renames its bot, not its handle.
- **Gone with the device.** `bot_remove` refuses a device bot; removing the device removes it, with its
  notebook and protocol cards. `bot_create` refuses the role `device`.
- **Its chat is the device's chat**, the one its Telegram topic talks to (forwarded, as before). A device
  that had no chat gets one from the bot, linked back to the device.
- **What wakes it:** everything that wakes a bot (cards, `@handle` from the phone, other agents, its check,
  its goal, an incident handed to it) plus its board's events (`event`, heartbeats excepted, not while the
  device is in maintenance). Its goal steps and checks wait while the board is offline, and its state is then
  `offline`.
- **Its tools and prompt:** a bot's tools and job, with the device as the device tools' home
  (`deviceAccess(bot.deviceId)`), the device's chat context and its notebook and cards in the prompt. It
  writes to other agents as its device (`device:<id>`), so the Agents canvas still draws one card per device,
  and `@handle` reaches it as that device.
- **A team member.** It reports to the field technician when there is one; a team set up later takes the
  device bots that have no lead. `@tech`'s job tells it to hand deep work on a device, or an incident about
  it, to that device's bot.
- **One set of settings.** `device_agent_set`, the Devices page's Agent tab and the device tools' goal calls
  (`device_goal`) are kept and go to the device's bot through `DeviceAgents`, which is now a thin layer over
  `BotManager` that also keeps the notebook and cards. `DeviceAgentView` gains `botId`, and its `lastTrigger`
  is any wake trigger.

## Carrying over

No schema change: bots are JSON rows. At start, each device without a bot gets one, carrying its old agent's
settings from `device_agents` (on, paused, goal, check interval) once; `device_agents` is no longer written.

## Consequences

- The Bots page lists every device's bot under `@tech`, with Notebook and Protocols tabs and Open the device;
  the device's Agent tab links back to it. The field overview's team list leaves device bots out, since the
  devices are on the board above it.
- Anything a bot has, a device's agent now has too: lessons (`/feedback @handle`), recipes, cards, incidents
  handed to it, a lead to report to.
- The device's agent keeps full control of its board, firmware included, with no approval floor: the owner's
  decision (ADR 0020, ADR 0021) is unchanged.
- ADR 0021's device-agent waker is replaced; its notebook, protocol cards, agent messages and canvas stay.
