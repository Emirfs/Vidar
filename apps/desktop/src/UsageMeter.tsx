/**
 * What a conversation is using, under its message box: how full the agent's context is, and how much of
 * the model account's 5-hour and weekly plan windows is spent, with when each resets. Plan windows come
 * from the provider's own response headers (`AccountView.quota`); Vidar makes no extra calls for them.
 */
import type { AccountView, ContextBreakdown, ModelView } from "@vidar/protocol";
import { shortFolder } from "./FolderInput.tsx";
import { locale, msg, percent, t } from "./i18n.tsx";
import { FolderIcon } from "./icons.tsx";
import { Popover } from "./Popover.tsx";
import { isStale, windowLabel } from "./quota.ts";
import { type Request, useStore } from "./store.tsx";
import { folderLabel, formatCost, useNow } from "./ui.tsx";

/** Keep-warm choices of a chat, in minutes (ADR 0028). */
const KEEP_WARM: readonly [number, string][] = [
  [0, msg("Off")],
  [30, msg("30 minutes")],
  [60, msg("1 hour")],
  [120, msg("2 hours")],
  [240, msg("4 hours")],
];

/**
 * Vidar's agent summarises older messages once a call's prompt passes this share of the window, and never
 * later than this many tokens (harness `compactThreshold`).
 */
const COMPACT_AT = 0.75;
const COMPACT_CEILING_TOKENS = 690_000;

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
  const time = date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  if (days < 1 && date.getDate() === new Date(now).getDate()) return time;
  if (days < 7) return `${date.toLocaleDateString(locale(), { weekday: "short" })} ${time}`;
  return date.toLocaleDateString(locale(), { day: "numeric", month: "short" });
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
  /**
   * What the conversation spent so far. Tokens read back from the prompt cache cost a fraction of new ones,
   * so they are counted apart instead of inflating the total.
   */
  spend?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    costUsd: number;
    costIsEstimate: boolean;
  };
  /** A chat's keep-warm setting and the request that changes it; runs have none. */
  keepWarm?: { minutes: number; set: (minutes: number) => Request };
}

interface UsageRow {
  key: string;
  label: string;
  /** The label for the small chip beside the model. */
  short: string;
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
      label: t("Context"),
      short: t("Context"),
      percent: contextPercent,
      value:
        contextTokens === undefined
          ? "—"
          : size
            ? `${compact(contextTokens)} / ${compact(size)}`
            : compact(contextTokens),
      detail:
        contextTokens === undefined
          ? t("Shown after the agent's next model call")
          : t("Older messages are summarised past {percent}%", {
              percent: Math.round(
                Math.min(COMPACT_AT, size ? COMPACT_CEILING_TOKENS / size : COMPACT_AT) * 100,
              ),
            }),
    },
  ];
  for (const w of quota ? [...quota.windows].sort((a, b) => a.minutes - b.minutes) : []) {
    const stale = quota ? isStale(quota, w, now) : false;
    rows.push({
      key: String(w.minutes),
      label:
        w.minutes === 10_080
          ? t("Week")
          : w.minutes % 60 === 0
            ? t("{hours} hours", { hours: w.minutes / 60 })
            : windowLabel(w.minutes),
      short:
        w.minutes === 10_080
          ? t("wk")
          : w.minutes % 60 === 0
            ? t("{hours}h", { hours: w.minutes / 60 })
            : t("{minutes}m", { minutes: w.minutes }),
      percent: w.usedPercent,
      value: `${stale ? "~" : ""}${percent(Math.round(w.usedPercent))}`,
      detail: `${w.resetAt ? t("Resets {when}", { when: resetText(w.resetAt, now) }) : t("Reset unknown")}${stale ? t(" · last reported a while ago") : ""}`,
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
    .map(([name, tokens]) => `${name} ${compact(tokens)}`);
  const parts: [string, number][] = [
    [t("Instructions"), b.system],
    [t("Notes"), b.notes],
    [t("Tool schemas ({count})", { count: b.toolCount }), b.tools],
    [t("Your messages"), b.user],
    [t("Answers"), b.assistant],
    [
      top.length > 0 ? t("Tool results · {tools}", { tools: top.join(", ") }) : t("Tool results"),
      b.toolResults,
    ],
  ];
  return parts.filter(([, tokens]) => tokens > 0).sort((x, y) => y[1] - x[1]);
}

/** Usage this high (context or a plan window, in percent) shows beside the model; lower stays in the menu. */
export const USAGE_SHOWN_AT = 70;

/**
 * The usage at a glance, beside the model: a ring for the context and one for the shortest plan window
 * (the weekly one joins when it gets high). A click shows every number with its reset time. With `quiet`
 * it shows only once something reaches {@link USAGE_SHOWN_AT}; the composer's menu has the details anyway.
 */
export function UsageIndicator(props: UsageProps & { quiet?: boolean }) {
  const { rows } = useUsage(props);
  const [context, ...windows] = rows;
  const shown = windows.filter((row, index) => index === 0 || (row.percent ?? 0) >= USAGE_SHOWN_AT);
  const summary = rows.map(
    (row) => `${row.label} ${row.percent === undefined ? "—" : percent(Math.round(row.percent))}`,
  );
  if (props.quiet && !rows.some((row) => (row.percent ?? 0) >= USAGE_SHOWN_AT)) return null;
  return (
    <Popover
      label={t("Usage")}
      title={summary.join(" · ")}
      className="usage-indicator"
      panelClassName="usage-panel"
      width={280}
      trigger={
        <>
          <Ring percent={context?.percent} />
          <span className="num">{context?.percent === undefined ? "—" : percent(context.percent)}</span>
          {shown.map((row) => (
            <span key={row.key} className="usage-indicator-window" data-stale={row.stale || undefined}>
              <Ring percent={row.percent} />
              <span className="num">
                {row.short} {row.value}
              </span>
            </span>
          ))}
        </>
      }
    >
      <UsageDetails {...props} />
    </Popover>
  );
}

/** Every usage number with its reset time, the spend here and the cache keep-warm choice. */
export function UsageDetails(props: UsageProps) {
  const { rows, account, windowsKnown } = useUsage(props);
  const { request } = useStore();
  const { spend, keepWarm } = props;
  const cached = spend?.cacheReadTokens ?? 0;
  const parts = breakdownParts(props.contextBreakdown);
  return (
    <>
      <ul className="usage-rows">
        {rows.map((row) => (
          <li key={row.key} data-stale={row.stale || undefined}>
            <div className="usage-row-head">
              <span className="usage-row-label">{row.label}</span>
              <span className="num">
                {row.percent === undefined ? row.value : percent(Math.round(row.percent))}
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
              <ul className="usage-breakdown muted" aria-label={t("Where the context goes")}>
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
      {spend && (
        <p className="usage-panel-foot muted">
          {t("Spent here: {tokens} new tokens", {
            tokens: compact(Math.max(0, spend.inputTokens - cached) + spend.outputTokens),
          })}
          {cached > 0 && t(" · {cached} read from the cache", { cached: compact(cached) })}
          {spend.costUsd > 0 && ` · ${formatCost(spend)}`}
        </p>
      )}
      {keepWarm && (
        <label className="field usage-keep-warm">
          <span className="field-label">{t("Keep the cache warm")}</span>
          <select
            value={keepWarm.minutes}
            onChange={(event) => void request(keepWarm.set(Number(event.target.value)))}
          >
            {KEEP_WARM.map(([minutes, label]) => (
              <option key={minutes} value={minutes}>
                {t(label)}
              </option>
            ))}
          </select>
          <span className="muted">
            {t(
              "Refreshes the prompt cache shortly before it expires, so a reply after a pause reads the conversation cheaply instead of writing it again. Each refresh costs a cache read.",
            )}
          </span>
        </label>
      )}
      {account && (
        <p className="usage-panel-foot muted">
          {windowsKnown
            ? t("{account} · from the provider's last answer", { account: account.label })
            : account.kind === "oauth"
              ? t("{account} · plan limits show after the next answer", { account: account.label })
              : t("{account} · an API key has no plan limits", { account: account.label })}
        </p>
      )}
    </>
  );
}

/** The folder a conversation works in, as a chip; the full path on hover. */
export function FolderChip({ cwd }: { cwd: string }) {
  const { workspace } = useStore();
  const label = folderLabel(cwd, workspace?.homeDir);
  return (
    <span className="folder-chip" title={t("Working in {folder}", { folder: cwd })}>
      <FolderIcon />
      <span>{shortFolder(label)}</span>
    </span>
  );
}

/** What a conversation spent so far, as `UsageIndicator` shows it. */
export type UsageSpend = NonNullable<UsageProps["spend"]>;
