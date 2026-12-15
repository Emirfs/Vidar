/**
 * How much of the week's subscription is spent, a bar per plan: Claude's and Codex's weekly windows (the
 * most used account of each), with a tick where an even pace would be by now: the part of the window gone
 * by, from its reset time. Unlike `weeklyPace`, it does not need a fresh reading: the reset stays where it
 * is while nothing is called. Home shows them in its board's head and at the foot of the side panel. Styled
 * under `.usage-bars` in `home-cards.css`.
 */
import type { AccountView } from "@vidar/protocol";
import { msg, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { useNow } from "./ui.tsx";

const WEEK_MINUTES = 10_080;
const WEEK_MS = WEEK_MINUTES * 60_000;

/** The plans shown, by provider: their name in the board's head and, longer, in the panel. */
const PLANS = [
  { provider: "anthropic", name: "Claude", long: msg("Claude weekly"), tone: "claude" },
  { provider: "openai", name: "Codex", long: msg("Codex"), tone: "codex" },
] as const;

const weekOf = (account: AccountView) =>
  account.quota?.windows.find((window) => window.minutes === WEEK_MINUTES);

export function UsageBars({ variant }: { variant: "panel" | "board" }) {
  const { workspace } = useStore();
  // The pace tick moves by the minute.
  const now = useNow(60_000);
  const rows = PLANS.flatMap((plan) => {
    let account: AccountView | undefined;
    for (const candidate of workspace?.accounts ?? []) {
      if (candidate.provider !== plan.provider) continue;
      const used = weekOf(candidate)?.usedPercent;
      if (used !== undefined && (account === undefined || used > (weekOf(account)?.usedPercent ?? 0)))
        account = candidate;
    }
    const week = account && weekOf(account);
    if (!account || !week) return [];
    const used = Math.min(100, Math.max(0, Math.round(week.usedPercent)));
    const left = week.resetAt ? Date.parse(week.resetAt) - now : Number.NaN;
    // A reset already past (or unknown) says nothing about this week.
    const passed = left > 0 && left <= WEEK_MS ? Math.round((1 - left / WEEK_MS) * 100) : undefined;
    return [{ ...plan, account, used, passed }];
  });
  if (rows.length === 0) return null;
  return (
    <div className="usage-bars" data-variant={variant}>
      {rows.map((row) => (
        <span
          key={row.provider}
          className="usage-bar"
          data-tone={row.tone}
          title={
            row.passed === undefined
              ? row.account.label
              : `${row.account.label} · ${t("{percent}% of the week has passed", { percent: row.passed })}`
          }
        >
          <i className="usage-bar-mark" />
          {variant === "panel" ? t(row.long) : row.name}
          <span className="usage-bar-track">
            <i className="usage-bar-fill" style={{ width: `${row.used}%` }} />
            {row.passed !== undefined && <i className="usage-bar-tick" style={{ left: `${row.passed}%` }} />}
          </span>
          <em className="num">{t("{percent}%", { percent: row.used })}</em>
        </span>
      ))}
    </div>
  );
}
