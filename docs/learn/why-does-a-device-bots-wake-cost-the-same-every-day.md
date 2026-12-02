# Why does a device bot's wake cost the same every day?

A wake used to land in the bot's one endless chat. The model reads that whole conversation on every call,
so the hundredth day cost more than the first. When the chat filled up, it was summarised and details were
lost. Since ADR 0035 phase 2 most wakes start from the device home's files instead.

## 1. Clearing before the wake

Every wake goes through `AgentWaker.flush` (`apps/service/src/agent-waker.ts`). The order is:

1. it records the `wake` event;
2. it calls `prepare` (BotManager's `prepareWake` dep, wired in `server.ts` to
   `DeviceAgents.prepareWake`);
3. it sends the message.

`prepareWake` reads the chat's last 200 messages (`listChatMessagesTail`) and walks back from the end, up
to the last clear:

- It looks for a **user message with no `wake` event right before it**. That is the owner's own words.
  If they came less than 20 minutes ago (`OWNER_TALK_MS`), nothing happens: the owner and the bot are
  talking, and that conversation goes on.
- Otherwise, if anything was said since the last clear, it calls `ChatManager.clear`. The clear is stored
  as a `context` row with no messages, so it holds after a restart too. The chat still shows every
  message; only the model stops reading them.

## 2. What the wake brings instead

`DeviceHomes.briefing` is added after the wake's text and its goal reminder. It holds:

- `MEMORY.md`, cut at 12,000 characters;
- the last 6,000 characters of today's journal, or of yesterday's when today has none yet;
- the last 15 board events of today and yesterday, heartbeats left out.

So the model gets the job (system prompt), where it stopped (memory), what it just did (journal) and what
the board just did (events). It does not get thousands of old messages.

## 3. Why the memory is not in the system prompt

The system prompt is built once, when the chat's agent starts (`ChatManager.#start`). Phase 1 put
`MEMORY.md` there, so it went stale as soon as the bot rewrote the file. A system prompt that changes
would also make the provider write the prompt cache again (see "Why does saving tokens start with the
prompt cache?"). So `DeviceHomes.context` now only says where the home is and what each file is for, and
it never changes. The changing parts travel in the wake message, at the end, where they break nothing.

## 4. Fewer wakes, smaller prompts

- **Events are gathered.** A reboot sends `reset`, `online` and more within a second.
  `BotManager.deviceEvent` collects a device's events for 5 seconds (`EVENT_GATHER_MS`) and wakes the bot
  once with one line per event. An event's JSON keeps at most 600 characters.
- **Lists in the prompt are capped.**
  - A bot's prompt keeps its newest 25 lessons (`LESSONS_IN_PROMPT`), and every lesson stays in
    `LESSONS.md` in its folder.
  - It keeps its 15 most used recipes (`RECIPES_IN_PROMPT`).
  - It names at most 12 open incidents and maintenance windows (`CONTEXT_ITEMS` in `field.ts`). The
    incident and maintenance tools list the rest.

## 5. What this asks of the bot

The next wake knows only what the files say. That is why the home's prompt tells the bot, every time, to
rewrite `MEMORY.md` before its turn ends: what it is doing, where it stopped, what comes next. A bot that
forgets still has the journal, which Vidar writes for it, so the last tool calls are never lost.
