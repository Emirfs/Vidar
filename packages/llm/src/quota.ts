export interface PlanWindow {
  minutes: number;
  usedPercent: number;
  resetAt?: string;
}
/** A window that counts one model family's use only, e.g. Claude's weekly Opus limit. */
export interface ModelWindow extends PlanWindow {
  /** The model family as the provider names it: `Opus`, `Sonnet`. */
  model: string;
}
export interface PlanQuota {
  observedAt: string;
  /** The account's own windows: the short (5-hour) and the weekly one. */
  windows: PlanWindow[];
  /** Windows of one model family, from the plan's usage endpoint (`usage.ts`); response headers carry none. */
  modelWindows?: ModelWindow[];
}

/**
 * A reading from response headers carries the account's windows only; the model windows of the last usage
 * reading stay until their reset.
 */
export function keepModelWindows(next: PlanQuota, previous: PlanQuota | undefined, now: number): PlanQuota {
  if (next.modelWindows) return next;
  const kept = previous?.modelWindows?.filter((w) => w.resetAt !== undefined && Date.parse(w.resetAt) > now);
  return kept?.length ? { ...next, modelWindows: kept } : next;
}

function numeric(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name)?.trim();
  if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/** Keep only explicitly reported account windows. A missing field or HTTP 429 is not zero usage. */
export function planQuota(provider: string, headers: Headers, at: Date): PlanQuota | undefined {
  const windows: PlanWindow[] = [];
  function add(minutes: number | undefined, used: number | undefined, reset: number | undefined) {
    if (!minutes || !Number.isSafeInteger(minutes) || used === undefined || used > 100) return;
    const resetAt =
      reset && Number.isSafeInteger(reset) && reset <= 253402300799
        ? new Date(reset * 1000).toISOString()
        : undefined;
    windows.push({ minutes, usedPercent: used, ...(resetAt ? { resetAt } : {}) });
  }
  if (provider === "openai") {
    for (const window of ["primary", "secondary"]) {
      const prefix = `x-codex-${window}-`;
      add(
        numeric(headers, prefix + "window-minutes"),
        numeric(headers, prefix + "used-percent"),
        numeric(headers, prefix + "reset-at"),
      );
    }
  } else if (provider === "anthropic") {
    for (const [window, minutes] of [
      ["5h", 300],
      ["7d", 10080],
    ] as const) {
      const prefix = `anthropic-ratelimit-unified-${window}-`;
      const fraction = numeric(headers, prefix + "utilization");
      add(minutes, fraction === undefined ? undefined : fraction * 100, numeric(headers, prefix + "reset"));
    }
  }
  return windows.length ? { observedAt: at.toISOString(), windows } : undefined;
}
