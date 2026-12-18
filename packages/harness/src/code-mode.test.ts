import { afterEach, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunHandle } from "@vidar/engines";
import type { Account, AssistantMessage, CallRequest, Llm, ToolResultMessage } from "@vidar/llm";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import type { ApprovalMode, RunEvent } from "@vidar/protocol";
import { runScript, type ScriptHost } from "./code-mode.ts";
import { createVidarEngine } from "./engine.ts";
import { NO_GATES } from "./gates.ts";
import type { ToolOutcome } from "./tools.ts";

/** A host that answers each call with `answer` and records it. */
function host(answer: (name: string, args: Record<string, unknown>) => ToolOutcome | Promise<ToolOutcome>) {
  const calls: { id: string; name: string; args: Record<string, unknown> }[] = [];
  const value: ScriptHost = {
    async call(id, name, args) {
      calls.push({ id, name, args });
      return answer(name, args);
    },
  };
  return { host: value, calls };
}

const run = (code: string, scriptHost: ScriptHost, extra: Partial<Parameters<typeof runScript>[1]> = {}) =>
  runScript(code, { host: scriptHost, callId: "c1", signal: new AbortController().signal, ...extra });

test("only what the program prints or returns comes back; the calls' results stay in it", async () => {
  const { host: files, calls } = host((_, args) => ({
    ok: true,
    output: `line one\n${String(args.path)} secret body`,
  }));
  const outcome = await run(
    `const sizes = [];
     for (const path of ["a.txt", "b.txt"]) sizes.push((await tools.read({ path })).length);
     print("total", sizes.reduce((a, b) => a + b, 0));
     return { files: sizes.length };`,
    files,
  );
  expect(outcome.ok).toBe(true);
  expect(outcome.output).toBe('total 52\n{\n  "files": 2\n}');
  expect(outcome.output).not.toContain("secret body");
  expect(calls.map((call) => [call.id, call.name, call.args])).toEqual([
    ["c1.1", "read", { path: "a.txt" }],
    ["c1.2", "read", { path: "b.txt" }],
  ]);
});

test("a failed call throws in the program, and an uncaught error fails the result", async () => {
  const { host: denying } = host(() => ({ ok: false, output: "The user denied this action." }));
  const caught = await run(
    `try { await tools.write({ path: "x", content: "y" }); } catch (e) { print("caught:", e.message); }`,
    denying,
  );
  expect(caught).toEqual({ ok: true, output: "caught: The user denied this action." });
  const failed = await run(`print("before"); await tools.write({});`, denying);
  expect(failed.ok).toBe(false);
  expect(failed.output).toBe("before\n[The program failed: Error: The user denied this action.]");
});

test("the program reaches nothing of Bun, Node or the service but its tools", async () => {
  const { host: none, calls } = host(() => ({ ok: true, output: "" }));
  const outcome = await run(
    `const probes = {
       bun: typeof Bun, process: typeof process, require: typeof require, fetch: typeof fetch,
       setTimeout: typeof setTimeout,
       viaThis: (function () { return typeof this?.constructor?.constructor("return this")().Bun; })(),
       viaFunction: typeof Function("return this")().process,
       viaTools: typeof tools.read.constructor("return this")().Bun,
       viaPrint: typeof print.constructor("return this")().process,
     };
     let imported = "no";
     try { await import("node:fs"); imported = "yes"; } catch { imported = "refused"; }
     print(JSON.stringify({ ...probes, imported }));`,
    none,
  );
  expect(JSON.parse(outcome.output)).toEqual({
    bun: "undefined",
    process: "undefined",
    require: "undefined",
    fetch: "undefined",
    setTimeout: "undefined",
    viaThis: "undefined",
    viaFunction: "undefined",
    viaTools: "undefined",
    viaPrint: "undefined",
    imported: "refused",
  });
  expect(calls).toEqual([]);
});

test("limits: tool calls, the program's own time (not its calls'), and what it prints", async () => {
  const { host: quick } = host(() => ({ ok: true, output: "ok" }));
  const counted = await run(
    `let refused = 0;
     for (let i = 0; i < 5; i++) { try { await tools.read({ path: "a" }); } catch { refused++; } }
     print("refused", refused);`,
    quick,
    { maxCalls: 3 },
  );
  expect(counted.output).toBe("refused 2");

  const spinning = await run(`print("start"); while (true) {}`, quick, { ownMs: 300 });
  expect(spinning).toEqual({
    ok: false,
    output: "start\n[Stopped: the program ran for 0.3 s of its own time]",
  });

  // A call that takes longer than the program's own limit does not count against it.
  const { host: slow } = host(async () => {
    await Bun.sleep(400);
    return { ok: true, output: "slow ok" };
  });
  expect(await run(`print(await tools.shell({ command: "x" }));`, slow, { ownMs: 200 })).toEqual({
    ok: true,
    output: "slow ok",
  });

  const chatty = await run(`for (;;) print("x".repeat(100));`, quick, { maxOutputChars: 1_000 });
  expect(chatty.ok).toBe(false);
  expect(chatty.output).toEndWith("[Stopped: the program printed more than 1000 characters]");
});

test("a stop or a steer ends the program with what it printed so far", async () => {
  const { host: waiting } = host(() => new Promise<ToolOutcome>(() => {}));
  const steer = new AbortController();
  const running = run(`print("half"); await tools.shell({ command: "x" }); print("never");`, waiting, {
    steered: steer.signal,
  });
  await Bun.sleep(100);
  steer.abort();
  expect(await running).toEqual({
    ok: false,
    output: "half\n[Stopped because the user sent a message; the output so far is above]",
  });

  // Stop ends a program that never awaits as well: its thread is terminated.
  const stop = new AbortController();
  const spinning = runScript(`print("spin"); while (true) {}`, {
    host: waiting,
    callId: "c2",
    signal: stop.signal,
    ownMs: 60_000,
  });
  await Bun.sleep(100);
  stop.abort();
  expect(await spinning).toEqual({ ok: false, output: "spin\n[Stopped by the user]" });
});

test("tools a program may not call are refused", async () => {
  const { host: none, calls } = host(() => ({ ok: true, output: "" }));
  const outcome = await run(
    `for (const name of ["task", "ask", "run_code", "call_tool"]) {
       try { await tools[name]({}); } catch (e) { print(e.message); }
     }`,
    none,
  );
  expect(outcome.output.split("\n")).toEqual([
    "task cannot be called from a program.",
    "ask cannot be called from a program.",
    "run_code cannot be called from a program.",
    "call_tool cannot be called from a program.",
  ]);
  expect(calls).toEqual([]);
});

// Through the real loop.

const account: Account = {
  id: "acc-1",
  provider: "faux",
  label: "Key",
  kind: "api_key",
  order: 0,
  createdAt: "2026-12-18T00:00:00.000Z",
};

function fakeLlm(steps: AssistantMessage[]) {
  const requests: CallRequest[] = [];
  const unsupported = (): never => {
    throw new Error("not used");
  };
  const llm: Llm = {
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
    price: () => undefined,
    call(request) {
      requests.push(request);
      const step = steps.shift();
      const result = step ? Promise.resolve(step) : Promise.reject(new Error("no scripted response left"));
      return { events: (async function* () {})(), result: () => result, account: () => account };
    },
  };
  return { llm, requests };
}

let folder: string;
const handles: RunHandle[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.stop();
  if (folder) await rm(folder, { recursive: true, force: true });
});

async function start(steps: AssistantMessage[], approvals: ApprovalMode) {
  folder = await realpath(await mkdtemp(join(tmpdir(), "vidar-code-")));
  await Bun.write(join(folder, "a.txt"), "alpha\n");
  await Bun.write(join(folder, "b.txt"), "beta\n");
  const { llm, requests } = fakeLlm(steps);
  const events: RunEvent[] = [];
  const waiters: { match: (event: RunEvent) => boolean; resolve: (event: RunEvent) => void }[] = [];
  const handle = createVidarEngine(llm, () => ({ gates: () => NO_GATES, controls: { approvals } })).start(
    { runId: "run-1", cwd: folder, prompt: "Count the lines", model: "faux/faux-1" },
    {
      emit(event) {
        events.push(event);
        for (const waiter of [...waiters])
          if (waiter.match(event)) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(event);
          }
      },
      raw() {},
    },
  );
  handles.push(handle);
  const next = (match: (event: RunEvent) => boolean) => {
    const seen = events.find(match);
    if (seen) return Promise.resolve(seen);
    const { promise, resolve } = Promise.withResolvers<RunEvent>();
    waiters.push({ match, resolve });
    return promise;
  };
  return { handle, events, requests, next };
}

const idle = (event: RunEvent) => event.kind === "status" && event.status === "idle";
const lastResult = (request: CallRequest | undefined): string => {
  const result = request?.context.messages.findLast(
    (message): message is ToolResultMessage => message.role === "toolResult",
  );
  return result?.content.map((block) => (block.type === "text" ? block.text : "")).join("") ?? "";
};

test("in the loop: reads run unasked, a write waits for the user, and the timeline shows every call", async () => {
  const program = `
    let lines = 0;
    for (const path of ["a.txt", "b.txt"]) lines += (await tools.read({ path })).split("\\n").length;
    try { await tools.write({ path: "count.txt", content: String(lines) }); print("wrote"); }
    catch (e) { print("not written:", e.message); }
    print("lines", lines);`;
  const { handle, events, requests, next } = await start(
    [scriptedAnswer(toolCallBlock("run_code", { code: program }, { id: "r1" })), scriptedAnswer("Done.")],
    "always-ask",
  );
  const approval = await next((event) => event.kind === "approval");
  expect(approval).toMatchObject({ tool: "write", approvalId: "r1.3" });
  handle.answer("r1.3", { allow: false });
  await next(idle);

  expect(await Bun.file(join(folder, "count.txt")).exists()).toBe(false);
  const result = lastResult(requests[1]);
  expect(result).toContain("not written: The user denied this action.");
  expect(result).not.toContain("alpha");
  const calls = events.flatMap((event) => (event.kind === "tool_call" ? [[event.callId, event.name]] : []));
  expect(calls).toEqual([
    ["r1", "run_code"],
    ["r1.1", "read"],
    ["r1.2", "read"],
    ["r1.3", "write"],
  ]);
  // Each of the program's calls gets its result event in the timeline too; the program's own comes last.
  const results = events.flatMap((event) => (event.kind === "tool_result" ? [[event.callId, event.ok]] : []));
  expect(results).toEqual([
    ["r1.1", true],
    ["r1.2", true],
    ["r1.3", false],
    ["r1", true],
  ]);
  // The conversation holds the program and its printed output only, not the reads' results.
  const toolResults = requests[1]?.context.messages.filter((message) => message.role === "toolResult") ?? [];
  expect(toolResults).toHaveLength(1);
});

test("in the loop: plan mode refuses a program's change as it refuses the model's", async () => {
  const program = `try { await tools.write({ path: "x.txt", content: "x" }); } catch (e) { print(e.message); }`;
  const { requests, next, events } = await start(
    [scriptedAnswer(toolCallBlock("run_code", { code: program }, { id: "r1" })), scriptedAnswer("Planned.")],
    "plan",
  );
  await next(idle);
  expect(await Bun.file(join(folder, "x.txt")).exists()).toBe(false);
  expect(lastResult(requests[1])).toContain("plan");
  expect(events.some((event) => event.kind === "approval")).toBe(false);
});
