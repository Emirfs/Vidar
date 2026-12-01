/**
 * What a conversation is using, under its message box: how full the agent's context is, and how much of
 * the model account's 5-hour and weekly plan windows is spent, with when each resets. Plan windows come
 * from the provider's own response headers (`AccountView.quota`); cockpit makes no extra calls for them.
 */
import type { AccountView, ContextBreakdown, ModelView } from "@cockpit/protocol";
import { shortFolder } from "./FolderInput.tsx";
import { FolderIcon } from "./icons.tsx";
import { Popover } from "./Popover.tsx";
import { isStale, windowLabel } from "./quota.ts";
import { useStore } from "./store.tsx";
import { folderLabel, useNow } from "./ui.tsx";

/** cockpit's agent summarises older messages once a call's prompt passes this share (harness COMPACT_AT). */
const COMPACT_AT = 0.75;

const compact = (tokens: number): string =>
  tokens >= 1_000_000
    ? `${Number((tokens / 1_000_000).toFixed(1))}M`
    : tokens >= 1000
      ? `${Math.round(tokens / 1000)}k`
      : String(tokens);

/** `14:20` today, `Mon 09:00` within a week, else the date. */
function resetText(at: string, now: number): string {
  const date = new Date(at);
  const days = (date.getTime() - now) / 86_400_000;
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (days < 1 && date.getDate() === new Date(now).getDate()) return time;
  if (days < 7) return `${date.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** The model a conversation names: a `provider/modelId` ref, or the bare id an engine reported. */
export function findModel(models: readonly ModelView[], model: string | undefined): ModelView | undefined {
  if (!model) return undefined;
  return models.find((m) => m.ref === model) ?? models.find((m) => m.id === model);
}

/**
 * The account whose plan the conversation spends: the chosen one, else the provider's account that last
 * reported its windows (rotation uses the provider's accounts in order, skipping limited ones).
 */
function accountFor(
  accounts: readonly AccountView[],
  provider: string | undefined,
  accountId: string | undefined,
): AccountView | undefined {
  if (accountId) return accounts.find((a) => a.id === accountId);
  if (!provider) return undefined;
  const own = accounts.filter((a) => a.provider === provider);
  return (
    own
      .filter((a) => a.quota)
      .sort((a, b) => Date.parse(b.quota?.observedAt ?? "") - Date.parse(a.quota?.observedAt ?? ""))[0] ??
    own[0]
  );
}

const toneOf = (percent: number): "warning" | "negative" | undefined =>
  percent >= 90 ? "negative" : percent >= 70 ? "warning" : undefined;

/** A small ring filled to `percent`, coloured by how close it is to full. */
function Ring({ percent }: { percent: number | undefined }) {
  const r = 6;
  const length = 2 * Math.PI * r;
  const filled = percent === undefined ? 0 : (Math.min(100, Math.max(0, percent)) / 100) * length;
  return (
    <svg
      className="usage-ring"
      data-tone={percent === undefined ? undefined : toneOf(percent)}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r={r} className="usage-ring-track" />
      <circle
        cx="8"
        cy="8"
        r={r}
        className="usage-ring-fill"
        strokeDasharray={`${filled} ${length}`}
        transform="rotate(-90 8 8)"
      />
    </svg>
  );
}

interface UsageProps {
  /** `provider/modelId`, or the bare model id an engine reported. */
  model: string | undefined;
  /** The model's provider when `model` is a bare id. */
  provider?: string;
  accountId?: string;
  contextTokens?: number;
  /** Where the latest call's prompt went (ADR 0028), shown under the context row. */
  contextBreakdown?: ContextBreakdown;
}

interface UsageRow {
  key: string;
  label: string;
  percent: number | undefined;
  value: string;
  detail: string;
  stale?: boolean;
}

/** Context fill and the plan windows of the account the conversation spends, as rows. */
function useUsage({ model, provider, accountId, contextTokens }: UsageProps) {
  const { models, workspace } = useStore();
  const now = useNow(30_000);
  const view = findModel(models, model);
  const size = view?.contextWindow;
  const account = accountFor(workspace?.accounts ?? [], view?.provider ?? provider, accountId);
  const quota = account?.quota;
  const contextPercent =
    contextTokens !== undefined && size ? Math.round((contextTokens / size) * 100) : undefined;
  const rows: UsageRow[] = [
    {
      key: "context",
      label: "Context",
      percent: contextPercent,
      value:
        contextTokens === undefined
          ? "—"
          : size
            ? `${compact(contextTokens)} / ${compact(size)}`
            : compact(contextTokens),
      detail:
        contextTokens === undefined
          ? "Shown after the agent's next model call"
          : `Older messages are summarised past ${Math.round(COMPACT_AT * 100)}%`,
    },
  ];
  for (const w of quota ? [...quota.windows].sort((a, b) => a.minutes - b.minutes) : []) {
    const stale = quota ? isStale(quota, w, now) : false;
    rows.push({
      key: String(w.minutes),
      label: w.minutes === 10_080 ? "Week" : windowLabel(w.minutes).replace("-hour", " hours"),
      percent: w.usedPercent,
      value: `${stale ? "~" : ""}${Math.round(w.usedPercent)}%`,
      detail: `${w.resetAt ? `Resets ${resetText(w.resetAt, now)}` : "Reset unknown"}${stale ? " · last reported a while ago" : ""}`,
      stale,
    });
  }
  return { rows, account, contextPercent, windowsKnown: rows.length > 1 };
}

/** The breakdown as labelled parts, largest first, empty parts left out. */
function breakdownParts(b: ContextBreakdown | undefined): [string, number][] {
  if (!b) return [];
  const top = Object.entries(b.byTool)
    .slice(0, 3)
    .map(([name, t]) => `${name} ${compact(t)}`);
  const parts: [string, number][] = [
    ["Instructions", b.system],
    ["Notes", b.notes],
    [`Tool schemas (${b.toolCount})`, b.tools],
    ["Your messages", b.user],
    ["Answers", b.assistant],
    [top.length > 0 ? `Tool results · ${top.join(", ")}` : "Tool results", b.toolResults],
  ];
  return parts.filter(([, tokens]) => tokens > 0).sort((x, y) => y[1] - x[1]);
}

/**
 * The usage at a glance, beside the model: a ring for the context and one for the shortest plan window
 * (the weekly one joins when it gets high). A click shows every number with its reset time.
 */
export function UsageIndicator(props: UsageProps) {
  const { rows, account, windowsKnown } = useUsage(props);
  const parts = breakdownParts(props.contextBreakdown);
  const [context, ...windows] = rows;
  const shown = windows.filter((row, index) => index === 0 || (row.percent ?? 0) >= 70);
  const summary = rows.map(
    (row) => `${row.label} ${row.percent === undefined ? "—" : `${Math.round(row.percent)}%`}`,
  );
  return (
    <Popover
      label="Usage"
      title={summary.join(" · ")}
      className="usage-indicator"
      panelClassName="usage-panel"
      width={280}
      trigger={
        <>
          <Ring percent={context?.percent} />
          <span className="num">{context?.percent === undefined ? "—" : `${context.percent}%`}</span>
          {shown.map((row) => (
            <span key={row.key} className="usage-indicator-window" data-stale={row.stale || undefined}>
              <Ring percent={row.percent} />
              <span className="num">
                {row.label === "Week" ? "wk" : row.label.replace(" hours", "h")} {row.value}
              </span>
            </span>
          ))}
        </>
      }
    >
      <ul className="usage-rows">
        {rows.map((row) => (
          <li key={row.key} data-stale={row.stale || undefined}>
            <div className="usage-row-head">
              <span className="usage-row-label">{row.label}</span>
              <span className="num">
                {row.percent === undefined ? row.value : `${Math.round(row.percent)}%`}
                {row.key === "context" && row.percent !== undefined && (
                  <span className="muted"> · {row.value}</span>
                )}
              </span>
            </div>
            <span
              className="usage-row-bar"
              data-tone={row.percent === undefined ? undefined : toneOf(row.percent)}
            >
              <span style={{ width: `${Math.min(100, row.percent ?? 0)}%` }} />
            </span>
            <span className="usage-row-detail muted">{row.detail}</span>
            {row.key === "context" && parts.length > 0 && (
              <ul className="usage-breakdown muted" aria-label="Where the context goes">
                {parts.map(([label, tokens]) => (
                  <li key={label}>
                    <span>{label}</span>
                    <span className="num">{compact(tokens)}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {account && (
        <p className="usage-panel-foot muted">
          {windowsKnown
            ? `${account.label} · from the provider's last answer`
            : account.kind === "oauth"
              ? `${account.label} · plan limits show after the next answer`
              : `${account.label} · an API key has no plan limits`}
        </p>
      )}
    </Popover>
  );
}

/** The folder a conversation works in, as a chip; the full path on hover. */
export function FolderChip({ cwd }: { cwd: string }) {
  const { workspace } = useStore();
  const label = folderLabel(cwd, workspace?.homeDir);
  return (
    <span className="folder-chip" title={`Working in ${cwd}`}>
      <FolderIcon />
      <span>{shortFolder(label)}</span>
    </span>
  );
}
