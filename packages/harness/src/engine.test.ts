import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunHandle } from "@cockpit/engines";
import type { Account, CallRequest, Llm } from "@cockpit/llm";
import type { RunEvent } from "@cockpit/protocol";
import {
  type AssistantMessage,
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
  type Message,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { createCockpitEngine, MAX_CALLS_PER_TURN } from "./engine.ts";

type Step = AssistantMessage | ((request: CallRequest) => AssistantMessage | Promise<AssistantMessage>);

const apiAccount: Account = {
  id: "acc-1",
  provider: "faux",
  label: "Work key",
  kind: "api_key",
  order: 0,
  createdAt: "2026-11-20T00:00:00.000Z",
};

/** An `Llm` whose `call()` replays scripted assistant messages and records each request. */
function fakeLlm(steps: Step[], account: () => Account = () => apiAccount) {
  const requests: CallRequest[] = [];
  const unsupported = (): never => {
    throw new Error("not used by the harness");
  };
  const llm: Llm = {
    providers: () => [],
    accounts: () => [account()],
    models: async () => [],
    addApiKey: unsupported,
    addLocal: unsupported,
    login: unsupported,
    remove: unsupported,
    reorder: unsupported,
    setRotation: unsupported,
    rotation: () => "failover",
    price: () => undefined,
    call(request) {
      requests.push(request);
      const step = steps.shift();
      const result = (async () => {
        if (step === undefined) throw new Error("no scripted response left");
        return typeof step === "function" ? await step(request) : step;
      })();
      return { events: (async function* () {})(), result: () => result, account };
    },
  };
  return { llm, requests };
}

function recorder() {
  const events: RunEvent[] = [];
  const waiters: { match: (event: RunEvent) => boolean; resolve: (event: RunEvent) => void }[] = [];
  return {
    events,
    sink: {
      emit(event: RunEvent) {
        events.push(event);
        for (const waiter of [...waiters]) {
          if (waiter.match(event)) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(event);
          }
        }
      },
      raw() {},
    },
    /** The next matching event, or an already recorded one after `from` events. */
    next(match: (event: RunEvent) => boolean, from = events.length): Promise<RunEvent> {
      const seen = events.slice(from).find(match);
      if (seen !== undefined) return Promise.resolve(seen);
      const { promise, resolve } = Promise.withResolvers<RunEvent>();
      waiters.push({ match, resolve });
      return promise;
    },
  };
}

const isStatus = (status: string) => (event: RunEvent) => event.kind === "status" && event.status === status;
const isKind = (kind: RunEvent["kind"]) => (event: RunEvent) => event.kind === kind;
const statuses = (events: RunEvent[]) =>
  events.flatMap((event) => (event.kind === "status" ? [event.status] : []));

function lastToolResult(messages: Message[]): ToolResultMessage {
  const result = messages.findLast((message): message is ToolResultMessage => message.role === "toolResult");
  if (result === undefined) throw new Error("no tool result in the context");
  return result;
}

const resultText = (message: ToolResultMessage) =>
  message.content.map((block) => (block.type === "text" ? block.text : "")).join("");

let project: string;
let outside: string;
const handles: RunHandle[] = [];

async function setup(): Promise<void> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "cockpit-harness-")));
  project = join(base, "project");
  outside = join(base, "outside");
  await mkdir(project);
  await mkdir(outside);
  await writeFile(join(project, "note.txt"), "alpha\nbeta\ngamma\n");
  await writeFile(join(outside, "secret.txt"), "do not read\n");
}

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.stop();
  await rm(join(project, ".."), { recursive: true, force: true });
});

function startRun(steps: Step[], options: { account?: () => Account; model?: string | null } = {}) {
  const { llm, requests } = fakeLlm(steps, options.account);
  const rec = recorder();
  const model = options.model === null ? undefined : (options.model ?? "faux/faux-1");
  const handle = createCockpitEngine(llm).start(
    { runId: "run-1", cwd: project, prompt: "Change beta", ...(model === undefined ? {} : { model }) },
    rec.sink,
  );
  handles.push(handle);
  return { handle, rec, requests };
}

describe("cockpit engine", () => {
  test("read → edit → answer: the file changes only after approval", async () => {
    await setup();
    const { handle, rec, requests } = startRun([
      fauxAssistantMessage([
        fauxText("Reading it."),
        fauxToolCall("read", { path: "note.txt" }, { id: "c1" }),
      ]),
      fauxAssistantMessage(
        fauxToolCall("edit", { path: "note.txt", old_text: "beta", new_text: "BETA" }, { id: "c2" }),
      ),
      fauxAssistantMessage("Changed beta to BETA."),
    ]);

    const approval = await rec.next(isKind("approval"));
    expect(approval).toMatchObject({ approvalId: "c2", tool: "edit", summary: "note.txt (-1 +1 lines)" });
    expect(await readFile(join(project, "note.txt"), "utf8")).toBe("alpha\nbeta\ngamma\n");
    // The read result the model got is numbered.
    expect(resultText(lastToolResult(requests[1]?.context.messages ?? []))).toBe(
      "1\talpha\n2\tbeta\n3\tgamma",
    );

    handle.answer("c2", { allow: true });
    await rec.next(isStatus("idle"));
    expect(await readFile(join(project, "note.txt"), "utf8")).toBe("alpha\nBETA\ngamma\n");
    expect(statuses(rec.events)).toEqual(["starting", "working", "waiting", "working", "idle"]);
    expect(rec.events.map((event) => event.kind)).toEqual([
      "status",
      "status",
      "model",
      "message",
      "tool_call",
      "tool_result",
      "tool_call",
      "status",
      "approval",
      "approval_resolved",
      "status",
      "tool_result",
      "message",
      "status",
    ]);
    expect(rec.events.at(-2)).toEqual({ kind: "message", role: "assistant", text: "Changed beta to BETA." });
    expect(rec.events.some((event) => event.kind === "message" && event.role === "user")).toBe(false);
    expect(
      requests.every((request) => request.sessionId === "run-1" && request.model === "faux/faux-1"),
    ).toBe(true);
  });

  test("deny leaves the file untouched and the model sees the user's reason", async () => {
    await setup();
    const { handle, rec, requests } = startRun([
      fauxAssistantMessage(fauxToolCall("write", { path: "note.txt", content: "gone\n" }, { id: "w1" })),
      fauxAssistantMessage("Understood, leaving it."),
    ]);
    await rec.next(isKind("approval"));
    handle.answer("w1", { allow: false, message: "Keep the file as it is" });
    await rec.next(isStatus("idle"));

    expect(await readFile(join(project, "note.txt"), "utf8")).toBe("alpha\nbeta\ngamma\n");
    expect(rec.events).toContainEqual({ kind: "approval_resolved", approvalId: "w1", allowed: false });
    const denial = lastToolResult(requests[1]?.context.messages ?? []);
    expect(denial.isError).toBe(true);
    expect(resultText(denial)).toContain("Keep the file as it is");
  });

  test("edit with zero or two matches is a tool error, without asking for approval", async () => {
    await setup();
    await writeFile(join(project, "twice.txt"), "same\nsame\n");
    const { rec, requests } = startRun([
      fauxAssistantMessage([
        fauxToolCall("edit", { path: "note.txt", old_text: "delta", new_text: "x" }, { id: "e0" }),
        fauxToolCall("edit", { path: "twice.txt", old_text: "same", new_text: "x" }, { id: "e2" }),
      ]),
      fauxAssistantMessage("I will read the files first."),
    ]);
    await rec.next(isStatus("idle"));

    expect(rec.events.some(isKind("approval"))).toBe(false);
    const results = (requests[1]?.context.messages ?? []).filter(
      (message): message is ToolResultMessage => message.role === "toolResult",
    );
    expect(results.map((result) => result.isError)).toEqual([true, true]);
    expect(resultText(results[0] as ToolResultMessage)).toContain("old_text was not found in note.txt");
    expect(resultText(results[1] as ToolResultMessage)).toContain("matches 2 places");
    expect(await readFile(join(project, "twice.txt"), "utf8")).toBe("same\nsame\n");
  });

  test("paths that escape the project are refused, including through a junction", async () => {
    await setup();
    await symlink(outside, join(project, "link"), "junction");
    const { rec, requests } = startRun([
      fauxAssistantMessage([
        fauxToolCall("read", { path: "../outside/secret.txt" }, { id: "p1" }),
        fauxToolCall("read", { path: join(outside, "secret.txt") }, { id: "p2" }),
        fauxToolCall("read", { path: "link/secret.txt" }, { id: "p3" }),
        fauxToolCall("write", { path: "../outside/new.txt", content: "x" }, { id: "p4" }),
      ]),
      fauxAssistantMessage("Those are outside the project."),
    ]);
    await rec.next(isStatus("idle"));

    const results = (requests[1]?.context.messages ?? []).filter(
      (message): message is ToolResultMessage => message.role === "toolResult",
    );
    expect(results).toHaveLength(4);
    for (const result of results) {
      expect(result.isError).toBe(true);
      expect(resultText(result)).toMatch(/outside the project/);
      expect(resultText(result)).not.toContain("do not read");
    }
    expect(rec.events.some(isKind("approval"))).toBe(false);
    expect(await Bun.file(join(outside, "new.txt")).exists()).toBe(false);
  });

  test("a follow-up continues the same conversation", async () => {
    await setup();
    const { handle, rec, requests } = startRun([
      fauxAssistantMessage("First answer."),
      fauxAssistantMessage("Second answer."),
    ]);
    await rec.next(isStatus("idle"));
    const mark = rec.events.length;
    handle.send("And now?");
    await rec.next(isStatus("idle"), mark);

    const roles = requests[1]?.context.messages.map((message) => message.role);
    expect(roles).toEqual(["user", "assistant", "user"]);
    expect(requests[1]?.context.messages[2]).toMatchObject({ role: "user", content: "And now?" });
    expect(statuses(rec.events)).toEqual(["starting", "working", "idle", "working", "idle"]);

    await handle.stop();
    expect(statuses(rec.events).at(-1)).toBe("done");
  });

  test("stop during a pending approval ends cancelled and denies the approval", async () => {
    await setup();
    const { handle, rec } = startRun([
      fauxAssistantMessage(fauxToolCall("write", { path: "new.txt", content: "x" }, { id: "w1" })),
    ]);
    await rec.next(isKind("approval"));
    await handle.stop();

    expect(rec.events).toContainEqual({ kind: "approval_resolved", approvalId: "w1", allowed: false });
    expect(statuses(rec.events)).toEqual(["starting", "working", "waiting", "cancelled"]);
    expect(await Bun.file(join(project, "new.txt")).exists()).toBe(false);
  });

  test("stop during a long shell command ends cancelled and leaves no process behind", async () => {
    await setup();
    const marker = `cockpit-test-${crypto.randomUUID()}`;
    const script = "require('fs').writeFileSync('started.txt', '1'); setTimeout(() => {}, 60000)";
    const command = `& '${process.execPath}' -e "${script}" ${marker}`;
    const { handle, rec } = startRun([
      fauxAssistantMessage(
        fauxToolCall(
          "shell",
          { command: process.platform === "win32" ? command : command.slice(2) },
          { id: "s1" },
        ),
      ),
    ]);
    await rec.next(isKind("approval"));
    handle.answer("s1", { allow: true });
    const started = join(project, "started.txt");
    for (let tries = 0; !(await Bun.file(started).exists()); tries++) {
      if (tries > 200) throw new Error("the shell command never started");
      // Polls a real child process started by PowerShell/sh; nothing in-process signals its start.
      await Bun.sleep(50);
    }
    expect(await processesWithMarker(marker)).toBeGreaterThan(0);

    const stopping = Date.now();
    await handle.stop();
    expect(Date.now() - stopping).toBeLessThan(10_000);
    expect(statuses(rec.events).at(-1)).toBe("cancelled");
    expect(await processesWithMarker(marker)).toBe(0);
  }, 30_000);

  test("a missing model fails the run with a clear message", async () => {
    await setup();
    const { rec } = startRun([], { model: null });
    expect(rec.events).toEqual([
      { kind: "status", status: "starting" },
      { kind: "error", message: expect.stringContaining("needs a model") },
      { kind: "status", status: "failed", detail: expect.stringContaining("needs a model") },
    ]);
  });

  test("a failed model call reports an error and leaves the run ready for a retry", async () => {
    await setup();
    const { handle, rec } = startRun([
      fauxAssistantMessage([], { stopReason: "error", errorMessage: "Every account is limited" }),
      fauxAssistantMessage("Back again."),
    ]);
    await rec.next(isStatus("idle"));
    expect(rec.events).toContainEqual({ kind: "error", message: "Every account is limited" });
    const mark = rec.events.length;
    handle.send("Try again");
    await rec.next(isStatus("idle"), mark);
    expect(rec.events.at(-2)).toEqual({ kind: "message", role: "assistant", text: "Back again." });
  });

  test(`a turn stops after ${MAX_CALLS_PER_TURN} model calls`, async () => {
    await setup();
    const steps: Step[] = Array.from({ length: MAX_CALLS_PER_TURN + 5 }, () =>
      fauxAssistantMessage(fauxToolCall("list", {})),
    );
    const { rec, requests } = startRun(steps);
    await rec.next(isStatus("idle"));
    expect(requests).toHaveLength(MAX_CALLS_PER_TURN);
    expect(rec.events.findLast(isKind("error"))).toMatchObject({
      message: expect.stringContaining(`${MAX_CALLS_PER_TURN} model calls`),
    });
  });

  test("an account switch shows in the model event; subscription cost is an estimate", async () => {
    await setup();
    const personal: Account = { ...apiAccount, id: "acc-2", label: "Personal Max", kind: "oauth", order: 1 };
    let current = apiAccount;
    const withUsage = (message: AssistantMessage): AssistantMessage => ({
      ...message,
      usage: {
        input: 100,
        output: 20,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 120,
        cost: { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 },
      },
    });
    const { rec } = startRun(
      [
        (request) => {
          request.onSwitch?.(apiAccount, personal, "rate limit");
          current = personal;
          return withUsage(fauxAssistantMessage("Hello."));
        },
      ],
      { account: () => current },
    );
    await rec.next(isStatus("idle"));
    const model = rec.events.find(isKind("model"));
    expect(model).toMatchObject({ model: "faux-1", provider: "faux" });
    expect(model?.kind === "model" ? model.reason : "").toContain('switched to "Personal Max"');
    expect(rec.events.find(isKind("usage"))).toMatchObject({
      inputTokens: 100,
      outputTokens: 20,
      costUsd: 0.003,
      costIsEstimate: true,
    });
  });
});

/** Live processes whose command line contains `marker` (the query itself must not match). */
async function processesWithMarker(marker: string): Promise<number> {
  const [head, tail] = [marker.slice(0, 6), marker.slice(6)];
  const argv =
    process.platform === "win32"
      ? [
          "powershell.exe",
          "-NoProfile",
          "-Command",
          `$m = '${head}' + '${tail}'; @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*$m*" }).Count`,
        ]
      : ["sh", "-c", `ps -eo args | grep -c "[${head[0]}]${head.slice(1)}${tail}"`];
  const proc = Bun.spawn(argv, { stdout: "pipe", stderr: "ignore", windowsHide: true });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return Number.parseInt(out.trim(), 10) || 0;
}
