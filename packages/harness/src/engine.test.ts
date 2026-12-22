import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunHandle } from "@vidar/engines";
import type {
  Account,
  AssistantMessage,
  CallRequest,
  Llm,
  Message,
  ModelSpec,
  ToolResultMessage,
} from "@vidar/llm";
import { anthropicBody, eventsFor, scriptedAnswer, textBlock, toolCallBlock } from "@vidar/llm/testing";
import type { RunEvent } from "@vidar/protocol";
import { SUMMARY_SYSTEM_PROMPT } from "./compaction.ts";
import { type ChatHistoryItem, toldFrom, toModelMessages } from "./conversation.ts";
import { type ShadowRecord, setDecisionLayer } from "./decisions.ts";
import {
  CANCELLED_BY_USER,
  CONTINUE_AFTER_CUT,
  type ConversationChange,
  CUT_CALL,
  createVidarEngine,
  MAX_OUTPUT_CONTINUES,
  PLAN_MODE_REFUSAL,
  SKIPPED_BY_STEER,
  startAgent,
} from "./engine.ts";
import { lineHash, textTag } from "./files/text.ts";
import { type GateSettings, NO_GATES } from "./gates.ts";
import type { JiraAccess } from "./jira.ts";
import type { McpAccess } from "./mcp.ts";
import { STEER_TO_PLAN } from "./plan-reminders.ts";
import type { ToldContext } from "./prompt.ts";
import { REVIEW_INSTRUCTIONS, REVIEW_SIDE_TURN } from "./review.ts";
import { HELPER_BUDGET_SPENT, HELPER_CALLS, HELPERS_AT_ONCE, notAssigned } from "./subagents.ts";
import type { TopicAccess } from "./topic.ts";
import type { AgentProfile, TurnControls } from "./turn.ts";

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
    rename: unsupported,
    setRotation: unsupported,
    rotation: () => "failover",
    setFallbackModel: unsupported,
    fallbackModel: () => undefined,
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

/** The completion review: on its own prompt, or the conversation's request with the review asked for at its end. */
const isReview = (request: CallRequest) =>
  request.context.systemPrompt === REVIEW_INSTRUCTIONS ||
  String(request.context.messages.at(-1)?.content).startsWith(REVIEW_SIDE_TURN);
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
  const base = await realpath(await mkdtemp(join(tmpdir(), "vidar-harness-")));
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

/** Every gate on, as an owner who turned them all on runs. */
const ALL_GATES: GateSettings = { checks: true, readFirst: true, proof: true, review: true };

/** Gates (ADR 0041) are off unless a test asks for them: most scripts here write without reading first. */
function startRun(
  steps: Step[],
  options: {
    account?: () => Account;
    model?: string | null;
    gates?: GateSettings;
    unattended?: boolean;
    controls?: TurnControls;
  } = {},
) {
  const { llm, requests } = fakeLlm(steps, options.account);
  const rec = recorder();
  const model = options.model === null ? undefined : (options.model ?? "faux/faux-1");
  const gates = options.gates ?? NO_GATES;
  const { controls } = options;
  const handle = createVidarEngine(llm, () => ({
    gates: () => gates,
    ...(controls ? { controls } : {}),
  })).start(
    {
      runId: "run-1",
      cwd: project,
      prompt: "Change beta",
      ...(model === undefined ? {} : { model }),
      ...(options.unattended ? { unattended: true } : {}),
    },
    rec.sink,
  );
  handles.push(handle);
  return { handle, rec, requests };
}

describe("Vidar engine", () => {
  test("manual workflows are invisible to the model until invoked, and project instructions win", async () => {
    await setup();
    const dir = join(project, ".vidar", "skills", "grill-me");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "SKILL.md"),
      "---\nname: grill-me\ndisable-model-invocation: true\n---\nAsk for a latency target.",
    );
    const { handle, rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("skill", { name: "grill-me" })),
      scriptedAnswer("Continuing normally."),
      scriptedAnswer("What latency target would work?"),
      scriptedAnswer("Recorded."),
    ]);
    await rec.next(isStatus("idle"));
    expect(requests[0]?.context.systemPrompt).not.toContain("grill-me");
    expect(lastToolResult(requests[1]?.context.messages ?? []).isError).toBe(true);
    let from = rec.events.length;
    await handle.send?.("/grill-me Design offline search");
    await rec.next(isStatus("idle"), from);
    expect(requests[2]?.context.messages.at(-1)?.content).toContain("Ask for a latency target.");
    from = rec.events.length;
    await handle.send?.("Under 250 milliseconds.");
    await rec.next(isStatus("idle"), from);
    expect(requests[3]?.context.messages.at(-1)?.content).toBe("Under 250 milliseconds.");
  });

  test("read → edit → answer: the file changes only after approval", async () => {
    await setup();
    const { handle, rec, requests } = startRun([
      scriptedAnswer([textBlock("Reading it."), toolCallBlock("read", { path: "note.txt" }, { id: "c1" })]),
      scriptedAnswer(
        toolCallBlock(
          "edit",
          {
            path: "note.txt",
            tag: textTag("alpha\nbeta\ngamma\n"),
            ops: [{ op: "replace", start: `2#${lineHash("beta")}`, lines: ["BETA"] }],
          },
          { id: "c2" },
        ),
      ),
      scriptedAnswer("Changed beta to BETA."),
    ]);

    const approval = await rec.next(isKind("approval"));
    expect(approval).toMatchObject({
      approvalId: "c2",
      tool: "edit",
      summary: "note.txt (-1 +1 lines)\n@@ line 2\n-beta\n+BETA",
    });
    expect(await readFile(join(project, "note.txt"), "utf8")).toBe("alpha\nbeta\ngamma\n");
    // The read result the model got is anchored: line number, line hash, text.
    expect(resultText(lastToolResult(requests[1]?.context.messages ?? []))).toBe(
      [
        `[note.txt · 3 lines · tag ${textTag("alpha\nbeta\ngamma\n")}]`,
        `1#${lineHash("alpha")}:alpha`,
        `2#${lineHash("beta")}:beta`,
        `3#${lineHash("gamma")}:gamma`,
      ].join("\n"),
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
      "checkpoint",
      "status",
    ]);
    expect(rec.events.at(-3)).toEqual({ kind: "message", role: "assistant", text: "Changed beta to BETA." });
    expect(rec.events.some((event) => event.kind === "message" && event.role === "user")).toBe(false);
    // Step timing: each tool call that ran says how long it took.
    const results = rec.events.filter((event) => event.kind === "tool_result");
    expect(results.map((event) => typeof event.ms)).toEqual(["number", "number"]);
    expect(
      requests.every((request) => request.sessionId === "run-1" && request.model === "faux/faux-1"),
    ).toBe(true);
  });

  test("read first: a write before any read is refused unasked; after a read of its folder it asks", async () => {
    await setup();
    const { handle, rec, requests } = startRun(
      [
        scriptedAnswer(toolCallBlock("write", { path: "new.txt", content: "x\n" }, { id: "w1" })),
        scriptedAnswer(toolCallBlock("glob", { pattern: "*.txt" }, { id: "g1" })),
        scriptedAnswer(toolCallBlock("write", { path: "new.txt", content: "x\n" }, { id: "w2" })),
        scriptedAnswer("Wrote it."),
      ],
      { gates: ALL_GATES },
    );
    expect(await rec.next(isKind("approval"))).toMatchObject({ approvalId: "w2", tool: "write" });
    const refused = lastToolResult(requests[1]?.context.messages ?? []);
    expect(refused.isError).toBe(true);
    expect(resultText(refused)).toContain("read-first gate");
    handle.answer("w2", { allow: true });
    await rec.next(isStatus("idle"));
    expect(rec.events.filter(isKind("approval"))).toHaveLength(1);
    expect(await readFile(join(project, "new.txt"), "utf8")).toBe("x\n");
  });

  /** Where each call's `tool_call` and `tool_result` sit in the timeline, by call id. */
  const order = (events: RunEvent[]) => {
    const at = (kind: "tool_call" | "tool_result", id: string) =>
      events.findIndex((event) => event.kind === kind && event.callId === id);
    return { called: (id: string) => at("tool_call", id), done: (id: string) => at("tool_result", id) };
  };

  /** Writes an owner's rule into the project's `.vidar/rules`. */
  const ownerRule = async (name: string, front: string, text: string) => {
    await mkdir(join(project, ".vidar", "rules"), { recursive: true });
    await writeFile(join(project, ".vidar", "rules", `${name}.md`), `---\n${front}\n---\n${text}\n`);
  };

  test("the owner's rules refuse a call, make one wait for approval in yolo, and add notes to results", async () => {
    await setup();
    await ownerRule(
      "no-rm",
      'when: before\ntools: [shell]\nmatch: "rm -rf"\naction: deny',
      "Never delete folders.",
    );
    await ownerRule(
      "secrets",
      'when: before\ntools: [write]\nmatch: "secret"\naction: ask',
      "Secrets need a look.",
    );
    await ownerRule("gamma", 'when: after\nmatch: "gamma"', "Remember the gamma rule.");
    const { handle, rec, requests } = startRun(
      [
        scriptedAnswer(toolCallBlock("shell", { command: "rm -rf build" }, { id: "c1" })),
        scriptedAnswer(toolCallBlock("write", { path: "secret.txt", content: "x\n" }, { id: "c2" })),
        scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "c3" })),
        scriptedAnswer("Done."),
      ],
      { controls: { approvals: "yolo" } },
    );
    const approval = await rec.next(isKind("approval"));
    expect(approval).toMatchObject({ approvalId: "c2" });
    expect(approval.kind === "approval" ? approval.summary : "").toContain(
      'The owner\'s rule "secrets" asks about this',
    );
    handle.answer("c2", { allow: true });
    await rec.next(isStatus("idle"));
    expect(resultText(lastToolResult(requests[1]?.context.messages ?? []))).toBe(
      'Refused by the owner\'s rule "no-rm": Never delete folders.',
    );
    expect(resultText(lastToolResult(requests[3]?.context.messages ?? []))).toEndWith(
      '[The owner\'s rule "gamma"]\nRemember the gamma rule.',
    );
  });

  test("a path rule joins the first result that touches its files, and stays after a summary", async () => {
    await setup();
    await ownerRule("txt", 'when: path\npaths: ["*.txt"]', "Text files stay lowercase.");
    const big = {
      input: 100_000,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 100_000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const { rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "r1" })),
      scriptedAnswer(toolCallBlock("read", { path: "note.txt:1-2" }, { id: "r2" }), { usage: big }),
      scriptedAnswer("## Goal\nChange beta."),
      scriptedAnswer("## Goal\nChange beta."),
      scriptedAnswer("Done."),
    ]);
    await rec.next(isStatus("idle"));
    const first = resultText(lastToolResult(requests[1]?.context.messages ?? []));
    expect(first).toContain('[The owner\'s rule "txt"]\nText files stay lowercase.');
    // The second read of the same file does not repeat it.
    expect(resultText(lastToolResult(requests[2]?.context.messages ?? []))).not.toContain("Text files stay");
    // After the summary the rule is still there, in the summary message.
    const summary = String(requests.at(-1)?.context.messages[0]?.content);
    expect(summary).toContain("## Goal\nChange beta.");
    expect(summary).toContain("The owner's rules for files you touched, still in force:");
    expect(summary).toContain("Text files stay lowercase.");
  });

  test("a stream rule stops an answer while it is written, and the model writes it again with the rule", async () => {
    await setup();
    await ownerRule(
      "no-console",
      'when: stream\nmatch: "console\\.log"',
      "Do not leave console.log in code.",
    );
    const { llm, requests } = fakeLlm([
      scriptedAnswer("I will add console.log(x) to debug it."),
      scriptedAnswer("I will use the debugger instead."),
    ]);
    // Stream each answer piece by piece, as a provider does, and end the call when it is stopped.
    const scripted = llm.call.bind(llm);
    llm.call = (request) => {
      const inner = scripted(request);
      const { promise, resolve } = Promise.withResolvers<AssistantMessage>();
      const events = (async function* () {
        const message = await inner.result();
        for (const event of eventsFor(message)) {
          if (request.signal.aborted) return resolve({ ...message, stopReason: "aborted" });
          if (event.type === "text_delta") {
            for (const word of event.delta.split(/(?<= )/)) {
              yield { ...event, delta: word };
              await Bun.sleep(1);
            }
          } else yield event;
        }
        resolve(message);
      })();
      return { events, result: () => promise, account: () => apiAccount };
    };
    const rec = recorder();
    const handle = startAgent(
      llm,
      {
        sessionId: "s-1",
        cwd: project,
        model: "faux/faux-1",
        mode: "run",
        prompt: "Debug it",
        gates: () => NO_GATES,
      },
      rec.sink,
    );
    handles.push(handle);
    await rec.next(isStatus("idle"));
    expect(requests).toHaveLength(2);
    expect(String(requests[1]?.context.messages.at(-1)?.content)).toContain(
      'The owner\'s rule "no-console" stopped your answer while you were writing it.',
    );
    const said = rec.events.flatMap((event) => (event.kind === "message" ? [event.text] : []));
    expect(said).toEqual(["I will use the debugger instead."]);
  });

  test("shadow decisions are recorded beside the work and change nothing the model reads", async () => {
    await setup();
    const lines = Array.from({ length: 1_500 }, (_, i) => `line ${i} of a long file, nothing much in it`);
    await writeFile(join(project, "big.txt"), `${lines.join("\n")}\n`);
    const read = async () => {
      const { rec, requests } = startRun(
        [
          scriptedAnswer(toolCallBlock("read", { path: "big.txt:1-1000" }, { id: "r1" })),
          scriptedAnswer("Read it."),
        ],
        { controls: { approvals: "yolo" } },
      );
      await rec.next(isStatus("idle"));
      return resultText(lastToolResult(requests[1]?.context.messages ?? [])).replace(
        /ctx:[0-9a-f]+/g,
        "ctx:ID",
      );
    };
    const without = await read();
    const records: ShadowRecord[] = [];
    setDecisionLayer(() => ({
      backends: () => [{ name: "decisions:test", decide: async () => ({ answer: "no", probability: 0.9 }) }],
      record: (entry) => records.push(entry),
    }));
    try {
      const withShadow = await read();
      await Bun.sleep(20);
      expect(withShadow).toBe(without);
      expect(without).toContain("characters left out here");
      expect(records.length).toBeGreaterThan(1);
      expect(records.every((record) => record.kind === "decision" && record.point === "output")).toBe(true);
    } finally {
      setDecisionLayer(undefined);
    }
  });

  test("file changes on independent files run side by side in yolo; results keep the model's order", async () => {
    await setup();
    const { handle, rec, requests } = startRun(
      [
        scriptedAnswer([
          toolCallBlock("write", { path: "locales/de.txt", content: "Hallo\n" }, { id: "w1" }),
          toolCallBlock("write", { path: "locales/fr.txt", content: "Bonjour\n" }, { id: "w2" }),
          toolCallBlock(
            "edit",
            {
              path: "note.txt",
              tag: textTag("alpha\nbeta\ngamma\n"),
              ops: [{ op: "replace", start: `2#${lineHash("beta")}`, lines: ["BETA"] }],
            },
            { id: "e1" },
          ),
        ]),
        scriptedAnswer("Done."),
      ],
      { controls: { approvals: "yolo" } },
    );
    await rec.next(isStatus("idle"));
    const { called, done } = order(rec.events);
    // All three started before the first one finished.
    const firstDone = Math.min(done("w1"), done("w2"), done("e1"));
    expect(Math.max(called("w1"), called("w2"), called("e1"))).toBeLessThan(firstDone);
    expect(
      requests[1]?.context.messages.filter((m) => m.role === "toolResult").map((m) => m.toolCallId),
    ).toEqual(["w1", "w2", "e1"]);
    expect(await readFile(join(project, "locales", "fr.txt"), "utf8")).toBe("Bonjour\n");
    expect(await readFile(join(project, "note.txt"), "utf8")).toBe("alpha\nBETA\ngamma\n");
    // One checkpoint holds all three, and undoing it puts every file back.
    const checkpoint = rec.events.find(isKind("checkpoint"));
    expect(checkpoint?.kind === "checkpoint" ? checkpoint.files.map((file) => file.path).sort() : []).toEqual(
      ["locales/de.txt", "locales/fr.txt", "note.txt"],
    );
    if (checkpoint?.kind === "checkpoint") await handle.undo?.(checkpoint.checkpointId);
    expect(await readFile(join(project, "note.txt"), "utf8")).toBe("alpha\nbeta\ngamma\n");
  });

  test("two changes to one file run one after another", async () => {
    await setup();
    const same = startRun(
      [
        scriptedAnswer([
          toolCallBlock("write", { path: "a.txt", content: "1\n" }, { id: "s1" }),
          toolCallBlock("write", { path: "./a.txt", content: "2\n" }, { id: "s2" }),
          toolCallBlock("write", { path: "b.txt", content: "b\n" }, { id: "s3" }),
        ]),
        scriptedAnswer("Done."),
      ],
      { controls: { approvals: "yolo" } },
    );
    await same.rec.next(isStatus("idle"));
    const first = order(same.rec.events);
    // a.txt and ./a.txt are one file: the second waits for the first, and its content wins.
    expect(first.called("s2")).toBeGreaterThan(first.done("s1"));
    expect(await readFile(join(project, "a.txt"), "utf8")).toBe("2\n");
  });

  test("in always-ask each file change waits for its own approval, one card at a time", async () => {
    await setup();
    const asked = startRun([
      scriptedAnswer([
        toolCallBlock("write", { path: "c.txt", content: "c\n" }, { id: "a1" }),
        toolCallBlock("write", { path: "d.txt", content: "d\n" }, { id: "a2" }),
      ]),
      scriptedAnswer("Done."),
    ]);
    await asked.rec.next((event) => event.kind === "approval" && event.approvalId === "a1");
    expect(asked.rec.events.filter(isKind("approval"))).toHaveLength(1);
    asked.handle.answer("a1", { allow: true });
    await asked.rec.next((event) => event.kind === "approval" && event.approvalId === "a2");
    asked.handle.answer("a2", { allow: true });
    await asked.rec.next(isStatus("idle"));
    const second = order(asked.rec.events);
    expect(second.called("a2")).toBeGreaterThan(second.done("a1"));
  });

  test("with parallelChanges off, independent file changes still run one after another", async () => {
    await setup();
    const { llm } = fakeLlm([
      scriptedAnswer([
        toolCallBlock("write", { path: "x.txt", content: "x\n" }, { id: "p1" }),
        toolCallBlock("write", { path: "y.txt", content: "y\n" }, { id: "p2" }),
      ]),
      scriptedAnswer("Done."),
    ]);
    const rec = recorder();
    const handle = startAgent(
      llm,
      {
        sessionId: "s-1",
        cwd: project,
        model: "faux/faux-1",
        mode: "run",
        prompt: "Write both",
        gates: () => NO_GATES,
        controls: { approvals: "yolo" },
        parallelChanges: false,
      },
      rec.sink,
    );
    handles.push(handle);
    await rec.next(isStatus("idle"));
    const { called, done } = order(rec.events);
    expect(called("p2")).toBeGreaterThan(done("p1"));
  });

  test("a profile's reviewer model runs the completion review instead of the advisor or the turn's model", async () => {
    await setup();
    const profile: AgentProfile = {
      name: "slots",
      source: "user",
      path: "slots.md",
      instructions: "",
      advisor: "faux/advisor-1",
      reviewer: "faux/review-1",
    };
    const { rec, requests } = startRun(
      [
        scriptedAnswer(toolCallBlock("todo", { items: [{ text: "Look at beta", check: "read it" }] })),
        scriptedAnswer(
          toolCallBlock("todo", { mark: [{ item: 1, status: "done", proof: "read shows beta" }] }),
        ),
        scriptedAnswer("Done."),
        scriptedAnswer('{"gaps": []}'),
      ],
      { gates: ALL_GATES, controls: { approvals: "yolo", profile } },
    );
    await rec.next(isStatus("idle"));
    const review = requests.find(isReview);
    expect(review?.model).toBe("faux/review-1");
    // Another model has no cache of the conversation: it gets the brief alone, on a prompt of its own.
    expect(review?.context.systemPrompt).toBe(REVIEW_INSTRUCTIONS);
    expect(review?.context.tools).toBeUndefined();
    expect(review?.context.cacheLifetime).toBe("none");
    expect(review?.context.messages).toHaveLength(1);
    expect(String(review?.context.messages[0]?.content)).toStartWith("## The owner's messages");
    expect(requests.filter((request) => !isReview(request)).map((r) => r.model)).toEqual([
      "faux/faux-1",
      "faux/faux-1",
      "faux/faux-1",
    ]);
  });

  test("the completion review turns a gap into an open step, the turn goes on, and the plan is reported", async () => {
    await setup();
    const { rec, requests } = startRun(
      [
        scriptedAnswer(toolCallBlock("todo", { items: [{ text: "Change beta", check: "read it back" }] })),
        scriptedAnswer(
          toolCallBlock("todo", { mark: [{ item: 1, status: "done", proof: "read shows BETA" }] }),
        ),
        scriptedAnswer("Done."),
        scriptedAnswer('{"gaps": [{"kind": "missing", "text": "Change gamma too"}]}'),
        scriptedAnswer(toolCallBlock("todo", { mark: [{ item: 2, status: "untried", reason: "no time" }] })),
        scriptedAnswer("Gamma is left untried."),
        scriptedAnswer('{"gaps": []}'),
      ],
      { gates: ALL_GATES },
    );
    await rec.next(isStatus("idle"));
    const review = requests[3];
    const asked = String(review?.context.messages.at(-1)?.content);
    expect(asked).toStartWith(`${REVIEW_SIDE_TURN}\n${REVIEW_INSTRUCTIONS}`);
    expect(asked).toContain("## The owner's messages\n\n### 1\nChange beta");
    expect(asked).toContain("1. [done] Change beta");
    // A side turn on the cached prefix: the chat's previous request, its answer, then the review.
    const previous = requests[2];
    expect(review?.context.systemPrompt).toBe(previous?.context.systemPrompt as string);
    expect(JSON.stringify(review?.context.tools)).toBe(JSON.stringify(previous?.context.tools));
    expect(review?.context.thinking).toBe(previous?.context.thinking);
    expect(review?.context.cacheLifetime).toBe(previous?.context.cacheLifetime);
    expect(review?.context.cacheKey).toBe(previous?.context.cacheKey);
    const sent = (previous?.context.messages ?? []).map((message) => JSON.stringify(message));
    const reviewed = (review?.context.messages ?? []).map((message) => JSON.stringify(message));
    expect(reviewed.slice(0, sent.length)).toEqual(sent);
    expect(reviewed).toHaveLength(sent.length + 2);
    expect(review?.context.messages.at(-2)).toMatchObject({ role: "assistant" });
    // The gap went back to the agent as a reminder and became step 2.
    expect(requests[4]?.context.messages.at(-1)?.content).toContain("- Change gamma too");
    expect(rec.events.filter(isKind("review"))).toEqual([
      { kind: "review", gaps: [{ kind: "missing", text: "Change gamma too" }] },
      { kind: "review", gaps: [] },
    ]);
    expect(rec.events.findLast(isKind("plan_report"))).toEqual({
      kind: "plan_report",
      items: [
        { text: "Change beta", status: "done", check: "read it back", proof: "read shows BETA" },
        { text: "Change gamma too", status: "untried", reason: "no time" },
      ],
    });
    expect(requests).toHaveLength(7);
  });

  test("plan mode: reads run, a change is refused unasked, the open plan is proposed; approved, it builds", async () => {
    await setup();
    const { llm, requests } = fakeLlm([
      scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "r1" })),
      scriptedAnswer(toolCallBlock("write", { path: "note.txt", content: "x\n" }, { id: "w1" })),
      scriptedAnswer(toolCallBlock("todo", { items: [{ text: "Change beta", check: "read it back" }] })),
      scriptedAnswer("Plan: change beta. Approve it to go on."),
      // Approved in YOLO: the same plan, now built.
      scriptedAnswer(
        toolCallBlock("write", { path: "note.txt", content: "alpha\nBETA\ngamma\n" }, { id: "w2" }),
      ),
      scriptedAnswer(toolCallBlock("todo", { mark: [{ item: 1, status: "done", proof: "wrote BETA" }] })),
      scriptedAnswer("Done."),
      scriptedAnswer('{"gaps": []}'),
    ]);
    const rec = recorder();
    const handle = createVidarEngine(llm, () => ({
      gates: () => ALL_GATES,
      controls: { approvals: "plan" },
    })).start({ runId: "run-1", cwd: project, prompt: "Change beta", model: "faux/faux-1" }, rec.sink);
    handles.push(handle);
    await rec.next(isStatus("idle"));
    expect(rec.events.filter(isKind("approval"))).toEqual([]);
    const refused = lastToolResult(requests[2]?.context.messages ?? []);
    expect(resultText(refused)).toBe(PLAN_MODE_REFUSAL);
    expect(await readFile(join(project, "note.txt"), "utf8")).toBe("alpha\nbeta\ngamma\n");
    // No plan reminder and no review for a plan left open on purpose: it is proposed instead.
    expect(rec.events.filter(isKind("plan_reminder"))).toEqual([]);
    expect(rec.events.filter(isKind("review"))).toEqual([]);
    expect(rec.events.findLast(isKind("plan_proposed"))).toEqual({
      kind: "plan_proposed",
      items: [{ text: "Change beta", status: "pending", check: "read it back" }],
    });
    expect(String(requests[0]?.context.messages[0]?.content)).toContain("The user chose plan mode");
    const from = rec.events.length;
    handle.send?.("Plan approved. Go ahead.", { approvals: "yolo" });
    await rec.next(isKind("plan_report"), from);
    expect(await readFile(join(project, "note.txt"), "utf8")).toBe("alpha\nBETA\ngamma\n");
    // The switch to YOLO is told in front of the approval; the system prompt stays as it was.
    const approval = String(requests[4]?.context.messages.findLast((m) => m.role === "user")?.content);
    expect(approval).toContain("The user switched on YOLO");
    expect(approval).not.toContain("The user chose plan mode");
    expect(requests[4]?.context.systemPrompt).toBe(requests[0]?.context.systemPrompt as string);
  });

  test("a review that cannot run lets the turn end and says why", async () => {
    await setup();
    const { rec } = startRun(
      [
        scriptedAnswer(toolCallBlock("todo", { items: [{ text: "Look", status: "done", proof: "seen" }] })),
        scriptedAnswer("Done."),
        scriptedAnswer("I think it is fine."),
      ],
      { gates: ALL_GATES },
    );
    await rec.next(isStatus("idle"));
    expect(rec.events.find(isKind("review"))).toEqual({
      kind: "review",
      gaps: [],
      error: "faux/faux-1: its answer was not the JSON asked for",
    });
    expect(rec.events.at(-2)).toMatchObject({ kind: "plan_report" });
  });

  test("deny leaves the file untouched and the model sees the user's reason", async () => {
    await setup();
    const { handle, rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("write", { path: "note.txt", content: "gone\n" }, { id: "w1" })),
      scriptedAnswer("Understood, leaving it."),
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
      scriptedAnswer([
        toolCallBlock("edit", { path: "note.txt", old_text: "delta", new_text: "x" }, { id: "e0" }),
        toolCallBlock("edit", { path: "twice.txt", old_text: "same", new_text: "x" }, { id: "e2" }),
      ]),
      scriptedAnswer("I will read the files first."),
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

  test("the agent reaches folders outside the project, and cd moves its working directory", async () => {
    await setup();
    await symlink(outside, join(project, "link"), "junction");
    const { llm, requests } = fakeLlm([
      scriptedAnswer([
        toolCallBlock("read", { path: "../outside/secret.txt" }, { id: "p1" }),
        toolCallBlock("read", { path: join(outside, "secret.txt") }, { id: "p2" }),
        toolCallBlock("read", { path: "link/secret.txt" }, { id: "p3" }),
      ]),
      scriptedAnswer(toolCallBlock("cd", { path: "../outside" }, { id: "c1" })),
      scriptedAnswer(toolCallBlock("read", { path: "secret.txt" }, { id: "p4" })),
      scriptedAnswer("Read it there."),
      scriptedAnswer("Still there."),
    ]);
    const engine = createVidarEngine(llm);
    const context: unknown[] = [];
    const first = recorder();
    const handle = engine.start(
      { runId: "run-1", cwd: project, prompt: "Read the other folder", model: "faux/faux-1" },
      { ...first.sink, context: (entry) => context.push(entry) },
    );
    await first.next(isStatus("idle"));
    await handle.stop();

    const results = (requests[3]?.context.messages ?? []).filter(
      (message): message is ToolResultMessage => message.role === "toolResult",
    );
    expect(results.map((result) => result.isError)).toEqual([false, false, false, false, false]);
    for (const id of ["p1", "p2", "p3", "p4"])
      expect(resultText(results.find((result) => result.toolCallId === id) as ToolResultMessage)).toContain(
        "do not read",
      );
    expect(resultText(results.find((result) => result.toolCallId === "c1") as ToolResultMessage)).toContain(
      `Working directory is now ${outside}`,
    );
    // Reads change nothing, and moving changes nothing on disk: none of it asked the user.
    expect(first.events.some(isKind("approval"))).toBe(false);
    expect(context).toContainEqual({ kind: "directory", cwd: outside });

    // A resumed run goes on in the folder its agent moved to.
    const second = recorder();
    handles.push(
      engine.start(
        {
          runId: "run-1",
          cwd: project,
          prompt: "And now?",
          model: "faux/faux-1",
          resume: { context, transcript: [], turns: 1 },
        },
        second.sink,
      ),
    );
    await second.next(isStatus("idle"));
    // The system prompt is still the one the conversation started with; the move is told in a reminder.
    expect(requests[4]?.context.systemPrompt).toBe(requests[0]?.context.systemPrompt as string);
    expect(String(requests[4]?.context.messages.at(-1)?.content)).toContain(`Working directory: ${outside}`);
  });

  test("a follow-up continues the same conversation", async () => {
    await setup();
    const { handle, rec, requests } = startRun([
      scriptedAnswer("First answer."),
      scriptedAnswer("Second answer."),
    ]);
    await rec.next(isStatus("idle"));
    const mark = rec.events.length;
    handle.send("And now?");
    await rec.next(isStatus("idle"), mark);

    const roles = requests[1]?.context.messages.map((message) => message.role);
    expect(roles).toEqual(["user", "assistant", "user"]);
    expect(requests[1]?.context.messages[2]).toMatchObject({ role: "user", content: "And now?" });
    expect(statuses(rec.events)).toEqual(["starting", "working", "idle", "working", "idle"]);

    // Stopping ends the agent without a status: the service decides what the run's status is.
    await handle.stop();
    expect(statuses(rec.events).at(-1)).toBe("idle");
  });

  test("a resumed run goes on with the conversation its earlier agent reported", async () => {
    await setup();
    const { llm, requests } = fakeLlm([
      scriptedAnswer([textBlock("Reading."), toolCallBlock("read", { path: "note.txt" }, { id: "r1" })]),
      scriptedAnswer("It says alpha, beta, gamma."),
      scriptedAnswer("Still the same."),
    ]);
    const engine = createVidarEngine(llm);
    const context: unknown[] = [];
    const first = recorder();
    const handle = engine.start(
      { runId: "run-1", cwd: project, prompt: "What is in note.txt?", model: "faux/faux-1" },
      { ...first.sink, context: (entry) => context.push(entry) },
    );
    await first.next(isStatus("idle"));
    await handle.stop();
    // What it was told, the question, the call, its result and the answer: what a later agent needs.
    expect(context).toHaveLength(5);
    expect(context[0]).toMatchObject({ kind: "reminded", told: { root: project, cwd: project } });

    const second = recorder();
    const resumed = engine.start(
      {
        runId: "run-1",
        cwd: project,
        prompt: "And now?",
        model: "faux/faux-1",
        resume: { context, transcript: [], turns: 1 },
      },
      second.sink,
    );
    handles.push(resumed);
    await second.next(isStatus("idle"));
    expect(requests[2]?.context.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "assistant",
      "user",
    ]);
    // The first message is replayed as it was sent, reminder and all; nothing changed since, so the
    // resumed message carries none.
    expect(requests[2]?.context.messages[0]).toEqual(requests[0]?.context.messages[0] as Message);
    expect(String(requests[2]?.context.messages[0]?.content)).toEndWith("\n\nWhat is in note.txt?");
    expect(requests[2]?.context.messages[4]).toMatchObject({ role: "user", content: "And now?" });
    expect(requests[2]?.context.systemPrompt).toBe(requests[0]?.context.systemPrompt as string);
  });

  test("a run from before its conversation was kept goes on from its messages", async () => {
    await setup();
    const { llm, requests } = fakeLlm([scriptedAnswer("Sure.")]);
    const rec = recorder();
    const handle = createVidarEngine(llm).start(
      {
        runId: "old",
        cwd: project,
        prompt: "Again, please",
        model: "faux/faux-1",
        resume: {
          context: [],
          transcript: [
            { role: "user", text: "Say hi" },
            { role: "assistant", text: "Hi!" },
          ],
          turns: 1,
        },
      },
      rec.sink,
    );
    handles.push(handle);
    await rec.next(isStatus("idle"));
    const messages = requests[0]?.context.messages ?? [];
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[1]).toMatchObject({ role: "assistant", content: [{ type: "text", text: "Hi!" }] });
  });

  test("stop during a pending approval denies it and emits no status of its own", async () => {
    await setup();
    const { handle, rec } = startRun([
      scriptedAnswer(toolCallBlock("write", { path: "new.txt", content: "x" }, { id: "w1" })),
    ]);
    await rec.next(isKind("approval"));
    await handle.stop();

    expect(rec.events).toContainEqual({ kind: "approval_resolved", approvalId: "w1", allowed: false });
    expect(statuses(rec.events)).toEqual(["starting", "working", "waiting"]);
    expect(await Bun.file(join(project, "new.txt")).exists()).toBe(false);
  });

  test("stop during a long shell command ends it and leaves no process behind", async () => {
    await setup();
    const marker = `vidar-test-${crypto.randomUUID()}`;
    const script = "require('fs').writeFileSync('started.txt', '1'); setTimeout(() => {}, 60000)";
    const command = `& '${process.execPath}' -e "${script}" ${marker}`;
    const { handle, rec } = startRun([
      scriptedAnswer(
        toolCallBlock(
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
    expect(statuses(rec.events).at(-1)).toBe("working");
    expect(await processesWithMarker(marker)).toBe(0);
  }, 30_000);

  test("a steer ends a shell command that would not end and reaches the model in the same turn", async () => {
    await setup();
    const marker = `vidar-test-${crypto.randomUUID()}`;
    const script = "require('fs').writeFileSync('started.txt', '1'); setTimeout(() => {}, 60000)";
    const command = `& '${process.execPath}' -e "${script}" ${marker}`;
    const { handle, rec, requests } = startRun([
      scriptedAnswer(
        toolCallBlock(
          "shell",
          { command: process.platform === "win32" ? command : command.slice(2) },
          { id: "s1" },
        ),
      ),
      scriptedAnswer("Understood."),
    ]);
    await rec.next(isKind("approval"));
    handle.answer("s1", { allow: true });
    const started = join(project, "started.txt");
    for (let tries = 0; !(await Bun.file(started).exists()); tries++) {
      if (tries > 200) throw new Error("the shell command never started");
      // Polls a real child process started by PowerShell/sh; nothing in-process signals its start.
      await Bun.sleep(50);
    }

    const steering = Date.now();
    handle.send("It did not comment.", undefined, { mode: "steer", id: "q1" });
    await rec.next(isStatus("idle"));
    expect(Date.now() - steering).toBeLessThan(10_000);
    expect(await processesWithMarker(marker)).toBe(0);
    const result = rec.events.flatMap((event) => (event.kind === "tool_result" ? [event.output] : []));
    expect(result[0]).toContain("Stopped because the user sent a message");
    const messages = requests[1]?.context.messages ?? [];
    const last = messages.at(-1);
    // The steer reaches the model with a note to add what it asks for to the plan.
    expect(last?.role === "user" && last.content).toBe(`It did not comment.\n\n${STEER_TO_PLAN}`);
    expect(statuses(rec.events)).toEqual(["starting", "working", "waiting", "working", "idle"]);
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
      scriptedAnswer([], { stopReason: "error", errorMessage: "Every account is limited" }),
      scriptedAnswer("Back again."),
    ]);
    await rec.next(isStatus("idle"));
    expect(rec.events).toContainEqual({ kind: "error", message: "Every account is limited" });
    const mark = rec.events.length;
    handle.send("Try again");
    await rec.next(isStatus("idle"), mark);
    expect(rec.events.at(-2)).toEqual({ kind: "message", role: "assistant", text: "Back again." });
  });

  test("an answer the output limit cut off goes on by itself where it stopped", async () => {
    await setup();
    const { rec, requests } = startRun([
      scriptedAnswer("The first half,", { stopReason: "length" }),
      scriptedAnswer(" and the second half."),
    ]);
    await rec.next(isStatus("idle"));
    const messages = requests[1]?.context.messages ?? [];
    expect(messages.at(-1)).toMatchObject({ role: "user", content: CONTINUE_AFTER_CUT });
    expect(messages.at(-2)).toMatchObject({ role: "assistant", stopReason: "length" });
    expect(rec.events.some(isKind("error"))).toBe(false);
    expect(rec.events).toContainEqual({ kind: "message", role: "assistant", text: "and the second half." });
  });

  test("a call the output limit cut off is not run; the model is told to make it again in parts", async () => {
    await setup();
    const { rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("write", { path: "big.txt", content: "half of a fi" }, { id: "w1" }), {
        stopReason: "length",
      }),
      scriptedAnswer("I will write it in parts."),
    ]);
    await rec.next(isStatus("idle"));
    const result = lastToolResult(requests[1]?.context.messages ?? []);
    expect(result.toolCallId).toBe("w1");
    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe(CUT_CALL);
    expect(await Bun.file(join(project, "big.txt")).exists()).toBe(false);
    expect(rec.events.some(isKind("error"))).toBe(false);
  });

  test("an answer cut off again and again ends the turn and says which limit, and how many times", async () => {
    await setup();
    const usage = { ...scriptedAnswer("").usage, output: 4096 };
    const { rec, requests } = startRun(
      Array.from({ length: MAX_OUTPUT_CONTINUES + 1 }, (_, index) =>
        scriptedAnswer(`Part ${index + 1}`, { stopReason: "length", usage }),
      ),
    );
    await rec.next(isStatus("idle"));
    expect(requests).toHaveLength(MAX_OUTPUT_CONTINUES + 1);
    expect(rec.events).toContainEqual({
      kind: "error",
      message: `The model hit its output limit (4096 tokens) ${MAX_OUTPUT_CONTINUES + 1} times in a row; its answer is cut off.`,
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
          return withUsage(scriptedAnswer("Hello."));
        },
      ],
      { account: () => current },
    );
    await rec.next(isStatus("idle"));
    const model = rec.events.find(isKind("model"));
    expect(model).toMatchObject({ model: "scripted-1", provider: "scripted" });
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

describe("Vidar engine: plan, questions, checkpoints, compaction, helpers", () => {
  test("the todo tool emits the whole plan and returns it to the model", async () => {
    await setup();
    const { rec, requests } = startRun([
      scriptedAnswer(
        toolCallBlock("todo", {
          items: [{ text: "Read note.txt", status: "in_progress" }, { text: "Change beta" }],
        }),
      ),
      scriptedAnswer(toolCallBlock("todo", { mark: [{ item: 1, status: "done" }] })),
      scriptedAnswer("Planned."),
    ]);
    await rec.next(isStatus("idle"));
    const plans = rec.events.filter(isKind("todo"));
    expect(plans).toEqual([
      {
        kind: "todo",
        items: [
          { text: "Read note.txt", status: "in_progress" },
          { text: "Change beta", status: "pending" },
        ],
      },
      {
        kind: "todo",
        items: [
          { text: "Read note.txt", status: "done" },
          { text: "Change beta", status: "pending" },
        ],
      },
    ]);
    expect(resultText(lastToolResult(requests[2]?.context.messages ?? []))).toBe(
      "1. [x] Read note.txt\n2. [ ] Change beta",
    );
    expect(rec.events.some(isKind("approval"))).toBe(false);
  });

  test("ask waits for the user's answer, and the model gets it", async () => {
    await setup();
    const { handle, rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("ask", { question: "Which colour?", options: ["Red", "Blue"] })),
      scriptedAnswer("Blue it is."),
    ]);
    const question = await rec.next(isKind("question"));
    expect(question).toMatchObject({ question: "Which colour?", options: ["Red", "Blue"], allowText: true });
    expect(statuses(rec.events).at(-1)).toBe("waiting");
    if (question.kind !== "question") throw new Error("not a question");

    handle.reply?.(question.questionId, "Blue");
    await rec.next(isStatus("idle"));
    expect(rec.events).toContainEqual({
      kind: "question_answered",
      questionId: question.questionId,
      answer: "Blue",
    });
    expect(statuses(rec.events)).toEqual(["starting", "working", "waiting", "working", "idle"]);
    expect(resultText(lastToolResult(requests[1]?.context.messages ?? []))).toBe("The user answered: Blue");
  });

  test("ask with several questions sends one set and waits for every answer", async () => {
    await setup();
    const { handle, rec, requests } = startRun([
      scriptedAnswer(
        toolCallBlock("ask", {
          questions: [
            { question: "Which colour?", options: ["Red", "Blue"] },
            { question: "How many?" },
            { question: "Ship it?", options: ["Yes", "No"], allow_text: false },
          ],
        }),
      ),
      scriptedAnswer("Noted."),
    ]);
    await rec.next(isKind("question"));
    const questions = rec.events.flatMap((event) => (event.kind === "question" ? [event] : []));
    expect(questions).toHaveLength(3);
    const setId = questions[0]?.set?.id ?? "";
    expect(setId).not.toBe("");
    expect(questions.map((q) => q.set)).toEqual([0, 1, 2].map((index) => ({ id: setId, index, count: 3 })));
    expect(questions.map((q) => q.allowText)).toEqual([true, true, false]);

    const [colour, count, ship] = questions;
    handle.reply?.(count?.questionId ?? "", "Three");
    handle.reply?.(colour?.questionId ?? "", "Blue");
    expect(statuses(rec.events).at(-1)).toBe("waiting");
    handle.reply?.(ship?.questionId ?? "", "Yes");
    await rec.next(isStatus("idle"));
    expect(resultText(lastToolResult(requests[1]?.context.messages ?? []))).toBe(
      "The user answered:\n1. Which colour?\n   → Blue\n2. How many?\n   → Three\n3. Ship it?\n   → Yes",
    );
  });

  test("stop settles an open question", async () => {
    await setup();
    const { handle, rec } = startRun([scriptedAnswer(toolCallBlock("ask", { question: "Go on?" }))]);
    const question = await rec.next(isKind("question"));
    await handle.stop();
    expect(rec.events).toContainEqual({
      kind: "question_answered",
      questionId: question.kind === "question" ? question.questionId : "",
    });
    expect(statuses(rec.events).at(-1)).toBe("waiting");
  });

  test("a turn that changed files ends with a checkpoint, and undo puts the files back", async () => {
    await setup();
    const { handle, rec, requests } = startRun([
      scriptedAnswer([
        toolCallBlock("write", { path: "note.txt", content: "changed\n" }, { id: "w1" }),
        toolCallBlock("write", { path: "sub/fresh.txt", content: "new\n" }, { id: "w2" }),
      ]),
      scriptedAnswer("Wrote both."),
      scriptedAnswer("Understood."),
    ]);
    await rec.next((event) => event.kind === "approval" && event.approvalId === "w1");
    handle.answer("w1", { allow: true });
    await rec.next((event) => event.kind === "approval" && event.approvalId === "w2");
    handle.answer("w2", { allow: true });
    await rec.next(isStatus("idle"));

    const checkpoint = rec.events.find(isKind("checkpoint"));
    expect(checkpoint).toMatchObject({
      turn: 1,
      files: [
        { path: "note.txt", change: "modified", added: 1, removed: 3 },
        { path: "sub/fresh.txt", change: "added", added: 1, removed: 0 },
      ],
    });
    // The checkpoint goes out before the run reports idle.
    expect(rec.events.at(-2)).toBe(checkpoint as RunEvent);
    const checkpointId = checkpoint?.kind === "checkpoint" ? checkpoint.checkpointId : "";
    expect(await readFile(join(project, "note.txt"), "utf8")).toBe("changed\n");

    await handle.undo?.(checkpointId);
    expect(await readFile(join(project, "note.txt"), "utf8")).toBe("alpha\nbeta\ngamma\n");
    expect(await Bun.file(join(project, "sub", "fresh.txt")).exists()).toBe(false);
    expect(rec.events.at(-1)).toEqual({ kind: "checkpoint_undone", checkpointId });
    await expect(handle.undo?.(checkpointId)).rejects.toThrow("already undone");

    // The model learns about the undo with the next message.
    const mark = rec.events.length;
    handle.send("Thanks");
    await rec.next(isStatus("idle"), mark);
    const last = requests[2]?.context.messages.at(-1);
    expect(last?.role).toBe("user");
    expect(String(last?.content)).toContain(
      "The user undid your earlier file changes: note.txt, sub/fresh.txt",
    );
    expect(String(last?.content)).toEndWith("Thanks");
  });

  test("a call past 75% of the context window compacts older messages before the next call", async () => {
    await setup();
    const { rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("read", { path: "." }, { id: "l1" }), {
        usage: {
          input: 100_000,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 100_000,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }),
      // The draft names a file the conversation never did, so it is checked once more.
      scriptedAnswer("## Goal\nChange beta as beta-plan.md says."),
      scriptedAnswer("## Goal\nChange beta in note.txt."),
      scriptedAnswer("Done."),
    ]);
    await rec.next(isStatus("idle"));

    // Call 2 writes the summary as the conversation's next message: same prompt, tools and messages as
    // call 1, so the provider reads them from its cache, then the request (ADR 0028).
    expect(requests[1]?.context.systemPrompt).toBe(requests[0]?.context.systemPrompt as string);
    expect(requests[1]?.context.tools).toEqual(requests[0]?.context.tools);
    expect(requests[1]?.context.messages.slice(0, 1)).toEqual(requests[0]?.context.messages ?? []);
    expect(String(requests[1]?.context.messages.at(-1)?.content)).toContain(SUMMARY_SYSTEM_PROMPT);

    // Call 3 checks the draft against the conversation on the same prefix; its answer is the summary.
    expect(String(requests[2]?.context.messages.at(-1)?.content)).toContain(
      "Check the summary you just wrote",
    );
    // Call 4 continues from the summary; the tool call and its result stay together.
    const messages = requests[3]?.context.messages ?? [];
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "toolResult"]);
    const summary = String(messages[0]?.content);
    expect(summary).toContain("## Goal\nChange beta in note.txt.");
    expect(summary).toContain("archived word for word as ctx:");
    expect(summary).toContain("The user's messages in that part, word for word:\n> Change beta");
    // The provider's count for call 1 plus the estimate of its answer and the tool result added since.
    const compacted = rec.events.find(isKind("compacted"));
    expect(compacted).toMatchObject({ messages: 1 });
    expect(compacted?.kind === "compacted" && compacted.tokens).toBeGreaterThan(100_000);
    expect(rec.events.at(-2)).toEqual({ kind: "message", role: "assistant", text: "Done." });
  });

  /** A first call that counted past the 96k threshold of the default 128k window, on a `read` of the folder. */
  const overThreshold = () =>
    scriptedAnswer(toolCallBlock("read", { path: "." }, { id: "l1" }), {
      usage: { ...scriptedAnswer("").usage, input: 100_000, totalTokens: 100_000 },
    });

  test("a draft that passes the term checks stands without a self-check: one call per compaction", async () => {
    await setup();
    const { rec, requests } = startRun([
      overThreshold(),
      // It names no term the conversation lacks, and the older part named none it leaves out.
      scriptedAnswer("## Goal\nChange beta."),
      scriptedAnswer("Done."),
    ]);
    await rec.next(isStatus("idle"));
    expect(requests).toHaveLength(3);
    expect(String(requests[1]?.context.messages.at(-1)?.content)).toContain("Context maintenance");
    expect(requests.some((request) => JSON.stringify(request).includes("Check the summary"))).toBe(false);
    expect(String(requests[2]?.context.messages[0]?.content)).toContain("## Goal\nChange beta.");
    expect(rec.events.find(isKind("compacted"))).toMatchObject({ messages: 1 });
  });

  test("where the provider compacts itself, one call answers with its block, which goes first with the lossless additions after it", async () => {
    await setup();
    const signature = JSON.stringify({
      type: "compaction",
      content: "## Goal\nChange beta.",
      signature: "sig",
    });
    const block = { type: "compaction" as const, summary: "## Goal\nChange beta.", signature };
    const { llm, requests } = fakeLlm([
      overThreshold(),
      scriptedAnswer([], { content: [block], provider: "faux", model: "faux-1" }),
      scriptedAnswer("Done."),
    ]);
    llm.remoteCompaction = (ref) => ref === "faux/faux-1";
    const rec = recorder();
    handles.push(
      createVidarEngine(llm, () => ({ gates: () => NO_GATES })).start(
        { runId: "run-1", cwd: project, prompt: "Change beta", model: "faux/faux-1" },
        rec.sink,
      ),
    );
    await rec.next(isStatus("idle"));

    // One call writes the summary, instead of a draft and its check.
    expect(requests).toHaveLength(3);
    const asked = requests[1]?.context;
    expect(asked?.compaction?.instructions).toContain(SUMMARY_SYSTEM_PROMPT);
    // It is sent the older part only, on the conversation's own prompt and tools, so the cache serves it.
    expect(asked?.messages).toEqual(requests[0]?.context.messages ?? []);
    expect(asked?.systemPrompt).toBe(requests[0]?.context.systemPrompt as string);
    expect(asked?.tools).toEqual(requests[0]?.context.tools);

    const messages = requests[2]?.context.messages ?? [];
    expect(messages.map((message) => message.role)).toEqual(["assistant", "user", "assistant", "toolResult"]);
    expect(messages[0]).toMatchObject({ role: "assistant", content: [block] });
    // What keeps the compaction lossless follows the block: the archive, the user's words, the reminder.
    const after = String(messages[1]?.content);
    expect(after).toContain("summarised to save context in the summary before this message");
    expect(after).toContain("archived word for word as ctx:");
    expect(after).toContain("The user's messages in that part, word for word:\n> Change beta");
    expect(after).toContain("<system-reminder>");
    expect(rec.events.find(isKind("compacted"))).toMatchObject({ messages: 1 });
    expect(rec.events.some(isKind("error"))).toBe(false);
  });

  test("a provider compaction that brings no block falls back to the summary written as text, unreported", async () => {
    await setup();
    const { llm, requests } = fakeLlm([
      overThreshold(),
      scriptedAnswer("", { stopReason: "error", errorMessage: "400 compaction_nothing_to_summarize" }),
      scriptedAnswer("## Goal\nChange beta."),
      scriptedAnswer("Done."),
    ]);
    llm.remoteCompaction = () => true;
    const rec = recorder();
    handles.push(
      createVidarEngine(llm, () => ({ gates: () => NO_GATES })).start(
        { runId: "run-1", cwd: project, prompt: "Change beta", model: "faux/faux-1" },
        rec.sink,
      ),
    );
    await rec.next(isStatus("idle"));
    expect(requests).toHaveLength(4);
    expect(requests[1]?.context.compaction).toBeDefined();
    expect(requests[2]?.context.compaction).toBeUndefined();
    expect(String(requests[3]?.context.messages[0]?.content)).toContain("## Goal\nChange beta.");
    expect(rec.events.some(isKind("error"))).toBe(false);
  });

  test("a read superseded by a newer read becomes a stub before the next call, and the estimate drops with it", async () => {
    await setup();
    const lines = Array.from({ length: 150 }, (_, i) => `line ${i} of a long file, nothing much in it`);
    await writeFile(join(project, "big.txt"), `${lines.join("\n")}\n`);
    const counted = (input: number) => ({ ...scriptedAnswer("").usage, input, totalTokens: input });
    // 200k window: the threshold is 150k. The call that re-read the file counted 150.5k, the first read
    // included: past the threshold unless the pruned read comes off the estimate.
    const { llm, requests } = fakeLlm([
      scriptedAnswer(toolCallBlock("read", { path: "big.txt" }, { id: "r1" })),
      async () => {
        await writeFile(join(project, "big.txt"), "short now\n");
        return scriptedAnswer(toolCallBlock("read", { path: "big.txt" }, { id: "r2" }), {
          usage: counted(150_500),
        });
      },
      scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "r3" }), { usage: counted(147_000) }),
      scriptedAnswer("Done."),
    ]);
    const rec = recorder();
    const changes: ConversationChange[] = [];
    const handle = startAgent(
      llm,
      {
        sessionId: "s-1",
        cwd: project,
        model: "faux/faux-1",
        mode: "run",
        prompt: "Shorten big.txt",
        gates: () => NO_GATES,
        contextWindow: 200_000,
        prepareSummary: false,
      },
      { ...rec.sink, conversation: (change) => changes.push(change) },
    );
    handles.push(handle);
    await rec.next(isStatus("idle"));
    expect(requests).toHaveLength(4);
    expect(rec.events.some(isKind("compacted"))).toBe(false);
    const [, first, second, third] = requests.map((request) => request.context.messages);
    expect(resultText(first?.[2] as ToolResultMessage)).toContain("line 149 of a long file");
    const stub = resultText(second?.[2] as ToolResultMessage);
    expect(stub).toStartWith("[Pruned: superseded by the later read result of call r2.");
    // The prompt before the stub is the same bytes, and the next call starts with this call's whole prompt.
    expect(JSON.stringify(second?.slice(0, 2))).toBe(JSON.stringify(first?.slice(0, 2)));
    expect(JSON.stringify(third?.slice(0, second?.length))).toBe(JSON.stringify(second));
    // Stored as a change of its own, so a restored conversation has the stub too.
    expect(changes.filter((change) => change.kind === "pruned")).toEqual([
      { kind: "pruned", results: [{ toolCallId: "r1", text: stub }] },
    ]);
    const restored = toModelMessages(
      changes.map((payload) => ({ role: "context", text: "", at: "", payload })),
    );
    expect(restored.slice(0, third?.length)).toEqual(third ?? []);
  });

  /** Tokens a provider would count for a call that read `input` prompt tokens. */
  const read = (input: number) => ({
    input,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  });
  const isMaintenance = (request: CallRequest) =>
    request.context.systemPrompt === SUMMARY_SYSTEM_PROMPT ||
    String(request.context.messages.at(-1)?.content).includes("Context maintenance");

  test("near the threshold the summary is written in the background and put in place at the threshold", async () => {
    await setup();
    const work = [
      // 80k of a 128k window: past 80 % of the 96k threshold, so the summary starts beside the work.
      scriptedAnswer(toolCallBlock("read", { path: "." }, { id: "l1" }), { usage: read(80_000) }),
      // 100k: past the threshold, where the prepared summary takes the older part's place.
      scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "l2" }), { usage: read(100_000) }),
      scriptedAnswer("Done."),
    ];
    const summaries: CallRequest[] = [];
    const route = (request: CallRequest): AssistantMessage => {
      if (isMaintenance(request)) {
        summaries.push(request);
        const review = String(request.context.messages.at(-1)?.content).includes("Check the summary");
        // The draft names a file the conversation never did, so it is checked once more.
        return scriptedAnswer(
          review ? "## Goal\nChecked in the background." : "## Goal\nDraft of beta-plan.md.",
        );
      }
      const next = work.shift();
      if (next === undefined) throw new Error("no work left");
      return next;
    };
    const { rec, requests } = startRun(Array.from({ length: 8 }, () => route));
    await rec.next(isStatus("idle"));

    // Two summary calls (draft and check), on the conversation as it was when the summary started.
    expect(summaries).toHaveLength(2);
    expect(summaries[0]?.context.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "user",
    ]);
    expect(summaries[0]?.context.systemPrompt).toBe(requests[0]?.context.systemPrompt as string);
    // The last call reads the summary, then both reads word for word: the second came after it started.
    const last = requests.at(-1)?.context.messages ?? [];
    expect(last.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "assistant",
      "toolResult",
    ]);
    const summary = String(last[0]?.content);
    expect(summary).toContain("## Goal\nChecked in the background.");
    expect(summary).toContain("archived word for word as ctx:");
    expect(summary).toContain("The user's messages in that part, word for word:\n> Change beta");
    expect(rec.events.find(isKind("compacted"))).toMatchObject({ messages: 1 });
    expect(rec.events.some(isKind("error"))).toBe(false);
    expect(rec.events.at(-2)).toEqual({ kind: "message", role: "assistant", text: "Done." });
  });

  test("a background summary that fails says nothing and the threshold writes one as before", async () => {
    await setup();
    const work = [
      scriptedAnswer(toolCallBlock("read", { path: "." }, { id: "l1" }), { usage: read(80_000) }),
      scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "l2" }), { usage: read(100_000) }),
      scriptedAnswer("Done."),
    ];
    // The background's draft and its transcript fallback fail; the threshold's draft and check succeed.
    let failures = 2;
    let summaryCalls = 0;
    const route = (request: CallRequest): AssistantMessage => {
      if (isMaintenance(request)) {
        summaryCalls++;
        if (failures-- > 0)
          return scriptedAnswer("", { stopReason: "error", errorMessage: "529 overloaded" });
        const review = String(request.context.messages.at(-1)?.content).includes("Check the summary");
        return scriptedAnswer(
          review ? "## Goal\nWritten at the threshold." : "## Goal\nDraft of beta-plan.md.",
        );
      }
      const next = work.shift();
      if (next === undefined) throw new Error("no work left");
      return next;
    };
    const { rec, requests } = startRun(Array.from({ length: 10 }, () => route));
    await rec.next(isStatus("idle"));
    expect(summaryCalls).toBe(4);
    expect(rec.events.some(isKind("error"))).toBe(false);
    expect(String(requests.at(-1)?.context.messages[0]?.content)).toContain(
      "## Goal\nWritten at the threshold.",
    );
    expect(rec.events.at(-2)).toEqual({ kind: "message", role: "assistant", text: "Done." });
  });

  test("a summary that comes back without text is asked again from a transcript", async () => {
    await setup();
    const big = {
      input: 100_000,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 100_000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const { rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("read", { path: "." }, { id: "l1" }), { usage: big }),
      // On the cached prefix the model reached for a tool instead of writing the summary.
      scriptedAnswer(toolCallBlock("read", { path: "." }, { id: "l2" })),
      scriptedAnswer("## Goal\nChange beta in note.txt."),
      scriptedAnswer("Done."),
    ]);
    await rec.next(isStatus("idle"));
    expect(requests[2]?.context.systemPrompt).toBe(SUMMARY_SYSTEM_PROMPT);
    expect(requests[2]?.context.tools).toBeUndefined();
    expect(String(requests[2]?.context.messages[0]?.content)).toContain("### User\nChange beta");
    expect(String(requests[3]?.context.messages[0]?.content)).toContain("## Goal\nChange beta in note.txt.");
  });

  test("a call refused as too long compacts the conversation and is made once more", async () => {
    await setup();
    const { rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "r1" })),
      scriptedAnswer("", {
        stopReason: "error",
        errorMessage:
          '400 {"type":"error","error":{"message":"prompt is too long: 210000 tokens > 200000 maximum"}}',
      }),
      scriptedAnswer("## Goal\nChange beta in note.txt."),
      scriptedAnswer("Done."),
    ]);
    await rec.next(isStatus("idle"));
    // The cached prefix would be refused too: the summary is written from a transcript at once.
    expect(requests[2]?.context.systemPrompt).toBe(SUMMARY_SYSTEM_PROMPT);
    const retried = requests[3]?.context.messages ?? [];
    expect(retried.map((message) => message.role)).toEqual(["user", "assistant", "toolResult"]);
    expect(String(retried[0]?.content)).toContain("## Goal\nChange beta in note.txt.");
    expect(rec.events.some(isKind("compacted"))).toBe(true);
    expect(rec.events.some(isKind("error"))).toBe(false);
    expect(rec.events.at(-2)).toEqual({ kind: "message", role: "assistant", text: "Done." });
  });

  test("a call refused as too long again after compacting ends the turn with a clear error", async () => {
    await setup();
    const tooLong = scriptedAnswer("", {
      stopReason: "error",
      errorMessage: "This model's maximum context length is 128000 tokens.",
    });
    const { rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "r1" })),
      tooLong,
      scriptedAnswer("## Goal\nChange beta in note.txt."),
      tooLong,
    ]);
    await rec.next(isStatus("idle"));
    expect(requests).toHaveLength(4);
    const errors = rec.events.filter(isKind("error"));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      message: expect.stringContaining("does not fit the model's context window, even after compacting it"),
    });
    // The run is not failed: the next message starts a new turn.
    expect(statuses(rec.events).at(-1)).toBe("idle");
  });

  test("a large tool result reaches the model as its start, end and archive ref; context_get brings all of it", async () => {
    await setup();
    // Under the read tool's own outline threshold (24k characters), over the 16k every result is held to.
    const lines = Array.from({ length: 400 }, (_, index) => `line ${index} ${"x".repeat(30)}`);
    await writeFile(join(project, "big.txt"), `${lines.join("\n")}\n`);
    let ref = "";
    const { rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("read", { path: "big.txt" }, { id: "r1" })),
      (request) => {
        ref = /ctx:[0-9a-f]+#0/.exec(resultText(lastToolResult(request.context.messages)))?.[0] ?? "";
        return scriptedAnswer(toolCallBlock("context_get", { ref }, { id: "g1" }));
      },
      scriptedAnswer("Read it."),
    ]);
    await rec.next(isStatus("idle"));
    const seen = resultText(lastToolResult(requests[1]?.context.messages ?? []));
    expect(ref).not.toBe("");
    expect(seen.length).toBeLessThan(16_500);
    expect(seen).toContain("line 0 ");
    expect(seen).toContain("line 399 ");
    expect(seen).not.toContain("line 290 ");
    expect(seen).toContain("context_get brings it back");
    const whole = resultText(lastToolResult(requests[2]?.context.messages ?? []));
    expect(whole.length).toBeGreaterThan(16_000);
    expect(whole).toContain("line 290 ");
    expect(whole).toContain("line 399 ");
  });

  test("an unattended run gets no forced first plan and no completion review", async () => {
    await setup();
    const { rec, requests } = startRun(
      [
        scriptedAnswer(toolCallBlock("todo", { items: [{ text: "Change beta", check: "read it back" }] })),
        scriptedAnswer(
          toolCallBlock("todo", { mark: [{ item: 1, status: "done", proof: "read shows BETA" }] }),
        ),
        scriptedAnswer("Done."),
      ],
      { gates: ALL_GATES, unattended: true },
    );
    await rec.next(isStatus("idle"));
    expect(requests).toHaveLength(3);
    expect(requests[0]?.context.toolChoice).toBeUndefined();
    expect(String(requests[0]?.context.messages[0]?.content)).toEndWith("</system-reminder>\n\nChange beta");
    expect(requests.some(isReview)).toBe(false);
    expect(rec.events.some(isKind("review"))).toBe(false);
  });

  test("a cut-off helper answer blocks dependants instead of spending their tokens", async () => {
    await setup();
    const { rec, requests } = startRun([
      scriptedAnswer(
        toolCallBlock("task", {
          tasks: [
            { name: "outline", prompt: "List requirements", tools: [] },
            { name: "review", prompt: "Review the complete requirements", tools: [], dependsOn: ["outline"] },
          ],
        }),
      ),
      { ...scriptedAnswer("The requirements are: (1)"), stopReason: "length" },
      scriptedAnswer("The outline is incomplete."),
      scriptedAnswer("Review finished."),
    ]);
    await rec.next(isStatus("idle"));
    expect(
      requests.some((r) =>
        r.context.messages[0]?.content.toString().includes("Review the complete requirements"),
      ),
    ).toBe(false);
    const report = lastToolResult(requests.at(-1)?.context.messages ?? []);
    expect(report.isError).toBe(true);
    expect(resultText(report)).toContain("Blocked by outline");
    expect(rec.events).toContainEqual(
      expect.objectContaining({ kind: "helper_state", name: "outline", state: "failed" }),
    );
  });

  test("a read-only helper can bring back what was archived: context_get is among its tools", async () => {
    await setup();
    const { rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("task", { tasks: [{ name: "look", prompt: "Find the note" }] })),
      scriptedAnswer("note.txt"),
      scriptedAnswer("Done."),
    ]);
    await rec.next(isStatus("idle"));
    const names = requests[1]?.context.tools?.map((tool) => tool.name) ?? [];
    expect(names).toContain("context_get");
    expect(names).not.toContain("write");
  });

  test("a helper is sent the whole read set, its task's tools limit what runs, and a read-only helper's shell is refused", async () => {
    await setup();
    const { rec, requests } = startRun([
      scriptedAnswer(
        toolCallBlock("task", {
          tasks: [
            { name: "lookup", prompt: "Find the note", tools: ["read"] },
            { name: "command", prompt: "Start a process", tools: ["shell"] },
          ],
        }),
      ),
      scriptedAnswer(toolCallBlock("grep", { pattern: "beta" }, { id: "g1" })),
      scriptedAnswer("Found the note.", { usage: { ...scriptedAnswer("").usage, input: 43, output: 7 } }),
      scriptedAnswer("The process was not started."),
    ]);
    await rec.next(isStatus("idle"));
    const sent = requests[1]?.context.tools?.map((tool) => tool.name) ?? [];
    expect(sent).toContain("read");
    expect(sent).toContain("grep");
    expect(String(requests[1]?.context.messages[0]?.content)).toContain(
      "Your task allows only these tools: read, context_get.",
    );
    // The call outside the task's list comes back refused; the helper goes on.
    const refused = lastToolResult(requests[2]?.context.messages ?? []);
    expect(refused).toMatchObject({ toolCallId: "g1", isError: true });
    expect(resultText(refused)).toBe(notAssigned("grep", new Set(["read", "context_get"])));
    const report = lastToolResult(requests[3]?.context.messages ?? []);
    expect(report.isError).toBe(true);
    expect(resultText(report)).toContain("Unavailable helper tool");
    const batch = rec.events.find((event) => event.kind === "helper_batch");
    if (!batch) throw new Error("The task did not declare its helper batch.");
    expect(batch.assignments.map((assignment) => assignment.name)).toEqual(["lookup", "command"]);
    expect(rec.events).toContainEqual({
      kind: "helper_state",
      batchId: batch.batchId,
      name: "command",
      state: "failed",
    });
    expect(rec.events).toContainEqual(
      expect.objectContaining({
        kind: "usage",
        helper: { batchId: batch.batchId, name: "lookup" },
        inputTokens: 43,
        outputTokens: 7,
        ms: expect.any(Number),
      }),
    );
  });

  test("task runs helpers in parallel with their own history and returns each answer", async () => {
    await setup();
    const arrived: string[] = [];
    const bothArrived = Promise.withResolvers<void>();
    const helper = async (request: CallRequest): Promise<AssistantMessage> => {
      // The task follows the helper's reminder.
      const prompt = String(request.context.messages[0]?.content).split("\n\n").at(-1) ?? "";
      if (request.context.messages.length === 1) {
        // Each helper's first call waits for the other's: sequential helpers would never get past this.
        arrived.push(prompt);
        if (arrived.length === 2) bothArrived.resolve();
        await bothArrived.promise;
        return prompt === "Find alpha"
          ? scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "h1" }))
          : scriptedAnswer("Beta answer");
      }
      return scriptedAnswer(`Alpha answer after ${request.context.messages.length} messages`);
    };
    const { rec, requests } = startRun([
      scriptedAnswer(
        toolCallBlock("task", {
          tasks: [
            { name: "alpha", prompt: "Find alpha" },
            { name: "beta", prompt: "Find beta" },
          ],
        }),
      ),
      helper,
      helper,
      helper,
      scriptedAnswer("Both helpers answered."),
    ]);
    await rec.next(isStatus("idle"));

    expect(arrived.sort()).toEqual(["Find alpha", "Find beta"]);
    const output = resultText(lastToolResult(requests[4]?.context.messages ?? []));
    expect(output).toBe("## alpha\nAlpha answer after 3 messages\n\n## beta\nBeta answer");
    // Helpers read only and cannot start helpers or ask the user.
    const helperTools = requests[1]?.context.tools?.map((tool) => tool.name) ?? [];
    expect(helperTools).toContain("read");
    for (const name of ["write", "edit", "shell", "task", "ask", "todo"])
      expect(helperTools).not.toContain(name);
    expect(rec.events).toContainEqual({
      kind: "tool_call",
      callId: "alpha:h1",
      name: "read",
      input: { path: "note.txt" },
      agent: "alpha",
    });
    // Only the run's own agent talks to the user.
    expect(
      rec.events.filter(isKind("message")).map((event) => event.kind === "message" && event.text),
    ).toEqual(["Both helpers answered."]);
  });
});

describe("helpers share a cached prefix (ADR 0063)", () => {
  const claude: ModelSpec = {
    id: "claude-opus-4-6",
    name: "Claude Opus 4.6",
    api: "anthropic-messages",
    contextWindow: 200_000,
    maxTokens: 32_000,
    reasoning: true,
    images: true,
    prices: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  };
  /** What Anthropic would get for `request`: the bytes its prompt cache compares. */
  const claudeBody = (request: CallRequest | undefined) =>
    anthropicBody({
      provider: "anthropic",
      model: claude,
      baseUrl: "https://api.anthropic.com",
      headers: {},
      context: request?.context ?? { messages: [] },
      signal: new AbortController().signal,
      sessionId: request?.sessionId ?? "",
      maxRetryDelayMs: 0,
    }) as {
      system: { text: string; cache_control?: unknown }[];
      tools: { name: string; cache_control?: unknown }[];
      messages: unknown[];
      output_config?: unknown;
    };

  test("sibling helpers' first requests are the same bytes up to the system prompt's breakpoint, on one key and account", async () => {
    await setup();
    const { rec, requests } = startRun(
      [
        scriptedAnswer(
          toolCallBlock("task", {
            tasks: [
              { name: "alpha", prompt: "Find alpha", tools: ["read"] },
              { name: "beta", prompt: "Find beta", tools: ["grep", "glob"] },
            ],
          }),
        ),
        scriptedAnswer("One answer."),
        scriptedAnswer("Another answer."),
        scriptedAnswer("Both answered."),
      ],
      { controls: { approvals: "yolo", thinking: "medium" } },
    );
    await rec.next(isStatus("idle"));
    const helpers = requests.slice(1, 3);
    const named = (name: string) =>
      helpers.find((r) => String(r.context.messages[0]?.content).includes(`You are the helper "${name}".`));
    const [alpha, beta] = [claudeBody(named("alpha")), claudeBody(named("beta"))];
    // The head: tools, then the system prompt, whose breakpoint is the last before the messages.
    expect(alpha.tools.at(-1)?.cache_control).toBeDefined();
    expect(alpha.system.at(-1)?.cache_control).toBeDefined();
    expect(JSON.stringify(alpha.tools)).toBe(JSON.stringify(beta.tools));
    expect(JSON.stringify(alpha.system)).toBe(JSON.stringify(beta.system));
    expect(alpha.output_config).toEqual(beta.output_config);
    // Only the first message, after that breakpoint, is the helper's own.
    expect(JSON.stringify(alpha.messages)).not.toBe(JSON.stringify(beta.messages));
    expect(alpha.system.at(-1)?.text).not.toContain("alpha");
    for (const request of helpers) {
      expect(request.context.cacheKey).toBe("run-1:helpers");
      // The parent turn's account and thinking: the same cache, never harder thinking.
      expect(request.accountId).toBe("acc-1");
      expect(request.context.thinking).toBe("medium");
    }
  });

  test(`no more than ${HELPERS_AT_ONCE} helpers run at once; the others wait, and all answer`, async () => {
    await setup();
    let active = 0;
    let most = 0;
    let started = 0;
    const full = Promise.withResolvers<void>();
    const helper = async (): Promise<AssistantMessage> => {
      active++;
      most = Math.max(most, active);
      // The first ones wait until the cap is reached: uncapped, every helper would be in here at once.
      if (++started === HELPERS_AT_ONCE) full.resolve();
      await full.promise;
      active--;
      return scriptedAnswer(`Answer ${started}`);
    };
    const names = ["a", "b", "c", "d", "e", "f"];
    const { rec, requests } = startRun([
      scriptedAnswer(
        toolCallBlock("task", {
          tasks: names.map((name) => ({ name, prompt: `Look at ${name}` })),
        }),
      ),
      ...names.map(() => helper),
      scriptedAnswer("All answered."),
    ]);
    await rec.next(isStatus("idle"));
    expect(most).toBe(HELPERS_AT_ONCE);
    const report = lastToolResult(requests.at(-1)?.context.messages ?? []);
    expect(report.isError).toBe(false);
    for (const name of names) expect(resultText(report)).toContain(`## ${name}\nAnswer`);
  });

  test("a helper past its call budget has its calls refused, then fails if it still does not answer", async () => {
    await setup();
    let call = 0;
    const reading = (): AssistantMessage =>
      scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: `r${++call}` }));
    const { rec, requests } = startRun([
      scriptedAnswer(toolCallBlock("task", { tasks: [{ name: "loop", prompt: "Read forever" }] })),
      ...Array.from({ length: HELPER_CALLS + 1 }, () => reading),
      scriptedAnswer("The helper gave up."),
    ]);
    await rec.next(isStatus("idle"));
    expect(requests).toHaveLength(HELPER_CALLS + 3);
    // Call 60's read ran no more: call 61 gets the refusal, and its own read ends the helper.
    expect(resultText(lastToolResult(requests[HELPER_CALLS]?.context.messages ?? []))).not.toBe(
      HELPER_BUDGET_SPENT,
    );
    expect(resultText(lastToolResult(requests[HELPER_CALLS + 1]?.context.messages ?? []))).toBe(
      HELPER_BUDGET_SPENT,
    );
    const report = lastToolResult(requests.at(-1)?.context.messages ?? []);
    expect(report.isError).toBe(true);
    expect(resultText(report)).toContain(`made its ${HELPER_CALLS} model calls and still did not answer`);
  });
});

describe("message queue and parallel reads", () => {
  /** Jira's read tool with an `issue` the test controls: it decides when each read finishes. */
  function testJira(read: (key: string) => Promise<void>): JiraAccess {
    return {
      linkedKey: () => undefined,
      inScope: () => true,
      async issue(key) {
        await read(key);
        return {
          key,
          url: `https://example.test/${key}`,
          summary: `Issue ${key}`,
          status: "To Do",
          issueType: "Task",
          labels: [],
          description: "",
          comments: [],
          transitions: [],
        };
      },
      ask: () => false,
      transitions: async () => [],
      comment: async () => "",
      transition: async () => "",
      assign: async () => "",
      edit: async () => "",
    };
  }

  function startQueued(steps: Step[], jira: JiraAccess) {
    const { llm, requests } = fakeLlm(steps);
    const rec = recorder();
    const delivered: { id: string; after: number }[] = [];
    const handle = createVidarEngine(llm, () => ({ jira, gates: () => NO_GATES })).start(
      { runId: "run-1", cwd: project, prompt: "Look at ABC-1", model: "faux/faux-1" },
      { ...rec.sink, delivered: (id) => delivered.push({ id, after: rec.events.length }) },
    );
    handles.push(handle);
    return { handle, rec, requests, delivered };
  }

  const userTexts = (messages: readonly Message[]) =>
    messages.flatMap((message) =>
      message.role === "user" && typeof message.content === "string" ? [message.content] : [],
    );

  test("a steer arrives after the running call; the model's other calls are skipped and the turn goes on", async () => {
    await setup();
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { handle, rec, requests, delivered } = startQueued(
      [
        scriptedAnswer([
          toolCallBlock("jira_issue", { key: "ABC-1" }, { id: "j1" }),
          toolCallBlock("write", { path: "out.txt", content: "planned before the steer\n" }, { id: "w1" }),
        ]),
        scriptedAnswer("Switching to gamma."),
      ],
      testJira(async () => {
        reading.resolve();
        await release.promise;
      }),
    );
    await reading.promise;
    handle.send("Use gamma instead.", undefined, { mode: "steer", id: "s1" });
    release.resolve();
    await rec.next(isStatus("idle"));

    expect(delivered.map((entry) => entry.id)).toEqual(["s1"]);
    // One turn: the steer went into the same turn, which then ended once.
    expect(statuses(rec.events)).toEqual(["starting", "working", "idle"]);
    const messages = requests[1]?.context.messages ?? [];
    expect(userTexts(messages).at(-1)).toBe(`Use gamma instead.\n\n${STEER_TO_PLAN}`);
    const skipped = messages.find(
      (message): message is ToolResultMessage => message.role === "toolResult" && message.toolCallId === "w1",
    );
    expect(skipped && resultText(skipped)).toBe(SKIPPED_BY_STEER);
    expect(await Bun.file(join(project, "out.txt")).exists()).toBe(false);
    expect(rec.events.some(isKind("approval"))).toBe(false);
  });

  test("a follow-up waits for the end of the turn and then starts the next one", async () => {
    await setup();
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { handle, rec, requests, delivered } = startQueued(
      [
        scriptedAnswer(toolCallBlock("jira_issue", { key: "ABC-1" }, { id: "j1" })),
        scriptedAnswer("ABC-1 is a task."),
        scriptedAnswer("Beta checked."),
      ],
      testJira(async () => {
        reading.resolve();
        await release.promise;
      }),
    );
    await reading.promise;
    handle.send("Then check beta.", undefined, { mode: "follow_up", id: "f1" });
    release.resolve();
    await rec.next(isStatus("idle"));

    expect(userTexts(requests[1]?.context.messages ?? [])).not.toContain("Then check beta.");
    expect(userTexts(requests[2]?.context.messages ?? []).at(-1)).toBe("Then check beta.");
    // Delivered only after the first turn's answer was out.
    const [entry] = delivered;
    expect(entry?.id).toBe("f1");
    expect(
      rec.events
        .slice(0, entry?.after)
        .some((event) => event.kind === "message" && event.text === "ABC-1 is a task."),
    ).toBe(true);
  });

  test("consecutive reads run at once and their results keep the model's order; calls carry the plan step", async () => {
    await setup();
    const spans = new Map<string, { start: number; end: number }>();
    const { rec, requests } = startQueued(
      [
        scriptedAnswer(
          toolCallBlock("todo", { items: [{ text: "Read the issues", status: "in_progress" }] }),
        ),
        scriptedAnswer([
          toolCallBlock("jira_issue", { key: "ABC-1" }, { id: "slow" }),
          toolCallBlock("jira_issue", { key: "ABC-2" }, { id: "fast" }),
          toolCallBlock("read", { path: "note.txt" }, { id: "file" }),
        ]),
        scriptedAnswer("Read both."),
      ],
      testJira(async (key) => {
        const start = performance.now();
        await Bun.sleep(key === "ABC-1" ? 80 : 10);
        spans.set(key, { start, end: performance.now() });
      }),
    );
    await rec.next(isStatus("idle"));

    const slow = spans.get("ABC-1");
    const fast = spans.get("ABC-2");
    expect(slow && fast && fast.start < slow.end).toBe(true);
    expect(slow && fast && fast.end < slow.end).toBe(true);
    const results = (requests[2]?.context.messages ?? []).filter(
      (message): message is ToolResultMessage => message.role === "toolResult",
    );
    expect(results.slice(-3).map((message) => message.toolCallId)).toEqual(["slow", "fast", "file"]);
    expect(rec.events).toContainEqual({
      kind: "tool_call",
      callId: "slow",
      name: "jira_issue",
      input: { key: "ABC-1" },
      step: "Read the issues",
    });
  });
});

describe("calls started from the stream", () => {
  test("the leading reads start before the answer ends; a change and what follows it wait; results keep the model's order", async () => {
    await setup();
    const log: string[] = [];
    const answer = scriptedAnswer([
      textBlock("Looking first."),
      toolCallBlock("read", { path: "note.txt" }, { id: "r1" }),
      toolCallBlock("glob", { pattern: "*.txt" }, { id: "g1" }),
      toolCallBlock("write", { path: "out.txt", content: "written\n" }, { id: "w1" }),
      toolCallBlock("read", { path: "out.txt" }, { id: "r2" }),
    ]);
    const { llm, requests } = fakeLlm([answer, scriptedAnswer("Done.")]);
    const replay = llm.call.bind(llm);
    // The first answer streams event by event, and its message is ready only after its `done` event.
    llm.call = (request) => {
      const call = replay(request);
      if (requests.length > 1) return call;
      const ended = Promise.withResolvers<AssistantMessage>();
      const events = (async function* () {
        for (const event of eventsFor(answer)) {
          if (event.type === "toolcall_end") log.push(`end:${event.toolCall.id}`);
          if (event.type === "done") log.push("done");
          yield event;
        }
        ended.resolve(answer);
      })();
      return { ...call, events, result: () => ended.promise };
    };
    const rec = recorder();
    const sink = {
      ...rec.sink,
      emit(event: RunEvent) {
        if (event.kind === "tool_call") log.push(`call:${event.callId}`);
        rec.sink.emit(event);
      },
    };
    const handle = createVidarEngine(llm, () => ({
      gates: () => NO_GATES,
      controls: { approvals: "yolo" },
    })).start({ runId: "run-1", cwd: project, prompt: "Look, then write", model: "faux/faux-1" }, sink);
    handles.push(handle);
    await rec.next(isStatus("idle"));

    // Each read started when its call ended, before `done`; the write waited for the whole answer, and the
    // read after it waited for the write.
    expect(log).toEqual([
      "end:r1",
      "call:r1",
      "end:g1",
      "call:g1",
      "end:w1",
      "end:r2",
      "done",
      "call:w1",
      "call:r2",
    ]);
    const results = (requests[1]?.context.messages ?? []).filter(
      (message): message is ToolResultMessage => message.role === "toolResult",
    );
    expect(results.map((message) => message.toolCallId)).toEqual(["r1", "g1", "w1", "r2"]);
    expect(results.every((message) => !message.isError)).toBe(true);
    expect(results.at(-1) && resultText(results.at(-1) as ToolResultMessage)).toContain("written");
    // What the model said before its first call stays in front of that call on the timeline, once.
    const said = rec.events.findIndex((event) => event.kind === "message" && event.text === "Looking first.");
    const firstCall = rec.events.findIndex((event) => event.kind === "tool_call");
    expect(said).toBeGreaterThan(-1);
    expect(said).toBeLessThan(firstCall);
    expect(rec.events.filter((event) => event.kind === "message" && event.role === "assistant")).toHaveLength(
      2,
    );
  });
});

describe("cancelling one tool call", () => {
  test("a cancelled call reads as cancelled to the model; the read beside it keeps its output and the turn goes on", async () => {
    await setup();
    const started = Promise.withResolvers<void>();
    let heard: AbortSignal | undefined;
    // A tool that ends only on its signal, as an MCP server's call that would not answer.
    const mcp: McpAccess = {
      servers: () => [
        {
          id: "own-1",
          name: "Tracker",
          trust: "read",
          tools: [{ name: "search", inputSchema: { type: "object", properties: {} } }],
        },
      ],
      call(_server, _tool, _args, signal) {
        heard = signal;
        started.resolve();
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
        );
      },
    };
    const { llm, requests } = fakeLlm([
      scriptedAnswer(toolCallBlock("load_tools", { group: "mcp_tracker" }, { id: "l1" })),
      scriptedAnswer([
        toolCallBlock("call_tool", { tool: "mcp_tracker_search", arguments: {} }, { id: "c1" }),
        toolCallBlock("read", { path: "note.txt" }, { id: "r1" }),
      ]),
      scriptedAnswer("Went on without the search."),
    ]);
    const rec = recorder();
    const handle = createVidarEngine(llm, () => ({ mcp, gates: () => NO_GATES })).start(
      { runId: "run-1", cwd: project, prompt: "Search the tracker", model: "faux/faux-1" },
      rec.sink,
    );
    handles.push(handle);
    await started.promise;
    expect(await handle.cancelTool?.("c1")).toBe(true);
    await rec.next(isStatus("idle"));

    expect(heard?.aborted).toBe(true);
    // Once ended, the call cannot be cancelled again.
    expect(await handle.cancelTool?.("c1")).toBe(false);
    const results = (requests[2]?.context.messages ?? []).filter(
      (message): message is ToolResultMessage => message.role === "toolResult",
    );
    const cancelled = results.find((message) => message.toolCallId === "c1");
    const read = results.find((message) => message.toolCallId === "r1");
    expect(cancelled?.isError).toBe(true);
    expect(cancelled && resultText(cancelled)).toBe(CANCELLED_BY_USER);
    expect(read?.isError).toBe(false);
    expect(read && resultText(read)).toContain("beta");
    expect(rec.events).toContainEqual(
      expect.objectContaining({ kind: "tool_result", callId: "c1", ok: false, cancelled: true }),
    );
    expect(
      rec.events.find((event) => event.kind === "tool_result" && event.callId === "r1"),
    ).not.toHaveProperty("cancelled");
    // One turn: it went on to the model's next answer.
    expect(statuses(rec.events)).toEqual(["starting", "working", "idle"]);
    expect(rec.events.filter(isKind("message")).at(-1)).toMatchObject({
      text: "Went on without the search.",
    });
  });

  test("cancelling a task call stops its helper's model call", async () => {
    await setup();
    const asked = Promise.withResolvers<AbortSignal | undefined>();
    const { handle, rec, requests } = startRun([
      scriptedAnswer(
        toolCallBlock("task", { tasks: [{ name: "slow", prompt: "Take forever" }] }, { id: "t1" }),
      ),
      (request) => {
        asked.resolve(request.signal);
        // The helper's model never answers: only the cancel ends its call.
        return new Promise<AssistantMessage>(() => {});
      },
      scriptedAnswer("Went on."),
    ]);
    const signal = await asked.promise;
    expect(await handle.cancelTool?.("t1")).toBe(true);
    await rec.next(isStatus("idle"));

    expect(signal?.aborted).toBe(true);
    expect(requests).toHaveLength(3);
    const result = lastToolResult(requests[2]?.context.messages ?? []);
    expect(result).toMatchObject({ toolCallId: "t1", isError: true });
    expect(resultText(result)).toBe(CANCELLED_BY_USER);
  });
});

describe("the cached prefix (ADR 0062)", () => {
  test("system prompt and tools keep their bytes through a topic, YOLO and a new day, and each call extends the last", async () => {
    await setup();
    let clock = new Date("2026-12-14T21:00:00Z");
    let named: string | undefined;
    const topic: TopicAccess = {
      current: () => named,
      existing: () => ["Firmware OTA"],
      set: (name) => {
        named = name;
      },
    };
    const { llm, requests } = fakeLlm([
      // Turn 1: the plan and the topic, a read, the answer.
      scriptedAnswer([
        toolCallBlock(
          "todo",
          { items: [{ text: "Read note.txt", status: "done", proof: "read" }] },
          { id: "t1" },
        ),
        toolCallBlock("chat_topic", { topic: "Notes" }, { id: "n1" }),
      ]),
      scriptedAnswer(toolCallBlock("read", { path: "note.txt" }, { id: "r1" })),
      scriptedAnswer("It says alpha."),
      // Turn 2, switched to YOLO: the write runs unasked.
      scriptedAnswer(toolCallBlock("write", { path: "note.txt", content: "ALPHA\n" }, { id: "w1" })),
      scriptedAnswer("Written."),
      // Turn 3, the next day.
      scriptedAnswer("Still ALPHA."),
      // Turn 4, after a restart.
      scriptedAnswer("Yes."),
    ]);
    const changes: ConversationChange[] = [];
    const start = (history: Message[] = [], told?: ToldContext) => {
      const rec = recorder();
      const handle = startAgent(
        llm,
        {
          sessionId: "chat-1",
          cwd: project,
          model: "faux/faux-1",
          mode: "chat",
          topic,
          gates: () => NO_GATES,
          now: () => clock,
          history,
          ...(told === undefined ? {} : { told }),
        },
        { ...rec.sink, conversation: (change) => changes.push(change) },
      );
      handles.push(handle);
      return { handle, rec };
    };
    const turn = async (session: ReturnType<typeof start>, text: string, controls?: TurnControls) => {
      const from = session.rec.events.length;
      session.handle.send(text, controls);
      await session.rec.next(isStatus("idle"), from);
    };
    const lastUser = (request: CallRequest | undefined) =>
      String(request?.context.messages.findLast((message) => message.role === "user")?.content);

    const first = start();
    await turn(first, "Read note.txt and tell me what it says.");
    expect(named).toBe("Notes");
    await turn(first, "Make it upper case.", { approvals: "yolo" });
    clock = new Date("2026-12-15T08:00:00Z");
    await turn(first, "Is it still upper case", { approvals: "yolo" });
    await first.handle.stop();

    // A restart: the conversation comes back from what was stored, with what it was told.
    const stored: ChatHistoryItem[] = JSON.parse(JSON.stringify(changes)).map((payload: unknown) => ({
      role: "context",
      text: "",
      at: "",
      payload,
    }));
    const told = toldFrom(stored);
    expect(told).toEqual({ root: project, cwd: project, date: "2026-12-15", mode: "yolo" });
    const second = start(toModelMessages(stored), told);
    await turn(second, "Thanks, is that all", { approvals: "yolo" });

    expect(requests).toHaveLength(7);
    const [base] = requests;
    for (const request of requests) {
      expect(request.context.systemPrompt).toBe(base?.context.systemPrompt as string);
      expect(JSON.stringify(request.context.tools)).toBe(JSON.stringify(base?.context.tools));
      expect(request.context.toolChoice).toBeUndefined();
    }
    // Every call sends the last call's messages byte for byte, then appends.
    for (let index = 1; index < requests.length; index++) {
      const before = (requests[index - 1]?.context.messages ?? []).map((message) => JSON.stringify(message));
      const after = (requests[index]?.context.messages ?? []).map((message) => JSON.stringify(message));
      expect(after.length).toBeGreaterThan(before.length);
      expect(after.slice(0, before.length)).toEqual(before);
    }

    // What changed travels in front of the user's message that followed it, once.
    const opening = lastUser(requests[0]);
    expect(opening).toContain(`Working directory: ${project}`);
    expect(opening).toContain("Today's date: 2026-12-14");
    expect(opening).toContain("wait for the user's approval");
    expect(opening).toContain("This chat has no topic yet");
    expect(opening).toContain("Firmware OTA");
    const yolo = lastUser(requests[3]);
    expect(yolo).toContain("The user switched on YOLO");
    expect(yolo).not.toContain("Working directory");
    expect(yolo).not.toContain("Today's date");
    expect(yolo).not.toContain("no topic yet");
    expect(lastUser(requests[5])).toBe(
      "<system-reminder>\nToday's date: 2026-12-15\n</system-reminder>\n\nIs it still upper case",
    );
    expect(lastUser(requests[6])).toBe("Thanks, is that all");
  });
});
