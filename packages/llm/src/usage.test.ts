import { expect, test } from "bun:test";
import { createLlm } from "./llm.ts";
import { keepModelWindows, type PlanQuota } from "./quota.ts";
import { memorySecretStore } from "./secrets.ts";
import type { Account, AccountMetaStore } from "./types.ts";
import { claudeUsageQuota, codexUsageQuota, readPlanUsage, UsageHttpError } from "./usage.ts";

const at = new Date("2026-12-15T09:00:00Z");

// Recorded answers of `GET /api/oauth/usage`, tokens and ids removed.
const CLAUDE_LEGACY = {
  five_hour: { utilization: 21.0, resets_at: "2026-12-15T12:59:59.943648+00:00" },
  seven_day: { utilization: 62.0, resets_at: "2026-12-17T22:00:00.517315+00:00" },
  seven_day_oauth_apps: null,
  seven_day_opus: { utilization: 40.0, resets_at: "2026-12-17T22:00:00.517331+00:00" },
  seven_day_sonnet: { utilization: 3.0, resets_at: null },
  seven_day_cowork: null,
  extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
};
const CLAUDE_LIMITS = {
  limits: [
    { kind: "session", percent: 27.5, resets_at: "2026-12-15T11:00:00Z" },
    { kind: "weekly_all", percent: 61.2, resets_at: "2026-12-18T00:00:00Z" },
    {
      kind: "weekly_scoped",
      percent: 12,
      resets_at: "2026-12-18T00:00:00Z",
      scope: { model: { display_name: "Opus" } },
    },
  ],
};
// A recorded answer of `GET /backend-api/wham/usage`.
const CODEX = {
  plan_type: "plus",
  rate_limit: {
    allowed: true,
    limit_reached: false,
    primary_window: {
      used_percent: 9,
      limit_window_seconds: 18000,
      reset_after_seconds: 10800,
      reset_at: 1797336000,
    },
    secondary_window: { used_percent: 32, limit_window_seconds: 604800, reset_after_seconds: 300000 },
  },
  credits: { has_credits: false, unlimited: false, balance: "0" },
};

test("Claude's older answer: the account's windows, and Opus and Sonnet apart; OAuth apps and extra use are not limits", () => {
  expect(claudeUsageQuota(CLAUDE_LEGACY, at)).toEqual({
    observedAt: "2026-12-15T09:00:00.000Z",
    windows: [
      { minutes: 300, usedPercent: 21, resetAt: "2026-12-15T12:59:59.943Z" },
      { minutes: 10_080, usedPercent: 62, resetAt: "2026-12-17T22:00:00.517Z" },
    ],
    modelWindows: [
      { minutes: 10_080, usedPercent: 40, resetAt: "2026-12-17T22:00:00.517Z", model: "Opus" },
      { minutes: 10_080, usedPercent: 3, model: "Sonnet" },
    ],
  });
});

test("Claude's `limits` answer reads the same way", () => {
  expect(claudeUsageQuota(CLAUDE_LIMITS, at)).toEqual({
    observedAt: "2026-12-15T09:00:00.000Z",
    windows: [
      { minutes: 300, usedPercent: 27.5, resetAt: "2026-12-15T11:00:00.000Z" },
      { minutes: 10_080, usedPercent: 61.2, resetAt: "2026-12-18T00:00:00.000Z" },
    ],
    modelWindows: [{ minutes: 10_080, usedPercent: 12, resetAt: "2026-12-18T00:00:00.000Z", model: "Opus" }],
  });
  // An answer that names no window is no reading, not zero use.
  expect(claudeUsageQuota({ five_hour: null, seven_day: null }, at)).toBeUndefined();
  expect(claudeUsageQuota("<html>", at)).toBeUndefined();
});

test("ChatGPT's answer: window lengths from seconds, a reset from its time or from the seconds left", () => {
  expect(codexUsageQuota(CODEX, at)?.windows).toEqual([
    { minutes: 300, usedPercent: 9, resetAt: "2026-12-15T12:00:00.000Z" },
    { minutes: 10_080, usedPercent: 32, resetAt: "2026-12-18T20:20:00.000Z" },
  ]);
});

test("the request carries the bearer token and OAuth beta; a refusal keeps its status and wait", async () => {
  const seen: { url: string; headers: Headers }[] = [];
  const credential = {
    type: "oauth" as const,
    access: "token-1",
    refresh: "r",
    expires: Date.now() + 60_000,
  };
  const answers = [
    new Response(JSON.stringify(CLAUDE_LEGACY), { status: 200 }),
    new Response("slow down", { status: 429, headers: { "retry-after": "120" } }),
  ];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ url, headers: new Headers(init.headers) });
    return answers.shift();
  }) as unknown as typeof fetch;
  const signal = new AbortController().signal;
  expect((await readPlanUsage("anthropic", credential, fetchFn, signal, at))?.windows).toHaveLength(2);
  expect(seen[0]?.url).toBe("https://api.anthropic.com/api/oauth/usage");
  expect(seen[0]?.headers.get("authorization")).toBe("Bearer token-1");
  expect(seen[0]?.headers.get("anthropic-beta")).toBe("oauth-2025-04-20");
  const refused = await readPlanUsage("anthropic", credential, fetchFn, signal, at).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(UsageHttpError);
  expect(refused).toMatchObject({ status: 429, retryAfterMs: 120_000 });
  // A provider without an endpoint is never asked.
  expect(await readPlanUsage("kimi-coding", credential, fetchFn, signal, at)).toBeUndefined();
  expect(seen).toHaveLength(2);
});

test("refreshQuota stores the reading as the account's quota; a call's headers keep its model windows", async () => {
  const accounts = new Map<string, Account>();
  const meta: AccountMetaStore = {
    list: () => [...accounts.values()],
    upsert: (a) => void accounts.set(a.id, a),
    remove: (id) => void accounts.delete(id),
    recordQuota: (id, quota) => {
      const account = accounts.get(id);
      if (account) accounts.set(id, { ...account, quota: quota ?? undefined });
    },
    rotation: () => "failover",
    setRotation: () => {},
    fallbackModel: () => undefined,
    setFallbackModel: () => {},
  };
  const secrets = memorySecretStore();
  meta.upsert({
    id: "a1",
    provider: "anthropic",
    label: "Personal",
    kind: "oauth",
    order: 0,
    createdAt: at.toISOString(),
  });
  meta.upsert({
    id: "k1",
    provider: "anthropic",
    label: "Key",
    kind: "api_key",
    order: 1,
    createdAt: at.toISOString(),
  });
  await secrets.set(
    "a1",
    JSON.stringify({ type: "oauth", access: "t", refresh: "r", expires: Date.now() + 600_000 }),
  );
  let asked = 0;
  const fetchFn = (async () => {
    asked++;
    return new Response(JSON.stringify(CLAUDE_LEGACY));
  }) as unknown as typeof fetch;
  const llm = createLlm({ meta, secrets, fetch: fetchFn });
  const signal = new AbortController().signal;
  const quota = await llm.refreshQuota?.("a1", signal);
  expect(accounts.get("a1")?.quota).toEqual(quota as PlanQuota);
  expect(await llm.refreshQuota?.("k1", signal)).toBeUndefined();
  expect(asked).toBe(1);

  const fromHeaders: PlanQuota = {
    observedAt: "2026-12-15T10:00:00.000Z",
    windows: [{ minutes: 300, usedPercent: 30 }],
  };
  expect(keepModelWindows(fromHeaders, quota, at.getTime()).modelWindows).toEqual([
    { minutes: 10_080, usedPercent: 40, resetAt: "2026-12-17T22:00:00.517Z", model: "Opus" },
  ]);
  // Once past its reset, a model window says nothing more.
  expect(
    keepModelWindows(fromHeaders, quota, Date.parse("2026-12-18T00:00:00Z")).modelWindows,
  ).toBeUndefined();
});
