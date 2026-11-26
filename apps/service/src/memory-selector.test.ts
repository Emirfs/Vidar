import { expect, test } from "bun:test";
import type { AssistantMessage } from "@cockpit/llm";
import { openDatabase } from "./db.ts";
import { Ledger } from "./ledger.ts";
import { MemorySelector } from "./memory-selector.ts";
import { type FakeModel, fakeLlm } from "./testing.ts";

const route = { accountId: "local-test", model: "local/selector" };
const reply = (text: string): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "openai-completions",
  provider: "local",
  model: "selector",
  stopReason: "stop",
  timestamp: 0,
  usage: {
    input: 30,
    output: 3,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 33,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
});
function setup() {
  const db = openDatabase(":memory:");
  const model: FakeModel = { calls: [], script: [] };
  const llm = fakeLlm(model);
  const ledger = new Ledger(db, llm, []);
  const selector = new MemorySelector(db, ledger);
  const now = new Date().toISOString();
  db.addUser({ id: "reader", name: "Reader", role: "member", createdAt: now });
  db.accounts.upsert({
    id: route.accountId,
    kind: "local",
    label: "Local",
    provider: "local",
    order: 0,
    createdAt: now,
    baseUrl: "http://127.0.0.1:11434/v1",
  });
  const draft = {
    id: crypto.randomUUID(),
    revision: 0,
    title: "Release",
    source: "Private review",
    text: "Check manifest. Then test packaging.",
  };
  db.saveMemory("reader", draft);
  db.saveMemory("owner", { ...draft, id: crypto.randomUUID(), text: "Owner-only notes." });
  return { db, model, selector, draft };
}

test("private model selection requires a current route and account grant, sends no foreign facts and bills the member", async () => {
  const { db, model, selector } = setup();
  try {
    await expect(selector.digest("reader", route, "release")).rejects.toThrow("index-only");
    expect(() => selector.configure("reader", route)).toThrow("authorized");
    db.setAccountShared(route.accountId, true);
    selector.configure("reader", route);
    model.script.push(reply("[2]"));
    expect(await selector.digest("reader", route, "release")).toEqual([
      { title: "Release", text: "Then test packaging.", source: "Private review" },
    ]);
    expect(JSON.stringify(model.calls[0]?.context)).not.toContain("Owner-only");
    expect(JSON.stringify(model.calls[0]?.context)).not.toContain("Private review");
    expect(model.calls[0]?.accountId).toBe(route.accountId);
    expect(db.ledgerRows("2000-01-01", "2100-01-01", "reader")).toMatchObject([
      { source: "memory", userId: "reader", model: "selector" },
    ]);
    expect(db.ledgerRows("2000-01-01", "2100-01-01", "owner")).toEqual([]);
    db.setAccountShared(route.accountId, false);
    await expect(selector.digest("reader", route, "release")).rejects.toThrow("authorized");
    selector.configure("reader", null);
    expect(model.calls.length).toBe(1);
  } finally {
    selector.stop();
    db.close();
  }
});
test("unmatched search makes no call; invalid model output and a forgotten candidate yield no unsourced text", async () => {
  const { db, model, selector, draft } = setup();
  try {
    db.setAccountShared(route.accountId, true);
    selector.configure("reader", route);
    expect(await selector.digest("reader", route, "absent")).toEqual([]);
    expect(model.calls.length).toBe(0);
    model.script.push(reply("[99]"));
    await expect(selector.digest("reader", route, "release")).rejects.toThrow("unknown");
    model.script.push(reply("[1]"));
    const pending = selector.digest("reader", route, "release");
    db.forgetMemory("reader", draft.id, 1);
    expect(await pending).toEqual([]);
  } finally {
    selector.stop();
    db.close();
  }
});

test("a reached fallback budget refuses selection instead of sending memory to its alternate provider", async () => {
  const { db, model, selector } = setup();
  try {
    db.setAccountShared(route.accountId, true);
    selector.configure("reader", route);
    db.setBudget({
      id: "member-limit",
      scope: { kind: "user", userId: "reader" },
      dailyUsd: 0.01,
      action: "fallback",
      fallbackModel: "elsewhere/other",
    });
    const response = reply("[1]");
    response.usage.cost.input = 0.02;
    response.usage.cost.total = 0.02;
    model.script.push(response);
    await selector.digest("reader", route, "release");
    await expect(selector.digest("reader", route, "release")).rejects.toThrow("no fallback");
    expect(model.calls.map((c) => c.model)).toEqual([route.model]);
  } finally {
    selector.stop();
    db.close();
  }
});
