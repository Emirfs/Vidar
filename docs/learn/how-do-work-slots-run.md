# How do five-hour work slots run?

In **Settings → Schedules**, choose **New schedule** and the `workdays` example. Pick a real task, run or existing chat, enter the work, then save. For `workdays 09:00-18:00 Europe/Istanbul`, starts are 09:00 and 14:00, Monday through Friday. The closing time is exclusive. This is a service-side timer, independent of which computer or phone has the UI open. Named-zone slots require a Bun runtime with Temporal (tested on 1.4.2).

The service stores the next instant in SQLite before dispatch. If the machine wakes more than a minute after a slot starts, the scheduler advances to the next slot instead of catching up outside working hours. A missing wall-clock time at a clock change is skipped and a repeated time fires only once. **Run now** is an explicit request independent of the timer. Existing `daily` and cron schedules keep their previous catch-up behavior. A scheduled chat can continue from its stored conversation without keep-alive messages; five hours between starts is not proof the provider opened or reset a quota window.

## When the five-hour window is used up

A work slot with a quota reserve and a pinned subscription account is checked before it starts (`quotaHold` in `packages/protocol/src/quota-pacing.ts`). If the provider's last response reported the short window at 100%, the slot is **held**, and no model call is made. `shortWindowReset` reads when that window resets, as the provider reported it. The scheduler (`#fire` in `apps/service/src/scheduler.ts`) then moves the next start to one minute after the reset, only when both conditions hold:

- the new time is inside working hours (`withinWorkHours` in `apps/service/src/cron.ts`);
- it is earlier than the next regular slot.

Otherwise the regular slot stands. A reset after closing time never causes an evening call. The held fire says which case applied. The reset time comes from ordinary responses only; the scheduler never sends a request to find it.
