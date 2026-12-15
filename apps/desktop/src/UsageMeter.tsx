/**
 * What a conversation is using, under its message box: how full the agent's context is, and how much of
 * the model account's 5-hour and weekly plan windows is spent, with when each resets. Plan windows come
 * from the plan's usage endpoint, read every five minutes, and each call's response headers
 * (`AccountView.quota`).
 */
import type { AccountView, ContextBreakdown, ModelView } from "@vidar/protocol";
import type { ReactNode } from "react";
import { shortFolder } from "./FolderInput.tsx";
import { locale, percent, t } from "./i18n.tsx";
import { FolderIcon } from "./icons.tsx";
import { Popover } from "./Popover.tsx";
import { isStale, startedOver, windowLabel } from "./quota.ts";
import { useStore } from "./store.tsx";
import { folderLabel, formatCost, useNow } from "./ui.tsx";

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
      label: t("Context"),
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
    const over = startedOver(w, now);
    const stale = quota ? isStale(quota, w, now) : false;
    rows.push({
      key: String(w.minutes),
      label:
        w.minutes === 10_080
          ? t("Week")
          : w.minutes % 60 === 0
            ? t("{hours} hours", { hours: w.minutes / 60 })
            : windowLabel(w.minutes),
      percent: over ? 0 : w.usedPercent,
      value: over ? "–" : `${stale ? "~" : ""}${percent(Math.round(w.usedPercent))}`,
      detail: over
        ? t("Started over; the new use shows within minutes")
        : `${w.resetAt ? t("Resets {when}", { when: resetText(w.resetAt, now) }) : t("Reset unknown")}${stale ? t(" · last reported a while ago") : ""}`,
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

/**
 * The composer's context ring, always there: how full the conversation's context is, "context N%" on
 * hover, coloured as it nears full. A click shows the context's numbers and the spend here (and what
 * `children` add, a chat's keep-warm choice); the plan windows stay in the status bar.
 */
export function ContextRing({ children, ...props }: UsageProps & { children?: ReactNode }) {
  const { contextPercent } = useUsage(props);
  return (
    <Popover
      label={t("Context")}
      title={
        contextPercent === undefined
          ? t("Context: shown after the agent's next model call")
          : t("context {percent}", { percent: percent(contextPercent) })
      }
      className="context-ring"
      panelClassName="usage-panel"
      width={280}
      trigger={<Ring percent={contextPercent} />}
    >
      <UsageDetails {...props} contextOnly />
      {children}
    </Popover>
  );
}

/**
 * Every usage number with its reset time and the spend here. With `contextOnly` (the composer's context ring) it
 * is about this conversation alone: the context row with its breakdown folded, and the spend; the plan
 * windows stay in the status bar and the ring beside the model.
 */
export function UsageDetails({ contextOnly = false, ...props }: UsageProps & { contextOnly?: boolean }) {
  const usage = useUsage(props);
  const { account, windowsKnown } = usage;
  const rows = contextOnly ? usage.rows.filter((row) => row.key === "context") : usage.rows;
  const { spend } = props;
  const cached = spend?.cacheReadTokens ?? 0;
  const parts = breakdownParts(props.contextBreakdown);
  const breakdown = parts.length > 0 && (
    <ul className="usage-breakdown muted" aria-label={t("Where the context goes")}>
      {parts.map(([label, tokens]) => (
        <li key={label}>
          <span>{label}</span>
          <span className="num">{compact(tokens)}</span>
        </li>
      ))}
    </ul>
  );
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
            {row.key === "context" &&
              breakdown &&
              (contextOnly ? (
                <details className="usage-breakdown-fold">
                  <summary>{t("Where the context goes")}</summary>
                  {breakdown}
                </details>
              ) : (
                breakdown
              ))}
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
      {account && !contextOnly && (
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

/** What a conversation spent so far, as `UsageDetails` shows it. */
export type UsageSpend = NonNullable<UsageProps["spend"]>;
