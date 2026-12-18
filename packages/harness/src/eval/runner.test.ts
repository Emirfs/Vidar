import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Account, AssistantMessage, CallRequest, Llm } from "@vidar/llm";
import { emptyUsage } from "@vidar/llm";
import { scriptedAnswer, textBlock, toolCallBlock } from "@vidar/llm/testing";
import { ESTIMATE, estimateCost, evalTable, firstRequestTokens, runEval, totalsOf } from "./runner.ts";
import { EVAL_TASKS } from "./tasks.ts";

const account: Account = {
  id: "acc-1",
  provider: "faux",
  label: "Work key",
  kind: "api_key",
  order: 0,
  createdAt: "2026-12-18T00:00:00.000Z",
};

/** An `Llm` that answers each call with `reply(request)`; every answer costs 1 000 input and 100 output tokens. */
function fakeLlm(reply: (request: CallRequest) => AssistantMessage): Llm {
  const unsupported = (): never => {
    throw new Error("not used by the eval");
  };
  return {
    providers: () => [],
    accounts: () => [account],
    models: async () => [],
    addApiKey: unsupported,
    addLocal: unsupported,
    login: unsupported,
    remove: unsupported,
    reorder: unsupported,
    rename: unsupported,
    setRotation: unsupported,
    rotation: () => "failover",
    setFallbackModel: unsupported,
    fallbackModel: () => undefined,
    // $1 per million of every kind of token, so a price is easy to check.
    price: (_provider, _model, tokens) =>
      (tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite) / 1_000_000,
    call(request) {
      const answer = reply(request);
      const usage = {
        ...emptyUsage(),
        input: 1000,
        output: 100,
        cost: { ...emptyUsage().cost, total: 0.01 },
      };
      const result = Promise.resolve({ ...answer, usage });
      return { events: (async function* () {})(), result: () => result, account: () => account };
    },
  };
}

const plural = EVAL_TASKS.find((task) => task.id === "fix-plural");
if (plural === undefined) throw new Error("fix-plural is missing");
const FIXED = [
  '/** "1 file", "2 files", "0 files". */',
  "export function plural(count: number, one: string, other: string): string {",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixed file's source, held as text.
  "  return `${count} ${count === 1 ? one : other}`;",
  "}",
  "",
].join("\n");

/** Solves fix-plural when `solves`, else answers without changing anything: read, write, answer. */
function agent(solves: boolean) {
  return (request: CallRequest): AssistantMessage => {
    const results = request.context.messages.filter((message) => message.role === "toolResult").length;
    if (results === 0) return scriptedAnswer(toolCallBlock("read", { path: "src/plural.ts" }));
    if (results === 1 && solves)
      return scriptedAnswer(toolCallBlock("write", { path: "src/plural.ts", content: FIXED }));
    return scriptedAnswer(textBlock(solves ? "Fixed: 0 is plural now." : "It looks right to me."));
  };
}

const root = await mkdtemp(join(tmpdir(), "vidar-eval-runner-"));
afterAll(() => rm(root, { recursive: true, force: true }));

describe("eval runner", () => {
  test("runs a task on each variant, checks it, and compares them side by side", async () => {
    const solving = fakeLlm(agent(true));
    const idle = fakeLlm(agent(false));
    // Two variants on two models: the fake answers per model, as two settings of a real one would differ.
    const llm: Llm = Object.create(solving);
    llm.call = (request) => (request.model === "faux/a" ? solving : idle).call(request);
    const seen: string[] = [];
    const results = await runEval(
      llm,
      [plural],
      [
        { name: "A", model: "faux/a" },
        { name: "B", model: "faux/b" },
      ],
      { root, onResult: (result) => seen.push(`${result.variant}:${result.pass}`) },
    );
    expect(seen).toEqual(["A:true", "B:false"]);
    const [a, b] = results;
    expect(a).toMatchObject({
      task: "fix-plural",
      kind: "fix",
      pass: true,
      ended: "idle",
      modelCalls: 3,
      toolCalls: 2,
    });
    expect(a?.tokens).toEqual({ input: 3000, output: 300, cacheRead: 0, cacheWrite: 0 });
    expect(a?.costUsd).toBeCloseTo(0.03);
    expect(a?.timing.model.calls).toBe(3);
    expect(a?.timing.byTool.map((tool) => tool.name).sort()).toEqual(["read", "write"]);
    expect(b).toMatchObject({ pass: false, ended: "idle", modelCalls: 2, toolCalls: 1 });
    expect(totalsOf(results, "A")).toMatchObject({ runs: 1, passes: 1, modelCalls: 3, tokens: 3300 });

    const table = evalTable(results);
    expect(table).toContain("| Task | A | B |");
    expect(table).toMatch(
      /\| fix-plural \(fix\) \| pass · 3 calls · 3300 · \$0\.030 · [\d.]+s \| FAIL · 2 calls/,
    );
    expect(table).toContain("B against A: passed -1, calls -33%, tokens -33%, cost -33%");
    expect(table).toContain("Failures:\n- fix-plural · B #1 (idle):");
  });

  test("a turn that never ends is stopped and fails", async () => {
    // Reads forever: every answer asks for one more read.
    const llm = fakeLlm(() => scriptedAnswer(toolCallBlock("glob", { pattern: "*.ts" })));
    const [result] = await runEval(llm, [plural], [{ name: "A", model: "faux/a" }], { root, timeoutMs: 300 });
    expect(result).toMatchObject({ pass: false, ended: "timeout", detail: "timeout" });
  });

  test("an estimate measures the first request without calling a model, then prices it", async () => {
    let calls = 0;
    const llm = fakeLlm(() => {
      calls++;
      return scriptedAnswer("never");
    });
    const tokens = await firstRequestTokens(llm, plural, { name: "A", model: "faux/a" });
    expect(calls).toBe(0);
    // The system prompt and the core tools' schemas are several thousand tokens.
    expect(tokens).toBeGreaterThan(2_000);
    const estimate = estimateCost(llm, "faux/a", tokens, 10);
    const { callsPerTask: n, growthPerCall: g, outputPerCall: o } = ESTIMATE;
    let reads = 0;
    for (let call = 1; call < n; call++) reads += tokens + call * g;
    const perRun = (n * 200 + n * o + reads + tokens + n * g) / 1_000_000;
    expect(estimate?.perRun).toBeCloseTo(perRun);
    expect(estimate?.total).toBeCloseTo(perRun * 10);
  });
});
