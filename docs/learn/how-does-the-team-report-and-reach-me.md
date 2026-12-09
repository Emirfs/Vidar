# How does the team report and reach me?

A person on a team tells you each morning how things went. When something is on fire and you do not answer,
they call again, then call someone else. `Reach` (`apps/service/src/reach.ts`) does the same for the bots.
Everything in it starts off; you turn it on in Field records › Settings, whose Setup list shows what is still off.

## Reports: the service counts, the lead writes

Every minute `Reach.tick()` checks whether a report is due:

- **The morning report:** at the report time, once a day.
- **The weekly report:** on its day, at the same time.

The numbers come from the service, not from a model, so they are right even when no bot is on.
`reportFacts()` counts them:

- **Incidents:** how many were opened, resolved and are still open, and the mean time from opening to
  resolving.
- **What waits on whom:** each open incident and who it waits on. That is you (it needs you), the technician
  of its work order, or the bot on it.
- **Forecasts:** how many were followed by the failure they warned of. An example is a "signal getting
  weaker" forecast followed by that box going offline.
- **Uptime:** each box's share of the period online, read from its `online` and `offline` events.
  `uptimePercent()` counts an outage from when the box went silent, not from when it was noticed. A site's
  uptime is the mean of its boxes.
- **The team:** how many incidents each bot resolved, plus open work orders, notices waiting for you and low
  stock.

What happens next depends on whether the lead bot is on:

- **The lead is on:** it is woken with these facts and writes the report in its own words, with what its team
  told it. It publishes the report with the `report` tool.
- **The lead is off, or has not written it within 20 minutes:** the service's own text (`reportText()`) goes
  out instead. On a quiet day that is one line.

A report lands in your Inbox and, with Reports switched on for a gateway, on your phone. The weekly report on
Field overview › Reports has a bar chart of uptime per device and a table of the numbers.

## Asking the lead from the phone

Write `@lead why did the AC box go offline yesterday?` from Telegram or WhatsApp. The lead answers with
evidence:

- the `report` tool's facts for any number of days;
- the incidents and the box's history;
- its team's conversations, through `agent_read`.

## Quiet hours

Between the quiet times, `Reach.pass()` decides which new inbox items reach the phone:

- Only critical incidents get through.
- The rest wait. When the quiet ends they go as one message: "While it was quiet (3): …".
- Approvals and questions are not inbox items, so a run you started can still ask you.
- The held items are kept in memory. A restart forgets to send them, but they stay in the Inbox.

## The escalation ladder

A critical incident that nobody takes up climbs one step every 30 minutes (you can change this):

1. It reaches your Inbox and phone when it opens.
2. A voice note goes to the phone, with `/ack <id>` to take it.
3. This app rings: a red bar over every page, with a ring sound, until you press "I'm on it".
4. The backup person you chose gets an inbox item. If there is none, the app keeps ringing.

Three things stop it:

- **You take it up:** "I'm on it", `/ack <id>` from the phone, or any change you make to the incident.
- **It is resolved.**
- **It is no longer critical.**

Telegram and WhatsApp bots cannot place phone calls, so the strongest signals are the voice note and the
ringing app.

## The operations board

Field overview › Now shows, live (above it, the counters while anything counts, else "All clear"):

- every site with its boxes, colored by state (in maintenance, a critical incident, offline, an incident, or
  fine), each with its state written next to it;
- the open incidents and how far up the ladder each one is;
- maintenance windows and rollouts under way;
- what each bot is doing now.
