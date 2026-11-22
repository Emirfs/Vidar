import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Budget } from "@cockpit/protocol";
import { budgetViews, decide, localDay, nextMidnight } from "./budget.ts";
import { findLogs, type LogCursor, type Pricer, parseLog, readLog } from "./logs.ts";

const price: Pricer = (_provider, model, t) =>
  model === "known" ? t.inputTokens / 1000 + t.outputTokens / 100 : undefined;

const claudeLine = (id: string, output: number, model = "known") =>
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-11-20T10:00:00.000Z",
    cwd: "C:\\Projects\\a",
    requestId: `req_${id}`,
    message: {
      id: `msg_${id}`,
      model,
      usage: {
        input_tokens: 1000,
        output_tokens: output,
        cache_read_input_tokens: 50,
        cache_creation_input_tokens: 20,
        cache_creation: { ephemeral_1h_input_tokens: 20 },
      },
    },
  });

const ompHeader = JSON.stringify({ type: "session", id: "s1", cwd: "C:\\Projects\\b", timestamp: "x" });
const ompLine = (id: string, cost?: number) =>
  JSON.stringify({
    type: "message",
    id,
    timestamp: "2026-11-20T11:00:00.000Z",
    message: {
      role: "assistant",
      provider: "openai",
      model: "known",
      usage: {
        input: 300,
        output: 40,
        cacheRead: 7,
        cacheWrite: 0,
        ...(cost === undefined ? {} : { cost: { total: cost } }),
      },
    },
  });

describe("Claude Code logs", () => {
  test("one call logged once per content block counts once, with its final usage", () => {
    const records = parseLog(
      "claude-code",
      [claudeLine("1", 5), claudeLine("1", 200), claudeLine("2", 10)].join("\n"),
      { offset: 0 },
      price,
    );
    expect(records).toHaveLength(2);
    const first = records.find((r) => r.id.includes("msg_1"));
    expect(first).toMatchObject({
      source: "claude-code",
      provider: "anthropic",
      cwd: "C:\\Projects\\a",
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 50,
      cacheWriteTokens: 20,
      cacheWrite1hTokens: 20,
      costUsd: 1 + 2,
      costIsEstimate: true,
    });
  });

  test("synthetic messages, unknown models and lines without usage", () => {
    const records = parseLog(
      "claude-code",
      [
        claudeLine("1", 5, "<synthetic>"),
        claudeLine("2", 5, "mystery"),
        JSON.stringify({ type: "user", message: { content: "hi" } }),
        "not json",
      ].join("\n"),
      { offset: 0 },
      price,
    );
    expect(records.map((r) => [r.model, r.costUsd])).toEqual([["mystery", undefined]]);
  });
});

describe("omp logs", () => {
  test("calls take the folder and session from the header and keep omp's own cost", () => {
    const records = parseLog(
      "omp",
      [ompHeader, ompLine("a", 0.5), ompLine("b")].join("\n"),
      { offset: 0 },
      price,
    );
    expect(records.map((r) => [r.id, r.cwd, r.provider, r.costUsd])).toEqual([
      ["omp:s1:a", "C:\\Projects\\b", "openai", 0.5],
      ["omp:s1:b", "C:\\Projects\\b", "openai", 0.3 + 0.4],
    ]);
  });
});

describe("reading a growing log", () => {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-ledger-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("reads only complete new lines and keeps the omp header across reads", async () => {
    const path = join(dir, "session.jsonl");
    writeFileSync(path, `${ompHeader}\n${ompLine("a", 1)}\n${ompLine("b", 2).slice(0, 20)}`);
    let cursor: LogCursor = { offset: 0 };
    const first = await readLog("omp", path, cursor, price);
    expect(first.records.map((r) => r.id)).toEqual(["omp:s1:a"]);
    cursor = first.cursor;

    appendFileSync(path, `${ompLine("b", 2).slice(20)}\n`);
    const second = await readLog("omp", path, cursor, price);
    expect(second.records.map((r) => [r.id, r.cwd])).toEqual([["omp:s1:b", "C:\\Projects\\b"]]);

    const third = await readLog("omp", path, second.cursor, price);
    expect(third.records).toEqual([]);
  });

  test("a file that shrank is read again from the start", async () => {
    const path = join(dir, "rewritten.jsonl");
    writeFileSync(path, `${claudeLine("1", 5)}\n${claudeLine("2", 5)}\n`);
    const first = await readLog("claude-code", path, { offset: 0 }, price);
    writeFileSync(path, `${claudeLine("3", 5)}\n`);
    const second = await readLog("claude-code", path, first.cursor, price);
    expect(second.records.map((r) => r.id)).toEqual(["claude-code:msg_3:req_3"]);
  });

  test("finds logs in subfolders, such as subagent sessions", async () => {
    mkdirSync(join(dir, "proj", "sess", "subagents"), { recursive: true });
    writeFileSync(join(dir, "proj", "sess", "subagents", "agent.jsonl"), "");
    writeFileSync(join(dir, "proj", "notes.txt"), "");
    const found = await findLogs(join(dir, "proj"));
    expect(found).toEqual([join(dir, "proj", "sess", "subagents", "agent.jsonl")]);
    expect(await findLogs(join(dir, "missing"))).toEqual([]);
  });
});

describe("budgets", () => {
  const spend = {
    total: 9,
    byProvider: new Map([["anthropic", 4.5]]),
    byAccount: new Map([["acc1", 2]]),
    byUser: new Map([["ana", 3]]),
  };
  const budget = (
    id: string,
    scope: Budget["scope"],
    dailyUsd: number,
    action: Budget["action"],
    fallbackModel?: string,
  ): Budget => ({
    id,
    scope,
    dailyUsd,
    action,
    fallbackModel,
  });

  test("warning from 80%, reached from 100%, per scope", () => {
    const views = budgetViews(
      [
        budget("t", { kind: "total" }, 10, "alert"),
        budget("p", { kind: "provider", provider: "anthropic" }, 4, "alert"),
        budget("a", { kind: "account", accountId: "acc1" }, 5, "alert"),
        budget("u", { kind: "user", userId: "ana" }, 3, "alert"),
      ],
      spend,
    );
    expect(views.map((v) => [v.budget.id, v.spentUsd, v.state])).toEqual([
      ["t", 9, "warning"],
      ["p", 4.5, "reached"],
      ["a", 2, "ok"],
      ["u", 3, "reached"],
    ]);
  });

  test("a user's budget counts only that user's calls", () => {
    const views = budgetViews([budget("u", { kind: "user", userId: "ana" }, 3, "block")], spend);
    expect(decide(views, { provider: "anthropic", userId: "ana" })).toMatchObject({ kind: "block" });
    expect(decide(views, { provider: "anthropic", userId: "owner" })).toEqual({ kind: "go" });
  });

  test("a reached block beats a fallback; budgets outside the call's scope do not count", () => {
    const views = budgetViews(
      [
        budget("f", { kind: "provider", provider: "anthropic" }, 4, "fallback", "openai/gpt"),
        budget("b", { kind: "account", accountId: "acc1" }, 1, "block"),
      ],
      spend,
    );
    expect(decide(views, { provider: "anthropic", accountId: "acc1" })).toMatchObject({ kind: "block" });
    expect(decide(views, { provider: "anthropic", accountId: "acc2" })).toMatchObject({
      kind: "fallback",
      model: "openai/gpt",
    });
    expect(decide(views, { provider: "openai" })).toEqual({ kind: "go" });
  });

  test("days are local days and start over at local midnight", () => {
    const evening = new Date(2026, 10, 20, 23, 30);
    expect(localDay(evening)).toBe("2026-11-20");
    expect(nextMidnight(evening)).toEqual(new Date(2026, 10, 21));
  });
});
