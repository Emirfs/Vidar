# How does a work order reach a technician?

Some problems cannot be fixed from afar: a dead power supply, a loose cable, a box that needs swapping. Then
a person has to go. The field operations bot (`@fieldops`) prepares that visit the way an office would, and
`FieldOps` (`apps/service/src/field-ops.ts`) carries it. The same class keeps the customer notices and the
stock.

## The work order

A bot writes one with the `work_order` tool, or you write one on Field › Work orders. It holds:

- **The place:** a site and a box. A box's own site is filled in when only the box is named.
- **The problem:** what is wrong, as seen from afar, and the incident it belongs to.
- **The plan:** numbered steps a person can follow without the bot, and the parts to take from stock.
- **The people and time:** a technician from your cockpit team, and when the visit is planned.

Saving it does three things:

1. **A board card** "Work order: …" is assigned to the technician. The card holds the site's address and
   contact, the box, the steps and the parts. As the order moves, the card follows it: open is To do, planned
   is In progress, done is Review.
2. **An inbox item** reaches the technician ("Work order for you"). With a gateway on, it reaches their phone
   too.
3. **The incident waits:** its status becomes "waiting", with a note naming the order.

## The report

The technician opens the Field page, where they see only their own work orders. They write what they found
and did, then press "Report done", or plan the visit first. Moving the card to Done on the board counts as
done too.

A report wakes a bot:

- the bot on the incident, if there is one;
- otherwise the field operations bot.

That bot checks the box with `@tech` and resolves the incident with what fixed it. If the problem is still
there, it writes a new work order.

Only the owner and that order's technician may report on it; the service checks this
(`work_order_report` in `server.ts`).

## Customer notices: drafts only

When a customer is affected, the bot drafts a message with `customer_notice` to the site's contact. A bot
never sends anything to a customer:

1. The draft lands in your inbox, and on Field › Customer notices.
2. You change the text if you like, then approve or reject it. From the phone, use `/notices`,
   `/approve <id>` or `/reject <id> [why]`.
3. An approved notice gives you a link that opens it in your own WhatsApp (`wa.me`) or mail app (`mailto:`)
   with the text filled in. You send it from there, then mark it sent.

The bot that wrote the draft hears your decision and your note, so it learns how you want customers spoken
to. The site's contact details stay in the local database, never in the repository or a GitHub issue.

## Stock

Field › Stock lists the spare boxes and parts, each with a quantity, a minimum and a place. Bots take items
out with the `stock` tool when a work order uses them.

When an item falls below its minimum, a "Stock low: …" incident opens for the field operations bot, so it can
tell the lead what to order. It is critical when the item runs out. Restocking resolves the incident by
itself.
