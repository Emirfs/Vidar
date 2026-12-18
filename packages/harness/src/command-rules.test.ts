import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunHandle } from "@vidar/engines";
import type { Account, AssistantMessage, Llm } from "@vidar/llm";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import type { ApprovalMode, RunEvent } from "@vidar/protocol";
import { currentShell } from "./command-check.ts";
import { applyDecision, type CommandRule, decideCommand, setCommandRules } from "./command-rules.ts";
import { createVidarEngine } from "./engine.ts";
import { NO_GATES } from "./gates.ts";

const CWD = process.platform === "win32" ? "C:\\work\\app" : "/work/app";
const OTHER = process.platform === "win32" ? "C:\\work\\other" : "/work/other";

describe("decideCommand", () => {
  test("deny beats ask beats allow, and a deny rule finds its words anywhere", () => {
    const rules: CommandRule[] = [
      { pattern: "git push *", effect: "allow" },
      { pattern: "git push *", effect: "deny" },
    ];
    expect(decideCommand("git push origin main", "sh", rules, CWD).verdict).toBe("deny");
    expect(decideCommand("git status; git push", "sh", rules, CWD).verdict).toBe("deny");
    expect(decideCommand(`bash -c "git push --tags"`, "sh", rules, CWD).verdict).toBe("deny");
    expect(decideCommand("echo $(git push)", "sh", rules, CWD).verdict).toBe("deny");
    expect(decideCommand("git pushx", "sh", rules, CWD).verdict).not.toBe("deny");
    const asking: CommandRule[] = [
      { pattern: "npm test", effect: "allow" },
      { pattern: "npm *", effect: "ask" },
    ];
    expect(decideCommand("npm test", "sh", asking, CWD).verdict).toBe("ask");
  });

  test("allow needs every part covered: by a rule or by only reading", () => {
    const rules: CommandRule[] = [{ pattern: "bun test *", effect: "allow" }];
    expect(decideCommand("bun test packages/harness", "powershell", rules, CWD)).toMatchObject({
      verdict: "allow",
      rule: "bun test *",
    });
    expect(decideCommand("bun test", "powershell", rules, CWD).verdict).toBe("allow");
    expect(decideCommand("git status; bun test x", "powershell", rules, CWD).verdict).toBe("allow");
    expect(decideCommand("bun test x; npm publish", "powershell", rules, CWD).verdict).toBe("risky");
    expect(decideCommand("bun test x; npm install", "powershell", rules, CWD).verdict).toBe("unknown");
    // An allow never applies to a command the parser does not follow.
    expect(decideCommand("bun test $(rm x)", "sh", rules, CWD).verdict).toBe("unknown");
  });

  test("the owner's allow is the one thing that lets a risky command run unasked", () => {
    expect(decideCommand("git push --force", "sh", [], CWD).verdict).toBe("risky");
    const rules: CommandRule[] = [{ pattern: "git push --force *", effect: "allow" }];
    expect(decideCommand("git push --force", "sh", rules, CWD).verdict).toBe("allow");
  });

  test("a folder rule applies in that folder and below it only", () => {
    const rules: CommandRule[] = [{ pattern: "make", effect: "deny", folder: CWD }];
    expect(decideCommand("make", "sh", rules, CWD).verdict).toBe("deny");
    expect(decideCommand("make", "sh", rules, join(CWD, "src")).verdict).toBe("deny");
    expect(decideCommand("make", "sh", rules, OTHER).verdict).toBe("unknown");
    expect(decideCommand("make", "sh", rules, `${CWD}2`).verdict).toBe("unknown");
  });

  test("without rules: read, risky and unknown come from the classifier", () => {
    expect(decideCommand("git log -3", "sh", [], CWD).verdict).toBe("read");
    expect(decideCommand("rm -rf /", "sh", [], CWD).verdict).toBe("risky");
    expect(decideCommand("npm install", "sh", [], CWD).verdict).toBe("unknown");
  });
});

describe("applyDecision", () => {
  const prepared = { summary: "cmd", unasked: true, run: async () => ({ ok: true, output: "" }) };
  test("each verdict shapes the call", () => {
    expect(applyDecision(prepared, { verdict: "read", reason: "r" })).toMatchObject({ tier: "read" });
    const asked = applyDecision(prepared, { verdict: "risky", reason: "Risky: x" });
    expect(asked).toMatchObject({
      alwaysAsk: true,
      summary: "cmd\n\nAsks in every approval mode. Risky: x.",
    });
    expect(asked.unasked).toBeUndefined();
    expect(applyDecision(prepared, { verdict: "deny", reason: "no" }).refusal).toContain("did not run");
    expect(applyDecision({ ...prepared, unasked: false }, { verdict: "allow", reason: "a" }).unasked).toBe(
      true,
    );
    expect(applyDecision(prepared, { verdict: "unknown", reason: "u" }).permission).toEqual({
      verdict: "unknown",
      reason: "u",
    });
  });
});

const account: Account = {
  id: "acc-1",
  provider: "faux",
  label: "Key",
  kind: "api_key",
  order: 0,
  createdAt: "2026-12-18T00:00:00.000Z",
};

function fakeLlm(steps: AssistantMessage[]): Llm {
  const unsupported = (): never => {
    throw new Error("not used");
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
    price: () => undefined,
    call() {
      const step = steps.shift();
      const result = step ? Promise.resolve(step) : Promise.reject(new Error("no scripted response left"));
      return { events: (async function* () {})(), result: () => result, account: () => account };
    },
  } as unknown as Llm;
}

const handles: RunHandle[] = [];
let folder: string | undefined;
const folders: string[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.stop();
  setCommandRules(() => []);
  for (const made of folders.splice(0)) await rm(made, { recursive: true, force: true });
  folder = undefined;
});

/** One shell call in a run with `approvals`; resolves with the run's events once it is idle or waiting. */
async function oneCommand(command: string, approvals: ApprovalMode): Promise<RunEvent[]> {
  folder = await realpath(await mkdtemp(join(tmpdir(), "vidar-rules-")));
  folders.push(folder);
  const events: RunEvent[] = [];
  const { promise, resolve } = Promise.withResolvers<void>();
  const llm = fakeLlm([
    scriptedAnswer(toolCallBlock("shell", { command }, { id: "s1" })),
    scriptedAnswer("Done."),
  ]);
  const handle = createVidarEngine(llm, () => ({ gates: () => NO_GATES, controls: { approvals } })).start(
    { runId: "run-rules", cwd: folder, prompt: "Go", model: "faux/faux-1" },
    {
      emit(event) {
        events.push(event);
        if (event.kind === "status" && (event.status === "idle" || event.status === "waiting")) resolve();
      },
      raw() {},
    },
  );
  handles.push(handle);
  await promise;
  return events;
}

describe("the engine applies the decision", () => {
  test("a read-only command runs unasked in always-ask and records why", async () => {
    const events = await oneCommand("echo hello", "always-ask");
    expect(events.some((event) => event.kind === "approval")).toBe(false);
    const result = events.find((event) => event.kind === "tool_result");
    expect(result).toMatchObject({ ok: true, permission: { verdict: "read" } });
  }, 20_000);

  test("a read-only command runs unasked in write mode; one that is not still asks there", async () => {
    const read = await oneCommand("git status", "write");
    expect(read.some((event) => event.kind === "approval")).toBe(false);
    expect(read.find((event) => event.kind === "tool_result")).toMatchObject({
      permission: { verdict: "read" },
    });
    const write = await oneCommand("node -e 1", "write");
    expect(write.find((event) => event.kind === "approval")).toMatchObject({
      approvalId: "s1",
      tool: "shell",
    });
  }, 20_000);

  for (const mode of ["always-ask", "write", "plan", "yolo"] as const)
    test(`a deny rule refuses in ${mode} mode, before anything is asked or run`, async () => {
      setCommandRules(() => [{ pattern: "node *", effect: "deny" }]);
      const events = await oneCommand("node -e \"require('fs').writeFileSync('ran.txt', '1')\"", mode);
      expect(events.some((event) => event.kind === "approval")).toBe(false);
      expect(events.find((event) => event.kind === "tool_result")).toMatchObject({
        ok: false,
        permission: { verdict: "deny", rule: "node *" },
      });
      expect(existsSync(join(folder as string, "ran.txt"))).toBe(false);
    }, 20_000);

  test("when deciding fails, the command asks as it did before rules existed", async () => {
    setCommandRules(() => {
      throw new Error("the rules could not be read");
    });
    // Read-only, so it would run unasked in write mode; with the decision broken it waits for the owner.
    const events = await oneCommand("git status", "write");
    expect(events.find((event) => event.kind === "approval")).toMatchObject({
      approvalId: "s1",
      tool: "shell",
    });
    expect(events.some((event) => event.kind === "tool_result")).toBe(false);
  }, 20_000);

  test("a deny rule refuses in YOLO without running anything", async () => {
    setCommandRules(() => [{ pattern: "echo *", effect: "deny" }]);
    const events = await oneCommand("echo hello", "yolo");
    expect(events.some((event) => event.kind === "approval")).toBe(false);
    const result = events.find((event) => event.kind === "tool_result");
    expect(result).toMatchObject({ ok: false, permission: { verdict: "deny", rule: "echo *" } });
    expect(result?.kind === "tool_result" && result.output).toContain("Your rule denies `echo *`");
  }, 20_000);

  test("a risky command waits for the owner in YOLO", async () => {
    const command =
      currentShell() === "powershell" ? "Remove-Item -Recurse -Force C:\\nowhere-x" : "rm -rf /nowhere-x";
    const events = await oneCommand(command, "yolo");
    const approval = events.find((event) => event.kind === "approval");
    expect(approval?.kind === "approval" && approval.summary).toContain(
      "Asks in every approval mode. Risky:",
    );
  }, 20_000);
});
