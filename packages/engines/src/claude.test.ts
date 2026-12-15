import { describe, expect, test } from "bun:test";
import type { Options, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RunEvent } from "@vidar/protocol";
import {
  approvalSummary,
  ClaudeTranslator,
  claudePermission,
  createClaudeEngine,
  DECIDE_YOURSELF,
  PLAN_MODE_TEXT,
  type QueryFunction,
  truncate,
} from "./claude.ts";

// Trimmed frames recorded from Claude Code 2.1.329 (SDK 0.3.329) on Windows; only the fields the adapter reads.
const frame = (value: unknown) => value as SDKMessage;

const init = frame({ type: "system", subtype: "init", apiKeySource: "none", model: "claude-haiku-5-5" });
const toolUse = frame({
  type: "assistant",
  parent_tool_use_id: null,
  message: {
    content: [
      { type: "thinking", thinking: "" },
      {
        type: "tool_use",
        id: "toolu_01",
        name: "PowerShell",
        input: { command: "Set-Content -Path allowed.txt -Value hi", description: "Write hi" },
      },
    ],
  },
});
const toolResult = frame({
  type: "user",
  parent_tool_use_id: null,
  message: {
    role: "user",
    content: [
      {
        tool_use_id: "toolu_01",
        type: "tool_result",
        content: "(PowerShell completed with no output)",
        is_error: false,
      },
    ],
  },
});
const usage = (input: number, output: number, read: number, write: number, cost: number) => ({
  "claude-haiku-5-5": {
    inputTokens: input,
    outputTokens: output,
    cacheReadInputTokens: read,
    cacheCreationInputTokens: write,
    costUSD: cost,
    webSearchRequests: 0,
    contextWindow: 1000000,
  },
});
const result = (modelUsage: Record<string, unknown>, queued = 0) =>
  frame({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "ok",
    queued_turn_count: queued,
    errors: null,
    modelUsage,
  });

describe("ClaudeTranslator", () => {
  test("emits the model once, even though every turn starts with system/init", () => {
    const t = new ClaudeTranslator();
    expect(t.translate(init).events).toEqual([
      { kind: "model", model: "claude-haiku-5-5", provider: "anthropic" },
    ]);
    expect(t.translate(init).events).toEqual([]);
  });

  test("maps thinking, tool_use and tool_result blocks; empty thinking emits nothing", () => {
    const t = new ClaudeTranslator();
    expect(t.translate(toolUse).events).toEqual([
      {
        kind: "tool_call",
        callId: "toolu_01",
        name: "PowerShell",
        input: { command: "Set-Content -Path allowed.txt -Value hi", description: "Write hi" },
      },
    ]);
    expect(t.translate(toolResult).events).toEqual([
      { kind: "tool_result", callId: "toolu_01", ok: true, output: "(PowerShell completed with no output)" },
    ]);
    const thought = frame({
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        content: [
          { type: "thinking", thinking: "  The file is missing.\n" },
          { type: "text", text: "Creating it." },
        ],
      },
    });
    expect(t.translate(thought).events).toEqual([
      { kind: "thinking", text: "The file is missing." },
      { kind: "message", role: "assistant", text: "Creating it." },
    ]);
  });

  test("ignores subagent traffic", () => {
    const t = new ClaudeTranslator();
    const nested = frame({
      type: "assistant",
      parent_tool_use_id: "toolu_task",
      message: { content: [{ type: "text", text: "inside" }] },
    });
    expect(t.translate(nested).events).toEqual([]);
  });

  test("turns cumulative modelUsage into per-turn usage", () => {
    const t = new ClaudeTranslator();
    t.translate(init);
    const first = t.translate(result(usage(1181, 20, 18488, 12210, 0.003)));
    expect(first.turnEnded).toBe(true);
    expect(first.events).toEqual([
      {
        kind: "usage",
        model: "claude-haiku-5-5",
        provider: "anthropic",
        inputTokens: 1181,
        outputTokens: 20,
        cacheReadTokens: 18488,
        cacheWriteTokens: 12210,
        costUsd: 0.003,
        costIsEstimate: true,
      },
    ]);
    const second = t.translate(result(usage(1183, 66, 38285, 25797, 0.005)));
    expect(second.events).toMatchObject([
      { inputTokens: 2, outputTokens: 46, cacheReadTokens: 19797, cacheWriteTokens: 13587 },
    ]);
    expect(t.translate(result(usage(1183, 66, 38285, 25797, 0.005))).events).toEqual([]);
  });

  test("a result with queued follow-ups does not end the turn", () => {
    expect(new ClaudeTranslator().translate(result(usage(1, 1, 0, 0, 0), 1)).turnEnded).toBe(false);
  });

  test("an error result becomes an error event", () => {
    const failed = frame({
      type: "result",
      subtype: "error_max_turns",
      is_error: true,
      errors: ["Reached maximum number of turns"],
      modelUsage: {},
    });
    expect(new ClaudeTranslator().translate(failed).events).toEqual([
      { kind: "error", message: "Reached maximum number of turns" },
    ]);
  });
});

describe("approvalSummary", () => {
  test("prefers the command, path or url and keeps one line", () => {
    expect(approvalSummary({ command: "echo a\n  echo b", description: "two" })).toBe("echo a echo b");
    expect(approvalSummary({ file_path: "C:/x/a.ts", content: "..." })).toBe("C:/x/a.ts");
    expect(approvalSummary({ url: "https://example.com", prompt: "read" })).toBe("https://example.com");
    expect(approvalSummary({ other: 1 })).toBe('{"other":1}');
  });
});

test("truncate caps tool output", () => {
  expect(truncate("abc", 5)).toBe("abc");
  expect(truncate("abcdefgh", 5)).toBe("abcde\n… [3 more characters]");
});

/**
 * A scripted `query`: answers every prompt with init, one text block and a result, under one session id,
 * and records the options and prompts it got.
 */
function scriptedQuery(sessionId: string) {
  const calls: { options: Options | undefined; prompts: string[] }[] = [];
  const runQuery = ((params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => {
    const call = { options: params.options, prompts: [] as string[] };
    calls.push(call);
    async function* messages(): AsyncGenerator<SDKMessage> {
      for await (const prompt of params.prompt) {
        const text = prompt.message.content;
        call.prompts.push(typeof text === "string" ? text : JSON.stringify(text));
        yield frame({ ...init, session_id: sessionId });
        yield frame({
          type: "assistant",
          parent_tool_use_id: null,
          session_id: sessionId,
          message: { content: [{ type: "text", text: "Done." }] },
        });
        yield frame({ ...result({}), session_id: sessionId });
      }
    }
    return Object.assign(messages(), {
      interrupt: async () => {},
      close: () => {},
    }) as unknown as Query;
  }) as QueryFunction;
  return { runQuery, calls };
}

function sinkRecorder() {
  const events: RunEvent[] = [];
  const sessions: string[] = [];
  let idle: (() => void) | undefined;
  return {
    events,
    sessions,
    sink: {
      emit(event: RunEvent) {
        events.push(event);
        if (event.kind === "status" && event.status === "idle") idle?.();
      },
      raw() {},
      session: (ref: string) => sessions.push(ref),
    },
    idle: () => new Promise<void>((resolve) => (idle = resolve)),
  };
}

describe("Claude Code engine: resume", () => {
  test("reports the session id, resumes with it, and stops without a status of its own", async () => {
    const { runQuery, calls } = scriptedQuery("sess-1");
    const engine = createClaudeEngine(runQuery);
    const first = sinkRecorder();
    const idle = first.idle();
    const handle = engine.start({ runId: "r", cwd: ".", prompt: "Fix it" }, first.sink);
    await idle;
    await handle.stop();
    expect(first.sessions).toEqual(["sess-1"]);
    expect(calls[0]?.options?.resume).toBeUndefined();
    expect(first.events.filter((e) => e.kind === "status").map((e) => e.status)).toEqual([
      "starting",
      "working",
      "idle",
    ]);

    const second = sinkRecorder();
    const resumedIdle = second.idle();
    const resumed = engine.start(
      {
        runId: "r",
        cwd: ".",
        prompt: "And the tests?",
        resume: { session: "sess-1", context: [], transcript: [{ role: "user", text: "Fix it" }], turns: 1 },
      },
      second.sink,
    );
    await resumedIdle;
    await resumed.stop();
    expect(calls[1]?.options?.resume).toBe("sess-1");
    // Claude Code reloads the conversation itself: the prompt goes as it is.
    expect(calls[1]?.prompts).toEqual(["And the tests?"]);
    // The same session goes on, so nothing new is reported.
    expect(second.sessions).toEqual([]);
  });

  test("a run without a session (from before ADR 0018) retells its messages in front of the new one", async () => {
    const { runQuery, calls } = scriptedQuery("sess-2");
    const rec = sinkRecorder();
    const idle = rec.idle();
    const handle = createClaudeEngine(runQuery).start(
      {
        runId: "old",
        cwd: ".",
        prompt: "Go on",
        resume: {
          context: [],
          transcript: [
            { role: "user", text: "Fix it" },
            { role: "assistant", text: "Fixed." },
          ],
          turns: 1,
        },
      },
      rec.sink,
    );
    await idle;
    await handle.stop();
    expect(calls[0]?.options?.resume).toBeUndefined();
    expect(calls[0]?.prompts[0]).toContain("User: Fix it\n\nAgent: Fixed.");
    expect(calls[0]?.prompts[0]?.endsWith("Go on")).toBe(true);
    expect(rec.sessions).toEqual(["sess-2"]);
  });
});

describe("approval modes in Claude Code", () => {
  test("YOLO runs every call and turns questions back to the agent; write runs edits; always-ask asks", () => {
    expect(claudePermission("Bash", "yolo")).toEqual({ behavior: "allow" });
    expect(claudePermission("AskUserQuestion", "yolo")).toEqual({
      behavior: "deny",
      message: DECIDE_YOURSELF,
    });
    expect(claudePermission("Edit", "write")).toEqual({ behavior: "allow" });
    expect(claudePermission("Bash", "write")).toEqual({ behavior: "ask" });
    expect(claudePermission("Edit", "always-ask")).toEqual({ behavior: "ask" });
    expect(claudePermission("Edit", undefined)).toEqual({ behavior: "ask" });
  });

  test("plan mode refuses every change with why, and still lets the agent ask the user", () => {
    expect(claudePermission("Edit", "plan")).toEqual({ behavior: "deny", message: PLAN_MODE_TEXT });
    expect(claudePermission("Bash", "plan")).toEqual({ behavior: "deny", message: PLAN_MODE_TEXT });
    expect(claudePermission("AskUserQuestion", "plan")).toEqual({ behavior: "ask" });
  });
});
