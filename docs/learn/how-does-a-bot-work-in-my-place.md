# How does a bot work in my place?

A bot is a teammate with a job. It is not a chat you have to keep talking to. You give it a name, an
`@handle` and a job description: what it owns, what it does on its own, and when it must ask. After that,
it works when there is work.

## It is a chat that Vidar writes to

Each bot has its own chat and its own folder (`BotManager` in `apps/service/src/bots.ts`). Nobody needs to
type in that chat. The service writes to it when something needs the bot (`AgentWaker` in
`apps/service/src/agent-waker.ts`):

- You hand it a card on the Board and the card reaches To do, or you press Start on it.
- You write `@handle …` on Telegram or WhatsApp.
- Another agent writes to it with `agent_send`.
- Its periodic check comes up, or the next step of its goal is due.

Each wake starts with what woke it ("[Card handed over] …"). It shows as the head of an entry in the bot's
decision log (the History tab on its page; Live shows what it does now, Setup holds its job, its cards, what
you taught it and its recipes). Wakes that arrive while the bot works wait and reach it together when its turn ends. Its
turns run without approvals, like a person doing their job. The job description is what keeps it inside
its lane.

The bot's prompt gets:

- its job;
- its lead, or the bots it leads;
- what you taught it;
- its recipes;
- its open cards.

## How it works like a person

- **Cards:** the `card` tool moves its card to In progress, writes dated notes at the end of the card's
  description, and hands the card to another bot or back to you. When it moves a card to Review, the card
  lands in your Inbox.
- **Lessons:** when you correct it, it calls `lesson` and the rule is in its instructions from then on. From
  your phone, `/feedback @tech call me before restarting a box` does the same. The Bots page lists every
  lesson, and you can make it forget one.
- **Recipes:** when a job works, it saves the steps with `skill_save`, as a skill in its folder. Next time it
  loads that recipe instead of working it out again. `skill_used` counts how often each recipe worked.

## A team

A bot can have a lead. "Set up the field operations team" on the Bots page makes five, all off:

- **`@lead`:** takes any work, hands it on, follows up and reports to you.
- **`@tech`:** the boxes and the systems they drive.
- **`@infra`:** the broker, the service and the server.
- **`@engineer`:** the firmware repository, CI and releases.
- **`@fieldops`:** sites, customers, technicians and stock.

Every ESP device has a bot of its own too, the device's agent (see "How does a device's agent work on its
own?"): made with the device, it joins `@tech`'s team, and `@tech` hands it deep work on its device.

Read each job, change what does not fit, and turn the bots on one by one. On the Agents canvas they sit
between your conversations and your devices, with lines from the lead to its team.

## From your phone

`@lead how are the boxes?` on Telegram goes to the lead, and its answer comes back as `@lead: …` when it is
done. `/bots` lists your bots and what each is doing.
