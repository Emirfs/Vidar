# How does Usage forecast a plan limit?

A subscription (a Claude or ChatGPT login) has **plan windows**: a 5-hour one and a weekly one, each with
the share used and when it resets. Vidar reads them from the plan's usage endpoint every five minutes and
from the headers of each model call (see
[where do the account limits come from](where-do-account-limits-come-from.md)). The **Usage** page, Home
and the status bar turn the last reading into a forecast: will this window last until its reset? The
arithmetic lives in `apps/desktop/src/quota.ts`.

## 1. The window's clock
A window lasts `minutes` and ends at `resetAt`, so it opened `minutes` before the reset. From that:

- **Pace** (the white mark on the bar): the share of the window gone by *now*. Half-way through the week an
  even pace would be at 50 %. The bar is the whole limit and the whole week at once, so use past the mark is
  ahead of an even pace. The chip beside the percentage says by how much: "13 puan pay" is 13 points to
  spare.
- **Elapsed at the reading**: how long the window had been open when the provider answered
  (`observedAt`). A reading from three hours ago is projected from three hours ago, not from now.

## 2. The mean line
`forecastWindow` assumes the use goes on at the mean rate since the window opened:

$$\text{projected} = \text{used} \times \frac{\text{window length}}{\text{elapsed at the reading}}$$

47 % used 3.5 days into a week projects 94 % at the reset. When the line crosses 100 % before the reset it
says when: `opened + elapsed × 100 / used`. The status bar, the 5-hour window and the desktop
notifications use this line.

Two guards keep it honest:
- Before 5 % of a window has passed (15 minutes of a 5-hour window, about 8 hours of a week) one reading
  says too little, so only the share used is shown ("too early to tell").
- A window whose reset passed after the reading **started over**: its new use is unknown, never 0 %. The
  bar is empty until the next reading, 30 seconds after the reset.

## 3. The week at the recent pace
A week bends: a busy Monday after a quiet weekend makes the mean line too low. So for the weekly window
Home and the Usage page carry on **the last 24 hours** instead (`paceForecast`). The plan only reports a
percentage, so Vidar's ledger says how much of it fell in that day: of the week's calls on this login
(each weighed by what it would cost at API prices), the share made in the last 24 hours. That share times
the use is the day's use, and the forecast goes on at that much per day:

$$\text{projected} = \text{used} + \text{used} \times \text{share}_{24h} \times \text{days left}$$

40 % used four days in, a quarter of the calls in the last day: 10 % a day, 70 % at the reset. During the
week's first day, or when the ledger has no calls on the login (all the use came from the web), it falls
back to the mean line. The headline under the plan's name reads it out: "Bu hızla Perşembe %94", with the
last day's use and what the rest of the week allows a day ("günde en çok %22").

## 4. Risk and colour
Each window gets a risk: **fine** (green) under 80 % at the reset, **tight** (amber) from 80 %, **will run
out** (red) at 100 % or already used up, **unknown** after a reset. A reading older than 15 minutes keeps
its forecast but its number gets a `~`; the pane's header says when the readings were taken and ↻ reads
them again (`quota_refresh`).

`mostUrgent` runs over every account's windows and the status bar shows only the winner: "Claude %94 · Cuma
14:00" (the plan, its share used, the reset), amber or red by its risk. A click opens Usage.

## 5. What it went to
The ledger answers hour by hour since the oldest shown week began, with each call's bot and conversation
(see [how the ledger counts](how-the-ledger-counts.md)). The page splits each plan's use by bot in the
same weights: the week's bar and a chart of the week so far, stacked by bot, with the even pace dashed, the
forecast in the plan's colour and the weekends shaded. Calls with no bot (the owner's chats, Claude Code,
omp) are **Direct**. The table below adds the week up per bot: its share of each plan, its tokens and what
the same work would cost at API prices, an estimate, since a subscription charges nothing per token.

## Try it
Open **Usage** from the sidebar or click the plan item in the status bar. Hover a bot anywhere to light it
up in every bar, chart and row; click it for its week in the right panel. **Details** holds each plan's
windows (Opus too), models and tokens, the plan notifications and the daily budgets.
