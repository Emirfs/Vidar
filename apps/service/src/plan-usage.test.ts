import { expect, test } from "bun:test";
import { type Account, type Llm, UsageHttpError } from "@vidar/llm";
import { PlanUsagePoller } from "./plan-usage.ts";

const account = (id: string, kind: Account["kind"], extra: Partial<Account> = {}): Account => ({
  id,
  provider: "anthropic",
  label: id,
  kind,
  order: 0,
  createdAt: "2026-12-01T00:00:00.000Z",
  ...extra,
});

function setup(answer: (id: string) => Promise<unknown>) {
  let now = Date.parse("2026-12-15T09:00:00Z");
  const asked: string[] = [];
  const accounts = [account("personal", "oauth"), account("work", "oauth"), account("key", "api_key")];
  const llm = {
    accounts: () => accounts,
    refreshQuota: async (id: string) => {
      asked.push(id);
      return answer(id);
    },
  } as unknown as Llm;
  let changes = 0;
  const poller = new PlanUsagePoller(
    llm,
    () => changes++,
    () => now,
  );
  return {
    poller,
    asked,
    accounts,
    changes: () => changes,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

const reading = { observedAt: "2026-12-15T09:00:00.000Z", windows: [{ minutes: 300, usedPercent: 4 }] };

test("an asked-for read covers every login once; one asked again moments later answers from what is stored", async () => {
  const { poller, asked, changes, pass } = setup(async () => reading);
  await poller.refresh();
  expect(asked).toEqual(["personal", "work"]);
  expect(changes()).toBe(1);
  pass(10_000);
  await poller.refresh("work");
  expect(asked).toHaveLength(2);
  pass(30_000);
  await poller.refresh("work");
  expect(asked).toEqual(["personal", "work", "work"]);
});

test("a login that needs signing in is not read, and a refusal is written to the log once", async () => {
  const { poller, asked, accounts, changes, pass } = setup(async (id) => {
    if (id === "work") throw new UsageHttpError(401, undefined);
    return reading;
  });
  accounts[0] = account("personal", "oauth", { needsLogin: true });
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (line: string) => warnings.push(line);
  try {
    await poller.refresh();
    pass(60_000);
    await poller.refresh();
  } finally {
    console.warn = warn;
  }
  expect(asked).toEqual(["work", "work"]);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('"work"');
  expect(changes()).toBe(0);
});
