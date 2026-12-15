# How does Usage forecast a plan limit?

A subscription (a Claude or ChatGPT login) has **plan windows**: a 5-hour one and a weekly one, each with
the share used and when it resets. Vidar reads them from the plan's usage endpoint every five minutes and
from the headers of each model call (see
[where do the account limits come from](where-do-account-limits-come-from.md)). The **Usage** page, Home
and the status bar turn the last reading into a forecast: will this window last until its reset? The
arithmetic lives in `forecastWindow` in `apps/desktop/src/quota.ts`.

## 1. The window's clock
A window lasts `minutes` and ends at `resetAt`, so it opened `minutes` before the reset. From that:

- **Pace** (the thin white mark on the bar): the share of the window gone by *now*. Half-way through the
  week an even pace would be at 50 %; use left of the mark is ahead of plan, right of it behind.
- **Elapsed at the reading**: how long the window had been open when the provider answered
  (`observedAt`). A reading from three hours ago is projected from three hours ago, not from now.

## 2. The straight line
The forecast assumes the use goes on at the mean rate since the window opened:

$$\text{projected} = \text{used} \times \frac{\text{window length}}{\text{elapsed at the reading}}$$

47 % used 3.5 days into a week projects 94 % at the reset. When the line crosses 100 % before the reset,
Usage says when: `opened + elapsed × 100 / used` ("will use up the weekly limit around Friday 14:00").
It is labelled **estimate**: a quiet weekend or a busy evening bends the real curve.

Two guards keep it honest:
- Before 5 % of a window has passed (15 minutes of a 5-hour window, about 8 hours of a week) one reading
  says too little, so only the share used is shown ("too early to tell").
- A window whose reset passed after the reading **started over**: its new use is unknown, never 0 %. The
  bar is empty and grey until the next reading, 30 seconds after the reset.

## 3. Risk and colour
Each window gets a risk: **fine** (green) under 80 % at the reset, **tight** (amber) from 80 %, **will run
out** (red) at 100 % or already used up, **unknown** (grey) after a reset. A reading older than 15 minutes
keeps its forecast but its number gets a `~` and the card says "as of 07:33".

The account's card takes the colour, the face and the headline of its most urgent window (`moreUrgent`:
worse risk first, then the earlier run-out, then the fuller one), and the cards are sorted the same way.

## 4. The status bar
`mostUrgent` runs the same comparison over every account's windows and the bottom line shows only the
winner: "Claude %94 · Cuma 14:00" (the plan, its share used, the reset), amber or red by its risk. A click
opens Usage.

## 5. The rest of the page
Below the plan cards the ledger's days (`ledger_query`, see [how the ledger counts](how-the-ledger-counts.md))
give today, this week (from Monday), this month and the mean per day of the chosen range, each as tokens
and as billed · ≈estimated dollars (`apps/desktop/src/usagePeriods.ts`). The month's end is the same
straight line: the month so far scaled by its length over the days gone. A strip shows tokens per day for
the last 90 days; the cost chart, the breakdown by model, engine, account or folder and the daily budgets
follow.

## Try it
Open **Usage** from the sidebar or click the plan item in the status bar. Hover a bar's white mark to see
where an even pace would be now.
