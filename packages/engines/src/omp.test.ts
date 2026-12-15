import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunEvent } from "@vidar/protocol";
import { createOmpEngine, OmpTranslator, parseModelSelector } from "./omp.ts";
import type { RunStart } from "./types.ts";

// Frames recorded from omp 19.0.1 (`omp --mode rpc`), trimmed to the fields the adapter reads.
const usage = {
  input: 10,
  output: 42,
  cacheRead: 0,
  cacheWrite: 10875,
  totalTokens: 10927,
  cost: { input: 0.00001, output: 0.00021, cacheRead: 0, cacheWrite: 0.02175, total: 0.02197 },
};

function assistantEnd(content: unknown[], model = "claude-haiku-4-5", provider = "anthropic") {
  return {
    type: "message_end",
    messageId: "msg-2",
    message: { role: "assistant", content, provider, model, usage, stopReason: "stop", credentialId: 14 },
  };
}

describe("OmpTranslator.translate", () => {
  test("assistant message_end: model once, thinking, text, usage with cost", () => {
    const translator = new OmpTranslator();
    const frame = assistantEnd([
      { type: "thinking", thinking: "The user is asking…", thinkingSignature: "x" },
      { type: "text", text: "hello there" },
    ]);
    expect(translator.translate(frame, true)).toEqual([
      { kind: "model", model: "claude-haiku-4-5", provider: "anthropic" },
      { kind: "thinking", text: "The user is asking…" },
      { kind: "message", role: "assistant", text: "hello there" },
      {
        kind: "usage",
        model: "claude-haiku-4-5",
        provider: "anthropic",
        inputTokens: 10,
        outputTokens: 42,
        cacheReadTokens: 0,
        cacheWriteTokens: 10875,
        costUsd: 0.02197,
        costIsEstimate: true,
      },
    ]);
    // Same model again: no second `model` event.
    expect(translator.translate(frame).map((event) => event.kind)).toEqual(["thinking", "message", "usage"]);
  });

  test("a tool-call-only message yields usage but no message", () => {
    const translator = new OmpTranslator();
    const frame = assistantEnd([
      { type: "toolCall", id: "toolu_1", name: "read", arguments: { path: "note.txt" } },
    ]);
    expect(translator.translate(frame).map((event) => event.kind)).toEqual(["model", "usage"]);
  });

  test("user and toolResult message_end frames are ignored", () => {
    const translator = new OmpTranslator();
    const user = {
      type: "message_end",
      message: { role: "user", content: [{ type: "text", text: "hi" }] },
    };
    const toolResult = {
      type: "message_end",
      message: { role: "toolResult", toolCallId: "toolu_1", content: [{ type: "text", text: "x" }] },
    };
    expect(translator.translate(user)).toEqual([]);
    expect(translator.translate(toolResult)).toEqual([]);
  });

  test("tool execution start/end become tool_call/tool_result; denials are not ok", () => {
    const translator = new OmpTranslator();
    expect(
      translator.translate({
        type: "tool_execution_start",
        toolCallId: "toolu_1",
        toolName: "read",
        args: { path: "note.txt" },
      }),
    ).toEqual([{ kind: "tool_call", callId: "toolu_1", name: "read", input: { path: "note.txt" } }]);
    expect(
      translator.translate({
        type: "tool_execution_end",
        toolCallId: "toolu_1",
        toolName: "read",
        result: {
          content: [{ type: "text", text: "[note.txt#98E8]\n1:secret-word: pineapple" }],
          details: { totalLines: 1 },
        },
        isError: false,
      }),
    ).toEqual([
      {
        kind: "tool_result",
        callId: "toolu_1",
        ok: true,
        output: "[note.txt#98E8]\n1:secret-word: pineapple",
      },
    ]);
    expect(
      translator.translate({
        type: "tool_execution_end",
        toolCallId: "toolu_2",
        toolName: "bash",
        result: { content: [{ type: "text", text: "Tool call denied by user: bash" }], details: {} },
        isError: true,
      }),
    ).toEqual([
      { kind: "tool_result", callId: "toolu_2", ok: false, output: "Tool call denied by user: bash" },
    ]);
  });

  test("tool output is truncated to 4 KiB", () => {
    const translator = new OmpTranslator();
    const [event] = translator.translate({
      type: "tool_execution_end",
      toolCallId: "toolu_1",
      result: { content: [{ type: "text", text: "x".repeat(10_000) }] },
      isError: false,
    });
    expect(event?.kind === "tool_result" && event.output.startsWith("x".repeat(4096))).toBe(true);
    expect(event?.kind === "tool_result" && event.output.endsWith("[5904 more characters]")).toBe(true);
  });

  test("retry fallback reports the new model once, with the reason", () => {
    const translator = new OmpTranslator();
    translator.translate(assistantEnd([{ type: "text", text: "a" }], "claude-sonnet-4-5"));
    expect(
      translator.translate({
        type: "retry_fallback_applied",
        from: "anthropic/claude-sonnet-4-5:high",
        to: "openai/gpt-4o-mini",
        role: "default",
        reason: "provider returned error 503",
      }),
    ).toEqual([
      {
        kind: "model",
        model: "gpt-4o-mini",
        provider: "openai",
        reason: "fallback from anthropic/claude-sonnet-4-5:high: provider returned error 503",
      },
    ]);
    const after = translator.translate(assistantEnd([{ type: "text", text: "b" }], "gpt-4o-mini", "openai"));
    expect(after.map((event) => event.kind)).toEqual(["message", "usage"]);
  });
});

describe("parseModelSelector", () => {
  test("splits provider, keeps nested model paths, drops the thinking level", () => {
    expect(parseModelSelector("anthropic/claude-sonnet-4-5:high")).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
    });
    expect(parseModelSelector("openrouter/anthropic/claude-haiku-4.5")).toEqual({
      provider: "openrouter",
      model: "anthropic/claude-haiku-4.5",
    });
    expect(parseModelSelector("ollama/gpt-oss:20b")).toEqual({ provider: "ollama", model: "gpt-oss:20b" });
    expect(parseModelSelector("gpt-5")).toEqual({ model: "gpt-5" });
  });
});

describe("OmpTranslator.approval", () => {
  const select = {
    type: "extension_ui_request",
    id: "15d58eb720d7d1c1",
    method: "select",
    title: "Allow tool: bash\nCommand: echo approved-one > a.txt",
    options: ["Approve", "Approve bash for this session", "Deny"],
  };

  test("a tool approval select is tied to the running call and answers with the narrowest option", () => {
    const translator = new OmpTranslator();
    translator.translate({
      type: "tool_execution_start",
      toolCallId: "toolu_1",
      toolName: "bash",
      args: { command: "echo approved-one > a.txt" },
    });
    const approval = translator.approval(select);
    expect(approval?.tool).toBe("bash");
    expect(approval?.summary).toBe("Command: echo approved-one > a.txt");
    expect(approval?.input).toEqual({ command: "echo approved-one > a.txt" });
    expect(approval?.reply(true)).toEqual({ type: "extension_ui_response", id: select.id, value: "Approve" });
    expect(approval?.reply(false)).toEqual({ type: "extension_ui_response", id: select.id, value: "Deny" });
  });

  test("ask-and-remember prompts approve once, never a grant", () => {
    const translator = new OmpTranslator();
    const approval = translator.approval({
      ...select,
      title: "Allow tool: read\nPath: src/a.ts",
      options: ["Approve Directory: src", "Approve File", "Always Approve File", "Approve Once", "Deny"],
    });
    expect(approval?.reply(true)).toEqual({
      type: "extension_ui_response",
      id: select.id,
      value: "Approve Once",
    });
  });

  test("confirm dialogs answer with confirmed", () => {
    const translator = new OmpTranslator();
    const approval = translator.approval({
      type: "extension_ui_request",
      id: "123",
      method: "confirm",
      title: "Confirm",
      message: "Continue?",
    });
    expect(approval?.summary).toBe("Continue?");
    expect(approval?.reply(false)).toEqual({ type: "extension_ui_response", id: "123", confirmed: false });
  });

  test("other dialogs are not approvals", () => {
    const translator = new OmpTranslator();
    expect(translator.approval({ ...select, options: ["Postgres", "SQLite"] })).toBeUndefined();
    expect(
      translator.approval({ type: "extension_ui_request", id: "9", method: "input", title: "Name?" }),
    ).toBeUndefined();
  });
});

/**
 * A stand-in for `omp --mode rpc`: writes the arguments omp would get to the file named by its first
 * argument, says ready, reports a session file, and answers each prompt with one assistant message.
 */
const FAKE_OMP = `
const { writeFileSync } = require("node:fs");
const [argsFile, ...args] = process.argv.slice(2);
writeFileSync(argsFile, JSON.stringify(args));
const out = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
out({ type: "ready", protocolVersion: 1 });
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let i = buffer.indexOf("\\n"); i >= 0; i = buffer.indexOf("\\n")) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    const frame = JSON.parse(line);
    if (frame.type === "get_state") {
      out({ id: frame.id, type: "response", command: "get_state", success: true, data: { sessionFile: "C:/sessions/s1.jsonl" } });
    } else if (frame.type === "prompt") {
      out({ id: frame.id, type: "response", command: "prompt", success: true, data: {} });
      out({ type: "agent_start" });
      out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "echo: " + frame.message }] } });
      out({ type: "prompt_result", id: frame.id, status: "ok", sessionSettled: true });
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`;

describe("omp engine: sessions", () => {
  test("keeps the session, reports its file, resumes it with --resume, and stops without a status", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vidar-omp-"));
    try {
      const script = join(dir, "fake-omp.cjs");
      await writeFile(script, FAKE_OMP);
      const argsFile = join(dir, "args.json");
      const engine = createOmpEngine([process.execPath, script, argsFile]);

      const run = async (start: RunStart) => {
        const events: RunEvent[] = [];
        const sessions: string[] = [];
        const { promise: idle, resolve } = Promise.withResolvers<void>();
        const handle = engine.start(start, {
          emit(event) {
            events.push(event);
            if (event.kind === "status" && event.status === "idle") resolve();
          },
          raw() {},
          session: (ref) => sessions.push(ref),
        });
        await idle;
        await handle.stop();
        const args = JSON.parse(await readFile(argsFile, "utf8")) as string[];
        return { events, sessions, args };
      };

      const first = await run({ runId: "r", cwd: dir, prompt: "Hi" });
      expect(first.args).toEqual(["--mode", "rpc", "--allow-home"]);
      expect(first.sessions).toEqual(["C:/sessions/s1.jsonl"]);
      expect(first.events).toContainEqual({ kind: "message", role: "assistant", text: "echo: Hi" });
      expect(first.events.filter((e) => e.kind === "status").map((e) => e.status)).toEqual([
        "starting",
        "working",
        "idle",
      ]);

      const second = await run({
        runId: "r",
        cwd: dir,
        prompt: "Again",
        model: "anthropic/claude-haiku-4-5",
        resume: { session: "C:/sessions/s1.jsonl", context: [], transcript: [], turns: 1 },
      });
      expect(second.args).toEqual([
        "--mode",
        "rpc",
        "--allow-home",
        "--resume",
        "C:/sessions/s1.jsonl",
        "--model",
        "anthropic/claude-haiku-4-5",
      ]);
      expect(second.events).toContainEqual({ kind: "message", role: "assistant", text: "echo: Again" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
