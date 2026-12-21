/**
 * Wire-format tests: each protocol client talks to a local server that replays recorded streams, and the tests
 * check the events, the final message and the request the client sent. No real network.
 */
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { catalogModels, type ModelSpec, type WireApi } from "../catalog.ts";
import { classifyFailure } from "../failures.ts";
import type { AssistantMessage, AssistantMessageEvent, Context, Message } from "../messages.ts";
import { builtinProviders } from "../providers.ts";
import { anthropicBody, streamAnthropic } from "./anthropic.ts";
import type { WireRequest } from "./common.ts";
import { geminiBody, streamGemini } from "./google.ts";
import { BURST_WAIT_MS } from "./http.ts";
import { completionsBody, streamCompletions } from "./openai-completions.ts";
import { openAiCacheControls, responsesBody, streamResponses } from "./openai-responses.ts";
import { readSse } from "./sse.ts";

interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body: string;
}
interface Seen {
  path: string;
  headers: Headers;
  body: Record<string, unknown>;
}

let replies: Reply[] = [];
let seen: Seen[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    const body = (await request.json()) as Record<string, unknown>;
    seen.push({ path: `${url.pathname}${url.search}`, headers: request.headers, body });
    const reply = replies.shift() ?? { status: 500, body: "no reply scripted" };
    return new Response(reply.body, {
      status: reply.status ?? 200,
      headers: { "content-type": "text/event-stream", ...reply.headers },
    });
  },
});
const base = `http://127.0.0.1:${server.port}`;
afterAll(() => server.stop(true));
beforeEach(() => {
  replies = [];
  seen = [];
});

const sse = (events: (readonly [string | undefined, unknown])[]) =>
  events
    .map(
      ([name, data]) =>
        `${name ? `event: ${name}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`,
    )
    .join("");

function model(api: WireApi, overrides: Partial<ModelSpec> = {}): ModelSpec {
  return {
    id: "m-1",
    name: "M 1",
    api,
    contextWindow: 200_000,
    maxTokens: 8192,
    reasoning: true,
    images: true,
    prices: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    ...overrides,
  };
}

const userContext = (): Context => ({
  systemPrompt: "Be brief.",
  messages: [{ role: "user", content: "What is in a.txt?", timestamp: 1 }],
  tools: [
    {
      name: "read",
      description: "Reads a file",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  ],
});

function request(api: WireApi, extra: Partial<WireRequest> = {}): WireRequest {
  return {
    provider: "test",
    model: model(api),
    baseUrl: base,
    headers: { authorization: "Bearer secret" },
    context: userContext(),
    signal: new AbortController().signal,
    sessionId: "session-1",
    maxRetryDelayMs: 10_000,
    ...extra,
  };
}

/** The JSON body of the `index`th request. The shape is the test's claim; the expectations check it. */
function sentBody<T>(index: number): T {
  const body = seen[index]?.body;
  if (!body) throw new Error(`Request ${index} was not sent`);
  return body as T;
}

async function collect(stream: AsyncIterable<AssistantMessageEvent>) {
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) events.push(event);
  const last = events.at(-1);
  const message =
    last?.type === "done" ? last.message : last?.type === "error" ? last.error : (undefined as never);
  return { events, types: events.map((e) => e.type), message: message as AssistantMessage };
}

test("private selection never follows a redirect or reposts references to its destination", async () => {
  replies.push({ status: 307, headers: { location: `${base}/other` }, body: "moved" });
  const { message } = await collect(
    streamCompletions(
      request("openai-completions", {
        context: { ...userContext(), outputTokenLimit: 512, disallowRedirects: true },
      }),
    ),
  );
  expect(message.stopReason).toBe("error");
  expect(seen.map((entry) => entry.path)).toEqual(["/chat/completions"]);
  expect(seen[0]?.body.max_tokens).toBe(512);
});

describe("server-sent events", () => {
  test("lines split across chunks, CRLF, comments and multi-line data", async () => {
    const chunks = [": keep-alive\r\nevent: a\r\nda", "ta: one\r\ndata: two\r", "\n\r\ndata: last"];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });
    const events = [];
    for await (const event of readSse(body)) events.push(event);
    expect(events).toEqual([
      { event: "a", data: "one\ntwo" },
      { event: "message", data: "last" },
    ]);
  });
});

describe("Anthropic Messages", () => {
  const recorded = sse([
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_1",
          usage: {
            input_tokens: 12,
            cache_read_input_tokens: 1000,
            cache_creation_input_tokens: 500,
            cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 300 },
            output_tokens: 1,
          },
        },
      },
    ],
    ["ping", { type: "ping" }],
    [
      "content_block_start",
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    ],
    [
      "content_block_delta",
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "Need the file." },
      },
    ],
    [
      "content_block_delta",
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-abc" } },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "content_block_start",
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    ],
    [
      "content_block_delta",
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Reading " } },
    ],
    [
      "content_block_delta",
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "it." } },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 1 }],
    [
      "content_block_start",
      {
        type: "content_block_start",
        index: 2,
        content_block: { type: "tool_use", id: "toolu_1", name: "Read", input: {} },
      },
    ],
    [
      "content_block_delta",
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "input_json_delta", partial_json: '{"path":' },
      },
    ],
    [
      "content_block_delta",
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "input_json_delta", partial_json: '"a.txt"}' },
      },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 2 }],
    [
      "message_delta",
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 40 } },
    ],
    ["message_stop", { type: "message_stop" }],
  ]);

  test("streams thinking with its signature, text and a tool call, with cache usage priced", async () => {
    replies = [{ body: recorded }];
    const { types, message } = await collect(
      streamAnthropic({ ...request("anthropic-messages"), claudeCode: true }),
    );
    expect(types).toEqual([
      "start",
      "thinking_start",
      "thinking_delta",
      "thinking_end",
      "text_start",
      "text_delta",
      "text_delta",
      "text_end",
      "toolcall_start",
      "toolcall_delta",
      "toolcall_delta",
      "toolcall_end",
      "done",
    ]);
    expect(message.stopReason).toBe("toolUse");
    expect(message.responseId).toBe("msg_1");
    expect(message.content).toEqual([
      { type: "thinking", thinking: "Need the file.", thinkingSignature: "sig-abc" },
      { type: "text", text: "Reading it." },
      // Claude Code spells the tool "Read"; the caller gets its own name back.
      { type: "toolCall", id: "toolu_1", name: "read", arguments: { path: "a.txt" } },
    ]);
    expect(message.usage).toMatchObject({
      input: 12,
      output: 40,
      cacheRead: 1000,
      cacheWrite: 500,
      cacheWrite1h: 300,
    });
    // 12×3 + 40×15 + 1000×0.3 + 200×3.75 + 300×(2×3), per million.
    expect(message.usage.cost.total).toBeCloseTo((36 + 600 + 300 + 750 + 1800) / 1e6);

    const sent = seen[0];
    expect(sent?.path).toBe("/v1/messages");
    expect(sent?.headers.get("anthropic-version")).toBe("2023-06-01");
    const body = sentBody<{
      system: { text: string; cache_control?: unknown }[];
      messages: { content: { cache_control?: unknown }[] }[];
      tools: { name: string; input_schema: unknown }[];
      stream: boolean;
    }>(0);
    expect(body.stream).toBe(true);
    expect(body.system.map((b) => b.text)).toEqual([
      "You are Claude Code, Anthropic's official CLI for Claude.",
      "Be brief.",
    ]);
    // A subscription login caches for an hour, with a breakpoint after the tools, the system and the newest turn.
    const hour = { type: "ephemeral", ttl: "1h" };
    expect(body.system[1]?.cache_control).toEqual(hour);
    expect(body.messages[0]?.content.at(-1)?.cache_control).toEqual(hour);
    expect(body.tools[0]?.name).toBe("Read");
    expect((body.tools.at(-1) as { cache_control?: unknown } | undefined)?.cache_control).toEqual(hour);
  });

  test("a cache refresh sends the same request with max_tokens 0, unstreamed, and reports what it read", async () => {
    replies = [
      {
        body: JSON.stringify({
          id: "msg_w",
          content: [],
          stop_reason: "max_tokens",
          usage: {
            input_tokens: 3,
            output_tokens: 0,
            cache_read_input_tokens: 5000,
            cache_creation_input_tokens: 0,
          },
        }),
      },
    ];
    const plain = anthropicBody({ ...request("anthropic-messages"), claudeCode: true });
    const base = request("anthropic-messages");
    const { message } = await collect(
      streamAnthropic({ ...base, context: { ...base.context, cacheWarm: true }, claudeCode: true }),
    );
    expect(message.stopReason).toBe("length");
    expect(message.content).toEqual([]);
    expect(message.usage).toMatchObject({ input: 3, output: 0, cacheRead: 5000 });
    const sent = sentBody<Record<string, unknown>>(0);
    expect(sent.max_tokens).toBe(0);
    expect(sent.stream).toBe(false);
    // Everything the cache keys on is what the real request sends.
    for (const key of ["system", "messages", "tools", "model"]) expect(sent[key]).toEqual(plain[key]);
  });

  test("tools stream their input eagerly on Anthropic's own models only", () => {
    type Body = { tools: Record<string, unknown>[] };
    const eager = anthropicBody(
      request("anthropic-messages", { model: model("anthropic-messages", { eagerToolInput: true }) }),
    ) as unknown as Body;
    expect(eager.tools[0]?.eager_input_streaming).toBe(true);
    const relayed = anthropicBody(request("anthropic-messages")) as unknown as Body;
    expect(relayed.tools[0]).not.toHaveProperty("eager_input_streaming");
    // Anthropic's endpoint takes it for every model; a relay is not known to accept the field.
    expect(catalogModels("anthropic").every((spec) => spec.eagerToolInput === true)).toBe(true);
    expect(catalogModels("openrouter").some((spec) => spec.eagerToolInput === true)).toBe(false);
  });

  test("an API key keeps the 5-minute cache entry", () => {
    const body = anthropicBody(request("anthropic-messages")) as {
      system: { cache_control?: unknown }[];
      tools?: { cache_control?: unknown }[];
    };
    expect(body.system.at(-1)?.cache_control).toEqual({ type: "ephemeral" });
    expect(body.tools?.at(-1)?.cache_control ?? { type: "ephemeral" }).toEqual({ type: "ephemeral" });
  });

  describe("prompt-cache layout", () => {
    type WireBlock = { type: string; cache_control?: unknown };
    type Body = { system?: WireBlock[]; tools?: WireBlock[]; messages: { content: WireBlock[] }[] };
    const subscription = (context: Context): Body =>
      anthropicBody({
        ...request("anthropic-messages", { provider: "anthropic", context }),
        claudeCode: true,
      }) as unknown as Body;
    /** Every block of the body that may carry a breakpoint, in prefix order: tools, system, then messages. */
    const blocks = (body: Body): WireBlock[] => [
      ...(body.tools ?? []),
      ...(body.system ?? []),
      ...body.messages.flatMap((turn) => turn.content),
    ];
    const marks = (body: Body) => blocks(body).filter((block) => block.cache_control !== undefined);
    /** Positions of the message blocks that carry a breakpoint, counted over all turns' blocks. */
    const messageMarks = (body: Body) =>
      body.messages
        .flatMap((turn) => turn.content)
        .flatMap((block, index) => (block.cache_control === undefined ? [] : [index]));
    const unmarked = (body: Body) =>
      JSON.stringify(body.messages, (key, value) => (key === "cache_control" ? undefined : value));

    const answer = (content: AssistantMessage["content"]): AssistantMessage => ({
      role: "assistant",
      content,
      api: "anthropic-messages",
      provider: "anthropic",
      model: "m-1",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: 1,
    });
    const thought = (text: string) => ({
      type: "thinking" as const,
      thinking: text,
      thinkingSignature: "sig",
    });
    const call = (id: string) => ({ type: "toolCall" as const, id, name: "read", arguments: { path: id } });
    const result = (id: string): Message => ({
      role: "toolResult",
      toolCallId: id,
      toolName: "read",
      content: [{ type: "text", text: `contents of ${id}` }],
      isError: false,
      timestamp: 1,
    });
    /** One step of a tool loop: the model's answer with `calls` parallel tool calls, then their results. */
    const step = (name: string, calls: number): Message[] => {
      const ids = Array.from({ length: calls }, (_, index) => `${name}_${index}`);
      return [answer([thought(`Plan ${name}.`), ...ids.map(call)]), ...ids.map(result)];
    };

    test("a one-off call writes no cache entry, and a short one no hour-long entry", () => {
      const once = subscription({ ...userContext(), cacheLifetime: "none" });
      expect(marks(once)).toEqual([]);
      expect(JSON.stringify(once)).not.toContain("cache_control");

      const loop = { ...userContext(), messages: [...userContext().messages, ...step("a", 2)] };
      const short = subscription({ ...loop, cacheLifetime: "short" });
      expect(marks(short).length).toBeGreaterThan(0);
      for (const block of marks(short)) expect(block.cache_control).toEqual({ type: "ephemeral" });
      expect(JSON.stringify(short)).not.toContain('"ttl"');
    });

    test("the main loop keeps the hour-long entry on every breakpoint", () => {
      const loop = { ...userContext(), messages: [...userContext().messages, ...step("a", 2)] };
      for (const body of [subscription(loop), subscription({ ...loop, cacheLifetime: "long" })]) {
        expect(marks(body)).toHaveLength(4);
        for (const block of marks(body))
          expect(block.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
      }
    });

    test("a step of 25 new blocks still reads the previous call's newest entry", () => {
      const before = { ...userContext(), messages: [...userContext().messages, ...step("a", 1)] };
      // The model's answer: its thinking and 24 parallel calls (25 blocks), then 24 results.
      const after = { ...before, messages: [...before.messages, ...step("b", 24)] };
      const first = subscription(before);
      const second = subscription(after);

      // The earlier conversation is a byte-identical prefix of the later one.
      const earlier = unmarked(first);
      expect(unmarked(second).startsWith(earlier.slice(0, -1))).toBe(true);

      const previous = messageMarks(first).at(-1) as number;
      const now = messageMarks(second);
      expect(now.at(-1) as number).toBeGreaterThan(previous + 20);
      // Anthropic looks about 20 blocks back from a breakpoint: one sits within that of the previous entry.
      expect(now.some((at) => at > previous && at - previous <= 20)).toBe(true);

      // And the step after it reads this call's newest entry the same way.
      const third = subscription({ ...after, messages: [...after.messages, ...step("c", 3)] });
      const latest = now.at(-1) as number;
      expect(messageMarks(third).some((at) => at > latest && at - latest <= 20)).toBe(true);
    });

    test("never more than four breakpoints", () => {
      const conversations: Context[] = [
        userContext(),
        { ...userContext(), messages: [...userContext().messages, ...step("a", 1)] },
        {
          ...userContext(),
          messages: [...userContext().messages, ...step("a", 3), ...step("b", 30), ...step("c", 2)],
        },
      ];
      for (const context of conversations) {
        expect(marks(subscription(context)).length).toBeLessThanOrEqual(4);
        expect(
          marks(anthropicBody({ ...request("anthropic-messages"), context }) as unknown as Body).length,
        ).toBeLessThanOrEqual(4);
      }
    });

    test("thinking blocks are never marked", () => {
      // Interleaved thinking puts a thinking block where the second breakpoint would go (16 blocks in).
      const ids = Array.from({ length: 24 }, (_, index) => `t_${index}`);
      const messages: Message[] = [
        ...userContext().messages,
        ...step("a", 1),
        answer([
          thought("First."),
          ...ids.slice(0, 14).map(call),
          thought("Then."),
          ...ids.slice(14).map(call),
        ]),
        ...ids.map(result),
      ];
      const body = subscription({ ...userContext(), messages });
      const answerTurn = body.messages.at(-2)?.content ?? [];
      expect(answerTurn[15]?.type).toBe("thinking");
      expect(answerTurn[14]?.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
      for (const block of blocks(body)) {
        if (block.type === "thinking" || block.type === "redacted_thinking")
          expect(block.cache_control).toBeUndefined();
      }
      // A newest turn that is the model's answer ending in thinking is marked on the block before it.
      const trailing = subscription({
        ...userContext(),
        messages: [...userContext().messages, answer([{ type: "text", text: "Done." }, thought("Hm.")])],
      });
      expect(trailing.messages.at(-1)?.content.map((block) => block.cache_control)).toEqual([
        { type: "ephemeral", ttl: "1h" },
        undefined,
      ]);
    });
  });

  test("replays its own signed thinking and pairs tool results; reasoning of other models is dropped", async () => {
    replies = [{ body: recorded }];
    const first = await collect(streamAnthropic(request("anthropic-messages")));
    const foreign: AssistantMessage = { ...first.message, provider: "elsewhere" };
    const context: Context = {
      messages: [
        ...userContext().messages,
        first.message,
        {
          role: "toolResult",
          toolCallId: "toolu_1",
          toolName: "read",
          content: [{ type: "text", text: "hello" }],
          isError: false,
          timestamp: 2,
        },
        { role: "user", content: "Again", timestamp: 3 },
        foreign,
      ],
    };
    replies = [{ body: recorded }];
    await collect(streamAnthropic(request("anthropic-messages", { context })));
    const messages = sentBody<{ messages: { role: string; content: Record<string, unknown>[] }[] }>(
      1,
    ).messages;
    // The last answer's tool call never got a result, so it gets an error result: Anthropic rejects it otherwise.
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(messages[4]?.content[0]).toMatchObject({
      type: "tool_result",
      tool_use_id: "toolu_1",
      is_error: true,
    });
    expect(messages[1]?.content[0]).toEqual({
      type: "thinking",
      thinking: "Need the file.",
      signature: "sig-abc",
    });
    // The tool result and the next user message share one turn, the result first.
    expect(messages[2]?.content.map((b) => b.type)).toEqual(["tool_result", "text"]);
    expect(messages[3]?.content.map((b) => b.type)).toEqual(["text", "tool_use"]);
  });

  test("a 429 with retry-after fails at once with the status, body and wait", async () => {
    replies = [
      {
        status: 429,
        headers: { "retry-after": "120", "content-type": "application/json" },
        body: '{"type":"error","error":{"type":"rate_limit_error","message":"Number of requests exceeded"}}',
      },
    ];
    const { types, message } = await collect(streamAnthropic(request("anthropic-messages")));
    expect(types).toEqual(["error"]);
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toContain("429");
    expect(message.errorMessage).toContain("rate_limit_error");
    expect(message.errorMessage).toContain("[the server asked to wait 120s]");
    expect(classifyFailure(message, Date.now())).toMatchObject({ kind: "limit", retryAfterMs: 120_000 });
    expect(seen).toHaveLength(1);
  });

  test("a 429 while the plan has room locks briefly, not until the plan window resets", async () => {
    const fiveHoursOn = Math.floor(Date.now() / 1000) + 4 * 3600;
    replies = [
      {
        status: 429,
        headers: {
          "anthropic-ratelimit-unified-status": "allowed",
          "anthropic-ratelimit-unified-reset": String(fiveHoursOn),
          "anthropic-ratelimit-unified-5h-utilization": "0.2",
        },
        body: '{"type":"error","error":{"type":"rate_limit_error","message":"Error"}}',
      },
    ];
    const { message } = await collect(streamAnthropic(request("anthropic-messages")));
    expect(message.errorMessage).toContain(`[the server asked to wait ${BURST_WAIT_MS / 1000}s]`);
    expect(message.errorMessage).not.toContain("plan limit reached");
    expect(classifyFailure(message, Date.now())).toMatchObject({
      kind: "limit",
      retryAfterMs: BURST_WAIT_MS,
    });
    expect(seen).toHaveLength(1);
  });

  test("a 429 the plan rejected waits for that window's reset and names it", async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    replies = [
      {
        status: 429,
        headers: {
          "anthropic-ratelimit-unified-status": "rejected",
          "anthropic-ratelimit-unified-reset": String(resetsAt),
          "anthropic-ratelimit-unified-representative-claim": "seven_day",
        },
        body: '{"type":"error","error":{"type":"rate_limit_error","message":"Error"}}',
      },
    ];
    const { message } = await collect(streamAnthropic(request("anthropic-messages")));
    expect(message.errorMessage).toContain("[plan limit reached: seven_day]");
    const failure = classifyFailure(message, Date.now());
    expect(failure?.kind).toBe("limit");
    expect(failure?.kind === "limit" && failure.retryAfterMs).toBeGreaterThan(2.9 * 3600_000);
  });

  test("a brief 429 is sat out when no other account can take the call", async () => {
    replies = [
      {
        status: 429,
        headers: { "anthropic-ratelimit-unified-status": "allowed", "retry-after": "0" },
        body: '{"type":"error","error":{"type":"rate_limit_error","message":"Error"}}',
      },
      { body: recorded },
    ];
    const { message } = await collect(
      streamAnthropic(request("anthropic-messages", { maxRetryDelayMs: 60_000 })),
    );
    expect(message.stopReason).toBe("toolUse");
    expect(seen).toHaveLength(2);
  });

  test("a short overload is retried before anything streams", async () => {
    replies = [
      {
        status: 529,
        headers: { "retry-after": "0" },
        body: '{"type":"error","error":{"type":"overloaded_error"}}',
      },
      { body: recorded },
    ];
    const { message } = await collect(streamAnthropic(request("anthropic-messages")));
    expect(message.stopReason).toBe("toolUse");
    expect(seen).toHaveLength(2);
  });

  test("an error event mid-stream ends the answer with the provider's error", async () => {
    replies = [
      {
        body: sse([
          [
            "message_start",
            { type: "message_start", message: { id: "m", usage: { input_tokens: 1, output_tokens: 0 } } },
          ],
          ["error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }],
        ]),
      },
    ];
    const { message } = await collect(streamAnthropic(request("anthropic-messages")));
    expect(message.stopReason).toBe("error");
    expect(classifyFailure(message, Date.now())).toMatchObject({ kind: "limit", reason: "is overloaded" });
  });

  test("aborting ends the call as aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { message } = await collect(
      streamAnthropic(request("anthropic-messages", { signal: controller.signal })),
    );
    expect(message.stopReason).toBe("aborted");
  });
});

describe("OpenAI-compatible Chat Completions", () => {
  const chunk = (delta: object, extra: object = {}) =>
    [undefined, { id: "chatcmpl-1", choices: [{ index: 0, delta, finish_reason: null }], ...extra }] as const;
  const recorded = sse([
    chunk({ role: "assistant", reasoning_content: "Think " }),
    chunk({ reasoning_content: "first." }),
    chunk({ content: "Looking." }),
    chunk({
      tool_calls: [
        { index: 0, id: "call_1", type: "function", function: { name: "read", arguments: '{"pa' } },
      ],
    }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }] }),
    [undefined, { id: "chatcmpl-1", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }],
    [
      undefined,
      {
        id: "chatcmpl-1",
        choices: [],
        usage: {
          prompt_tokens: 1200,
          completion_tokens: 50,
          prompt_tokens_details: { cached_tokens: 1000 },
          completion_tokens_details: { reasoning_tokens: 20 },
        },
      },
    ],
    [undefined, "[DONE]"],
  ]);

  test("streams reasoning, text and a tool call split over chunks, with cached tokens", async () => {
    replies = [{ body: recorded }];
    const { message } = await collect(streamCompletions(request("openai-completions")));
    expect(message.stopReason).toBe("toolUse");
    expect(message.content).toEqual([
      { type: "thinking", thinking: "Think first." },
      { type: "text", text: "Looking." },
      { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a.txt" } },
    ]);
    expect(message.usage).toMatchObject({
      input: 200,
      output: 50,
      cacheRead: 1000,
      cacheWrite: 0,
      reasoning: 20,
    });
    const body = sentBody<{ messages: { role: string }[]; stream_options: unknown; tools: unknown[] }>(0);
    expect(seen[0]?.path).toBe("/chat/completions");
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(body.tools).toHaveLength(1);
  });

  test("replays reasoning_content and sends tool results as tool messages", async () => {
    replies = [{ body: recorded }];
    const first = await collect(streamCompletions(request("openai-completions", {})));
    replies = [{ body: recorded }];
    const context: Context = {
      messages: [
        ...userContext().messages,
        first.message,
        {
          role: "toolResult",
          toolCallId: "call_1",
          toolName: "read",
          content: [{ type: "text", text: "hello" }],
          isError: false,
          timestamp: 2,
        },
      ],
    };
    await collect(
      streamCompletions({ ...request("openai-completions", { context }), replayReasoning: true }),
    );
    const messages = sentBody<{ messages: Record<string, unknown>[] }>(1).messages;
    expect(messages[1]).toEqual({
      role: "assistant",
      content: "Looking.",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } },
      ],
      reasoning_content: "Think first.",
    });
    expect(messages[2]).toEqual({ role: "tool", tool_call_id: "call_1", content: "hello" });
  });

  test("an error object mid-stream fails the call with the provider's code", async () => {
    replies = [
      {
        body: sse([
          chunk({ content: "Hi" }),
          [undefined, { error: { code: 429, message: "Rate limit exceeded upstream" } }],
        ]),
      },
    ];
    const { message } = await collect(streamCompletions(request("openai-completions")));
    expect(message.stopReason).toBe("error");
    expect(message.content).toEqual([{ type: "text", text: "Hi" }]);
    expect(classifyFailure(message, Date.now())?.kind).toBe("limit");
  });

  test("an HTTP 401 is an auth failure", async () => {
    replies = [
      {
        status: 401,
        body: '{"error":{"message":"Incorrect API key provided","type":"invalid_request_error"}}',
      },
    ];
    const { message } = await collect(streamCompletions(request("openai-completions")));
    expect(classifyFailure(message, Date.now())?.kind).toBe("auth");
  });
});

describe("OpenAI Responses", () => {
  const recorded = sse([
    ["response.created", { type: "response.created", response: { id: "resp_1" } }],
    [
      "response.output_item.added",
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { type: "reasoning", id: "rs_1", summary: [] },
      },
    ],
    [
      "response.reasoning_summary_part.added",
      { type: "response.reasoning_summary_part.added", item_id: "rs_1", summary_index: 0 },
    ],
    [
      "response.reasoning_summary_text.delta",
      { type: "response.reasoning_summary_text.delta", item_id: "rs_1", delta: "Plan." },
    ],
    [
      "response.output_item.done",
      {
        type: "response.output_item.done",
        output_index: 0,
        item: {
          type: "reasoning",
          id: "rs_1",
          summary: [{ type: "summary_text", text: "Plan." }],
          encrypted_content: "enc-xyz",
        },
      },
    ],
    [
      "response.output_item.added",
      {
        type: "response.output_item.added",
        output_index: 1,
        item: { type: "message", id: "msg_1", role: "assistant", content: [] },
      },
    ],
    [
      "response.output_text.delta",
      { type: "response.output_text.delta", item_id: "msg_1", delta: "Reading." },
    ],
    [
      "response.output_item.done",
      { type: "response.output_item.done", output_index: 1, item: { type: "message", id: "msg_1" } },
    ],
    [
      "response.output_item.added",
      {
        type: "response.output_item.added",
        output_index: 2,
        item: { type: "function_call", id: "fc_1", call_id: "call_9", name: "read", arguments: "" },
      },
    ],
    [
      "response.function_call_arguments.delta",
      { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '{"path":"a.txt"}' },
    ],
    [
      "response.output_item.done",
      {
        type: "response.output_item.done",
        output_index: 2,
        item: {
          type: "function_call",
          id: "fc_1",
          call_id: "call_9",
          name: "read",
          arguments: '{"path":"a.txt"}',
        },
      },
    ],
    [
      "response.completed",
      {
        type: "response.completed",
        response: {
          id: "resp_1",
          status: "completed",
          usage: {
            input_tokens: 900,
            input_tokens_details: { cached_tokens: 600 },
            output_tokens: 70,
            output_tokens_details: { reasoning_tokens: 30 },
          },
        },
      },
    ],
  ]);

  test("streams reasoning, text and a function call, keeping what must go back", async () => {
    replies = [{ body: recorded }];
    const { message } = await collect(streamResponses(request("openai-responses")));
    expect(message.stopReason).toBe("toolUse");
    expect(message.responseId).toBe("resp_1");
    expect(message.usage).toMatchObject({ input: 300, cacheRead: 600, output: 70, reasoning: 30 });
    const [thinking, text, call] = message.content;
    expect(thinking).toMatchObject({ type: "thinking", thinking: "Plan." });
    // Each block keeps its whole output item, less the text and arguments the block itself holds.
    const kept = (signature: string | undefined): unknown => JSON.parse(signature ?? "null");
    expect(kept(thinking?.type === "thinking" ? thinking.thinkingSignature : undefined)).toEqual({
      type: "reasoning",
      id: "rs_1",
      summary: [{ type: "summary_text", text: "Plan." }],
      encrypted_content: "enc-xyz",
    });
    expect(text).toMatchObject({ type: "text", text: "Reading." });
    expect(kept(text?.type === "text" ? text.textSignature : undefined)).toEqual({
      type: "message",
      id: "msg_1",
    });
    expect(call).toMatchObject({
      type: "toolCall",
      id: "call_9",
      name: "read",
      arguments: { path: "a.txt" },
    });
    expect(kept(call?.type === "toolCall" ? call.thoughtSignature : undefined)).toEqual({
      type: "function_call",
      id: "fc_1",
      call_id: "call_9",
      name: "read",
    });

    const body = sentBody<Record<string, unknown>>(0);
    expect(seen[0]?.path).toBe("/responses");
    expect(body).toMatchObject({ instructions: "Be brief.", store: false, prompt_cache_key: "session-1" });
    expect(body.include).toEqual(["reasoning.encrypted_content"]);
  });

  test("OpenAI's cache controls only from GPT-5.6, on OpenAI's own API", () => {
    expect(openAiCacheControls("openai", "gpt-5.6-sol")).toBe(true);
    expect(openAiCacheControls("openai", "gpt-6-astra")).toBe(true);
    expect(openAiCacheControls("openai", "gpt-6.2")).toBe(true);
    expect(openAiCacheControls("openai", "gpt-5.5")).toBe(false);
    expect(openAiCacheControls("openai", "gpt-5")).toBe(false);
    expect(openAiCacheControls("openai", "o4-mini")).toBe(false);
    expect(openAiCacheControls("github-copilot", "gpt-6-astra")).toBe(false);
    expect(openAiCacheControls("openai", "gpt-6-astra", true)).toBe(false);
  });

  test("GPT-5.6+: the system prompt is a developer message with a breakpoint, and implicit caching is asked for", () => {
    const sent = responsesBody({
      ...request("openai-responses"),
      provider: "openai",
      model: model("openai-responses", { id: "gpt-6-astra" }),
    });
    expect(sent.instructions).toBeUndefined();
    expect(sent.prompt_cache_options).toEqual({ mode: "implicit", ttl: "30m" });
    expect((sent.input as unknown[])[0]).toEqual({
      role: "developer",
      content: [{ type: "input_text", text: "Be brief.", prompt_cache_breakpoint: { mode: "explicit" } }],
    });
    expect((sent.input as unknown[])[1]).toMatchObject({ role: "user" });
    // Earlier models and other providers keep the request as it was.
    const older = responsesBody({
      ...request("openai-responses"),
      provider: "openai",
      model: model("openai-responses", { id: "gpt-5.5" }),
    });
    expect(older).toMatchObject({ instructions: "Be brief." });
    expect(older.prompt_cache_options).toBeUndefined();
  });

  test("cache writes are counted apart from new input, with the documented lifetime", async () => {
    replies = [
      {
        body: sse([
          [
            "response.completed",
            {
              type: "response.completed",
              response: {
                id: "resp_2",
                status: "completed",
                usage: {
                  input_tokens: 15_000,
                  input_tokens_details: { cached_tokens: 12_000, cache_write_tokens: 3_000 },
                  output_tokens: 10,
                },
              },
            },
          ],
        ]),
      },
    ];
    const { message } = await collect(
      streamResponses({
        ...request("openai-responses"),
        provider: "openai",
        model: model("openai-responses", { id: "gpt-5.6-sol" }),
      }),
    );
    expect(message.usage).toMatchObject({
      input: 0,
      cacheRead: 12_000,
      cacheWrite: 3_000,
      cacheTtlMs: 30 * 60_000,
    });
  });

  test("a GPT-5.6+ cache refresh is the same request, unstreamed, with the smallest answer", async () => {
    replies = [
      {
        body: JSON.stringify({
          id: "resp_w",
          status: "incomplete",
          usage: { input_tokens: 9_000, input_tokens_details: { cached_tokens: 8_960 }, output_tokens: 16 },
        }),
        headers: { "content-type": "application/json" },
      },
    ];
    const warm = {
      ...request("openai-responses"),
      provider: "openai",
      model: model("openai-responses", { id: "gpt-5.6-sol" }),
    };
    const plain = responsesBody(warm);
    const { message } = await collect(
      streamResponses({ ...warm, context: { ...warm.context, cacheWarm: true } }),
    );
    expect(message.stopReason).toBe("length");
    expect(message.usage).toMatchObject({ cacheRead: 8_960, input: 40, cacheTtlMs: 30 * 60_000 });
    const sent = sentBody<Record<string, unknown>>(0);
    expect(sent.stream).toBe(false);
    expect(sent.max_output_tokens).toBe(16);
    // Everything the cache keys on is what the real request sends.
    for (const key of ["model", "input", "tools", "reasoning", "prompt_cache_options"])
      expect(sent[key]).toEqual(plain[key]);
  });

  test("replays encrypted reasoning and function calls with their outputs", async () => {
    replies = [{ body: recorded }];
    const first = await collect(streamResponses(request("openai-responses")));
    const context: Context = {
      messages: [
        ...userContext().messages,
        first.message,
        {
          role: "toolResult",
          toolCallId: "call_9",
          toolName: "read",
          content: [{ type: "text", text: "hello" }],
          isError: false,
          timestamp: 2,
        },
      ],
    };
    replies = [{ body: recorded }];
    await collect(streamResponses(request("openai-responses", { context })));
    const input = sentBody<{ input: Record<string, unknown>[] }>(1).input;
    expect(input.map((item) => item.type ?? item.role)).toEqual([
      "user",
      "reasoning",
      "message",
      "function_call",
      "function_call_output",
    ]);
    expect(input[1]).toMatchObject({ id: "rs_1", encrypted_content: "enc-xyz" });
    expect(input[3]).toMatchObject({ id: "fc_1", call_id: "call_9", arguments: '{"path":"a.txt"}' });
    expect(input[4]).toEqual({ type: "function_call_output", call_id: "call_9", output: "hello" });
  });

  /**
   * A streamed answer made of these output items, each sent whole when done, as OpenAI streams them; a message
   * item's text streams as `text`. Calls get their arguments whole at the end only.
   */
  const answer = (id: string, items: Record<string, unknown>[], text = "") =>
    sse([
      ["response.created", { type: "response.created", response: { id } }],
      ...items.flatMap((item, index) => [
        [
          "response.output_item.added",
          {
            type: "response.output_item.added",
            output_index: index,
            item: { ...item, content: [], arguments: "" },
          },
        ] as const,
        ...(item.type === "message"
          ? [
              [
                "response.output_text.delta",
                { type: "response.output_text.delta", item_id: item.id, delta: text },
              ] as const,
            ]
          : []),
        [
          "response.output_item.done",
          { type: "response.output_item.done", output_index: index, item },
        ] as const,
      ]),
      [
        "response.completed",
        {
          type: "response.completed",
          response: { id, status: "completed", usage: { input_tokens: 1, output_tokens: 1 } },
        },
      ],
    ]);
  const readResult = (callId: string, text: string): Message => ({
    role: "toolResult",
    toolCallId: callId,
    toolName: "read",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 2,
  });

  test("each call's input is the last call's input plus what came since, items as the server wrote them", async () => {
    const astra: WireRequest = {
      ...request("openai-responses"),
      provider: "openai",
      model: model("openai-responses", { id: "gpt-6.3-astra" }),
      context: { ...userContext(), thinking: "high" },
    };
    const reasoning1 = { id: "rs_1", type: "reasoning", summary: [], encrypted_content: "enc-1" };
    const message1 = {
      id: "msg_1",
      type: "message",
      status: "completed",
      phase: "commentary",
      content: [{ type: "output_text", annotations: [], logprobs: [], text: "Reading a.txt." }],
      role: "assistant",
    };
    // Spaced as the model wrote it; re-serializing the parsed arguments would not give these bytes back.
    const call1 = {
      id: "fc_1",
      type: "function_call",
      status: "completed",
      arguments: '{"path": "a.txt"}',
      call_id: "call_1",
      name: "read",
    };
    const reasoning2 = {
      id: "rs_2",
      type: "reasoning",
      summary: [],
      encrypted_content: "enc-2",
      status: "completed",
    };
    const call2 = {
      id: "fc_2",
      type: "function_call",
      status: "completed",
      arguments: '{"path":"b.txt"}',
      call_id: "call_2",
      name: "read",
    };
    replies = [
      { body: answer("resp_1", [reasoning1, message1, call1], "Reading a.txt.") },
      { body: answer("resp_2", [reasoning2, call2]) },
      { body: answer("resp_3", []) },
    ];
    const history: Message[] = [...astra.context.messages];
    const first = await collect(streamResponses(astra));
    history.push(first.message, readResult("call_1", "alpha"));
    const second = await collect(
      streamResponses({ ...astra, context: { ...astra.context, messages: [...history] } }),
    );
    history.push(second.message, readResult("call_2", "beta"));
    await collect(streamResponses({ ...astra, context: { ...astra.context, messages: [...history] } }));

    const bodies = [0, 1, 2].map((index) => sentBody<{ input: Record<string, unknown>[] }>(index));
    const inputs = bodies.map((body) => JSON.stringify(body.input));
    // The bytes the cache matched last call come first again, unchanged.
    for (const index of [1, 2])
      expect(inputs[index]?.startsWith(`${inputs[index - 1]?.slice(0, -1)},`)).toBe(true);
    // Nothing else the cache keys on moves between calls: tools, reasoning, include, cache options, key.
    const rest = bodies.map(({ input: _input, ...others }) => JSON.stringify(others));
    expect(rest[1]).toBe(rest[0] as string);
    expect(rest[2]).toBe(rest[0] as string);

    const input = bodies[2]?.input ?? [];
    expect(input.map((item) => item.type ?? item.role)).toEqual([
      "developer",
      "user",
      "reasoning",
      "message",
      "function_call",
      "function_call_output",
      "reasoning",
      "function_call",
      "function_call_output",
    ]);
    // Reasoning goes back exactly as returned: id, encryption and `status` when the server gave one.
    expect(input[2]).toEqual(reasoning1);
    expect(input[6]).toEqual(reasoning2);
    // Messages keep their id, `status` and `phase`; calls their id, `status` and the arguments' own bytes.
    expect(input[3]).toEqual({
      type: "message",
      role: "assistant",
      status: "completed",
      id: "msg_1",
      phase: "commentary",
      content: [{ type: "output_text", text: "Reading a.txt.", annotations: [] }],
    });
    expect(input[4]).toEqual(call1);
    expect(input[7]).toEqual(call2);
  });

  test("another model's answer goes back as new items: no ids or reasoning, calls still with `status`", async () => {
    replies = [
      {
        body: answer("resp_1", [
          { id: "rs_1", type: "reasoning", summary: [], encrypted_content: "e" },
          {
            id: "fc_1",
            type: "function_call",
            status: "completed",
            arguments: '{"path": "a.txt"}',
            call_id: "call_1",
            name: "read",
          },
        ]),
      },
    ];
    const { message } = await collect(streamResponses(request("openai-responses")));
    const sent = responsesBody(
      request("openai-responses", {
        model: model("openai-responses", { id: "m-2" }),
        context: {
          ...userContext(),
          messages: [...userContext().messages, message, readResult("call_1", "x")],
        },
      }),
    );
    expect((sent.input as unknown[]).slice(1)).toEqual([
      {
        type: "function_call",
        status: "completed",
        call_id: "call_1",
        name: "read",
        arguments: '{"path":"a.txt"}',
      },
      { type: "function_call_output", call_id: "call_1", output: "x" },
    ]);
  });

  test("a ChatGPT sign-in sends the cache key as `session-id` too, and no cache controls", async () => {
    const realFetch = globalThis.fetch;
    const redirect = spyOn(globalThis, "fetch").mockImplementation(((
      _url: string | URL | Request,
      init?: RequestInit,
    ) => realFetch(`${base}/responses`, init)) as typeof fetch);
    replies = [{ body: answer("resp_1", []) }];
    const openai = builtinProviders().find((provider) => provider.id === "openai");
    if (!openai) throw new Error("No OpenAI provider");
    try {
      await collect(
        openai.stream({
          model: model("openai-responses", { id: "gpt-6.3-astra" }),
          context: { ...userContext(), cacheKey: "chat-1:helpers" },
          credential: { type: "oauth", access: "token", refresh: "refresh", expires: Date.now() + 60_000 },
          signal: new AbortController().signal,
          sessionId: "chat-1",
          maxRetryDelayMs: 0,
        }),
      );
    } finally {
      redirect.mockRestore();
    }
    expect(seen[0]?.headers.get("session-id")).toBe("chat-1:helpers");
    const sent = sentBody<Record<string, unknown>>(0);
    expect(sent.prompt_cache_key).toBe("chat-1:helpers");
    // ChatGPT answers `prompt_cache_options` with 400 "not supported on this model", GPT-6.3 Astra included.
    expect(sent.prompt_cache_options).toBeUndefined();
    expect(JSON.stringify(sent.input)).not.toContain("prompt_cache_breakpoint");
  });

  test("a failed response carries the provider's code and message", async () => {
    replies = [
      {
        body: sse([
          ["response.created", { type: "response.created", response: { id: "r" } }],
          [
            "response.failed",
            {
              type: "response.failed",
              response: {
                error: {
                  code: "rate_limit_exceeded",
                  message: "Rate limit reached. Please try again in 6m0s.",
                },
              },
            },
          ],
        ]),
      },
    ];
    const { message } = await collect(streamResponses(request("openai-responses")));
    expect(message.errorMessage).toBe("rate_limit_exceeded: Rate limit reached. Please try again in 6m0s.");
    expect(classifyFailure(message, Date.now())).toMatchObject({ kind: "limit", retryAfterMs: 360_000 });
  });
});

describe("Google Gemini", () => {
  const recorded = sse([
    [
      undefined,
      {
        responseId: "g-1",
        candidates: [
          { content: { role: "model", parts: [{ text: "Let me ", thoughtSignature: "sig-text" }] } },
        ],
      },
    ],
    [undefined, { candidates: [{ content: { role: "model", parts: [{ text: "look." }] } }] }],
    [
      undefined,
      {
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                { functionCall: { name: "read", args: { path: "a.txt" } }, thoughtSignature: "sig-call" },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 500,
          cachedContentTokenCount: 100,
          candidatesTokenCount: 30,
          thoughtsTokenCount: 12,
        },
      },
    ],
  ]);

  test("streams text and a function call with their thought signatures", async () => {
    replies = [{ body: recorded }];
    const { message } = await collect(
      streamGemini(request("google-generative-ai", { headers: { "x-goog-api-key": "k" } })),
    );
    expect(message.stopReason).toBe("toolUse");
    expect(message.content[0]).toEqual({ type: "text", text: "Let me look.", textSignature: "sig-text" });
    expect(message.content[1]).toMatchObject({
      type: "toolCall",
      name: "read",
      arguments: { path: "a.txt" },
      thoughtSignature: "sig-call",
    });
    expect(message.usage).toMatchObject({ input: 400, cacheRead: 100, output: 42, reasoning: 12 });
    expect(seen[0]?.path).toBe("/models/m-1:streamGenerateContent?alt=sse");
    expect(seen[0]?.headers.get("x-goog-api-key")).toBe("k");
    const body = sentBody<{
      systemInstruction: unknown;
      tools: { functionDeclarations: unknown[] }[];
    }>(0);
    expect(body.systemInstruction).toEqual({ parts: [{ text: "Be brief." }] });
    expect(body.tools[0]?.functionDeclarations).toHaveLength(1);
  });

  test("sends signatures back on their parts; calls from other models get the placeholder", async () => {
    replies = [{ body: recorded }];
    const first = await collect(streamGemini(request("google-generative-ai")));
    const call = first.message.content[1];
    const toolCallId = call?.type === "toolCall" ? call.id : "";
    const result = {
      role: "toolResult" as const,
      toolCallId,
      toolName: "read",
      content: [{ type: "text" as const, text: "hello" }],
      isError: false,
      timestamp: 2,
    };
    const context: Context = {
      messages: [
        ...userContext().messages,
        first.message,
        result,
        { ...first.message, provider: "other" },
        result,
      ],
    };
    replies = [{ body: recorded }];
    await collect(streamGemini(request("google-generative-ai", { context })));
    const contents = sentBody<{ contents: { role: string; parts: Record<string, unknown>[] }[] }>(1).contents;
    expect(contents.map((c) => c.role)).toEqual(["user", "model", "user", "model", "user"]);
    expect(contents[1]?.parts).toEqual([
      { text: "Let me look.", thoughtSignature: "sig-text" },
      { functionCall: { name: "read", args: { path: "a.txt" } }, thoughtSignature: "sig-call" },
    ]);
    expect(contents[2]?.parts[0]).toEqual({
      functionResponse: { name: "read", response: { output: "hello" } },
    });
    expect(contents[3]?.parts[1]?.thoughtSignature).toBe("skip_thought_signature_validator");
  });

  test("a quota error keeps Google's retry delay", async () => {
    replies = [
      {
        status: 429,
        body: '{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"34s"}]}}',
      },
    ];
    const { message } = await collect(streamGemini(request("google-generative-ai", { maxRetryDelayMs: 0 })));
    expect(classifyFailure(message, Date.now())).toMatchObject({ kind: "limit", retryAfterMs: 34_000 });
  });
});

describe("thinking effort", () => {
  const thinking = (api: WireApi, provider: string, overrides: Partial<ModelSpec> = {}) =>
    request(api, {
      provider,
      model: model(api, overrides),
      context: { ...userContext(), thinking: "medium" },
    });

  test("each wire carries the effort in its own field", () => {
    expect(responsesBody(thinking("openai-responses", "openai", { id: "gpt-5.4" })).reasoning).toEqual({
      effort: "medium",
    });
    expect(completionsBody(thinking("openai-completions", "openrouter")).reasoning).toEqual({
      effort: "medium",
    });
    expect(geminiBody(thinking("google-generative-ai", "google", { id: "gemini-2.5-pro" }))).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingBudget: 4096 } },
    });
    expect(anthropicBody(thinking("anthropic-messages", "anthropic", { id: "claude-opus-5" }))).toMatchObject(
      {
        thinking: { type: "adaptive" },
        output_config: { effort: "medium" },
      },
    );
  });

  test("an older Claude gets a token budget below its output limit", () => {
    const body = anthropicBody(
      thinking("anthropic-messages", "openrouter", {
        id: "anthropic/claude-opus-4.1:batch",
        maxTokens: 2048,
      }),
    );
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 2047 });
    expect(body.max_tokens).toBe(2048);
  });

  test("an effort the destination does not accept is left out instead of failing the call", () => {
    const pro = responsesBody(
      request("openai-responses", {
        provider: "openai",
        model: model("openai-responses", { id: "gpt-5-pro" }),
        context: { ...userContext(), thinking: "low" },
      }),
    );
    expect(pro.reasoning).toBeUndefined();
    expect(anthropicBody(thinking("anthropic-messages", "github-copilot")).thinking).toBeUndefined();
    expect(
      completionsBody(thinking("openai-completions", "openrouter", { reasoning: false })).reasoning,
    ).toBeUndefined();
  });

  describe("a change of level keeps the request's head (ADR 0065)", () => {
    const answer = (api: WireApi, provider: string, id: string): AssistantMessage => ({
      role: "assistant",
      content: [{ type: "text", text: "A plan in three steps." }],
      api,
      provider,
      model: id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: 2,
    });
    /** A turn at high, and after it the conversation with a second turn at low. */
    const turns = (api: WireApi, provider: string, id: string): [Context, Context] => {
      const first: Context = {
        ...userContext(),
        thinking: "high",
        messages: [{ role: "user", content: "Plan the migration.", timestamp: 1, thinking: "high" }],
      };
      const second: Context = {
        ...first,
        messages: [
          ...first.messages,
          answer(api, provider, id),
          { role: "user", content: "Go on.", timestamp: 3, thinking: "low" },
        ],
      };
      return [first, second];
    };
    const unmarked = (value: unknown) =>
      JSON.stringify(value, (key, inner) => (key === "cache_control" ? undefined : inner));

    test("Anthropic: the head stays at high, and the change goes as a control after the earlier turns", () => {
      const at = (context: Context) =>
        anthropicBody(
          request("anthropic-messages", {
            provider: "anthropic",
            model: model("anthropic-messages", { id: "claude-opus-5-5" }),
            context,
          }),
        );
      const [first, second] = turns("anthropic-messages", "anthropic", "claude-opus-5-5").map(at) as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      const { messages: before, ...headBefore } = first;
      const { messages: after, ...headAfter } = second;
      expect(JSON.stringify(headAfter)).toBe(JSON.stringify(headBefore));
      expect(headAfter).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" } });

      const earlier = before as unknown[];
      const later = after as unknown[];
      // The earlier turns are a byte prefix (breakpoints move to the newest turns by design).
      expect(unmarked(later.slice(0, earlier.length))).toBe(unmarked(earlier));
      expect(JSON.parse(unmarked(later.slice(earlier.length)))).toEqual([
        { role: "assistant", content: [{ type: "text", text: "A plan in three steps." }] },
        { role: "system", content: [], output_config: { effort: "low" } },
        { role: "user", content: [{ type: "text", text: "Go on." }] },
      ]);
    });

    test("Anthropic: the control's beta goes with the request, under Claude Code's name on a subscription", async () => {
      const done = sse([
        ["message_start", { type: "message_start", message: { id: "msg_1", usage: { input_tokens: 1 } } }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} }],
        ["message_stop", { type: "message_stop" }],
      ]);
      replies = [{ body: done }, { body: done }, { body: done }];
      const [, second] = turns("anthropic-messages", "anthropic", "claude-opus-5-5");
      const call = (id: string, claudeCode: boolean) =>
        collect(
          streamAnthropic({
            ...request("anthropic-messages", {
              provider: "anthropic",
              model: model("anthropic-messages", { id }),
              context: second,
              headers: claudeCode ? { "anthropic-beta": "oauth-2025-04-20" } : {},
            }),
            claudeCode,
          }),
        );
      await call("claude-opus-5-5", false);
      await call("claude-opus-5-5", true);
      await call("claude-opus-4-8", false);
      expect(seen.map((one) => one.headers.get("anthropic-beta"))).toEqual([
        "mid-conversation-output-config-2026-07-01",
        "oauth-2025-04-20,per-turn-control-2026-07-01",
        null,
      ]);
    });

    test("OpenAI GPT-6: reasoning.effort stays at high, and the change is a configuration_update item", () => {
      const at = (context: Context) =>
        responsesBody(
          request("openai-responses", {
            provider: "openai",
            model: model("openai-responses", { id: "gpt-6-sol" }),
            context,
          }),
        );
      const [first, second] = turns("openai-responses", "openai", "gpt-6-sol").map(at) as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      const { input: before, ...headBefore } = first;
      const { input: after, ...headAfter } = second;
      expect(JSON.stringify(headAfter)).toBe(JSON.stringify(headBefore));
      expect(headAfter.reasoning).toEqual({ effort: "high" });

      const earlier = before as unknown[];
      const later = after as unknown[];
      expect(JSON.stringify(later.slice(0, earlier.length))).toBe(JSON.stringify(earlier));
      expect(later.slice(earlier.length)).toEqual([
        expect.objectContaining({ type: "message", role: "assistant" }),
        { type: "configuration_update", reasoning: { effort: "low" } },
        { role: "user", content: [{ type: "input_text", text: "Go on." }] },
      ]);
    });

    test("a model without per-message changes keeps the conversation's level and sends no control", () => {
      const [, anthropic] = turns("anthropic-messages", "anthropic", "claude-opus-4-8");
      const claude = anthropicBody(
        request("anthropic-messages", {
          provider: "anthropic",
          model: model("anthropic-messages", { id: "claude-opus-4-8" }),
          context: anthropic,
        }),
      );
      expect(claude.output_config).toEqual({ effort: "high" });
      expect(JSON.stringify(claude.messages)).not.toContain("output_config");

      const [, openai] = turns("openai-responses", "openai", "gpt-5.4");
      const gpt = responsesBody(
        request("openai-responses", {
          provider: "openai",
          model: model("openai-responses", { id: "gpt-5.4" }),
          context: openai,
        }),
      );
      expect(gpt.reasoning).toEqual({ effort: "high" });
      expect(JSON.stringify(gpt.input)).not.toContain("configuration_update");
    });

    test("a ChatGPT sign-in keeps the conversation's level: it refuses configuration_update items", () => {
      const [, second] = turns("openai-responses", "openai", "gpt-6-sol");
      const sent = responsesBody({
        ...request("openai-responses", {
          provider: "openai",
          model: model("openai-responses", { id: "gpt-6-sol" }),
          context: second,
        }),
        chatGpt: true,
      });
      expect(sent.reasoning).toEqual({ effort: "high" });
      expect(JSON.stringify(sent.input)).not.toContain("configuration_update");
    });
  });
});

describe("forced tool", () => {
  const forcing = (
    api: WireApi,
    provider = "test",
    extra: Partial<Context> = {},
    overrides: Partial<ModelSpec> = {},
  ) =>
    request(api, {
      provider,
      model: model(api, overrides),
      context: { ...userContext(), toolChoice: "read", ...extra },
    });

  test("each wire names the tool the answer must call", () => {
    expect(anthropicBody(forcing("anthropic-messages")).tool_choice).toEqual({ type: "tool", name: "read" });
    expect(completionsBody(forcing("openai-completions")).tool_choice).toEqual({
      type: "function",
      function: { name: "read" },
    });
    expect(responsesBody(forcing("openai-responses")).tool_choice).toEqual({
      type: "function",
      name: "read",
    });
    expect(geminiBody(forcing("google-generative-ai")).toolConfig).toEqual({
      functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["read"] },
    });
  });

  test("a Claude subscription forces the tool under Claude Code's spelling", () => {
    const body = anthropicBody({ ...forcing("anthropic-messages"), claudeCode: true });
    expect(body.tool_choice).toEqual({ type: "tool", name: "Read" });
  });

  test("a tool that is not offered, or thinking that refuses a forced tool, leaves the call unforced", () => {
    expect(
      anthropicBody(forcing("anthropic-messages", "test", { toolChoice: "write" })).tool_choice,
    ).toBeUndefined();
    const thinking = forcing(
      "anthropic-messages",
      "anthropic",
      { thinking: "medium" },
      { id: "claude-opus-5" },
    );
    expect(anthropicBody(thinking)).toMatchObject({ thinking: { type: "adaptive" } });
    expect(anthropicBody(thinking).tool_choice).toBeUndefined();
    // OpenAI's reasoning models take a forced tool.
    const reasoning = forcing("openai-responses", "openai", { thinking: "medium" }, { id: "gpt-5.4" });
    expect(responsesBody(reasoning).tool_choice).toEqual({ type: "function", name: "read" });
  });
});

describe("remote compaction", () => {
  const instructions = "Summarise with these sections. Do not call tools.";
  const compacting = (context: Context): Context => ({ ...context, compaction: { instructions } });
  /** The answer before the user's next message: what the conversation goes on from. */
  const next = (summary: AssistantMessage): Context => ({
    ...userContext(),
    messages: [summary, { role: "user", content: "Go on.", timestamp: 3 }],
  });

  test("Anthropic: the request asks for a summary under the beta, and the signed block goes back byte for byte", async () => {
    const block = { type: "compaction", content: "The user wants a.txt read.", signature: "EuYBCkQY" };
    replies = [
      {
        body: sse([
          ["message_start", { type: "message_start", message: { id: "msg_c", usage: { input_tokens: 0 } } }],
          ["content_block_start", { type: "content_block_start", index: 0, content_block: block }],
          ["content_block_stop", { type: "content_block_stop", index: 0 }],
          [
            "message_delta",
            {
              type: "message_delta",
              delta: { stop_reason: "compaction" },
              usage: {
                input_tokens: 0,
                output_tokens: 0,
                iterations: [
                  {
                    type: "compaction",
                    input_tokens: 144,
                    cache_read_input_tokens: 9000,
                    output_tokens: 276,
                  },
                ],
              },
            },
          ],
          ["message_stop", { type: "message_stop" }],
        ]),
      },
      { body: "" },
    ];
    const subscription = (context: Context) =>
      streamAnthropic({
        ...request("anthropic-messages", {
          provider: "anthropic",
          context,
          headers: { authorization: "Bearer t", "anthropic-beta": "claude-code-20250219,oauth-2025-04-20" },
        }),
        claudeCode: true,
      });
    const { message } = await collect(subscription(compacting({ ...userContext(), toolChoice: "read" })));
    expect(message.stopReason).toBe("stop");
    expect(message.content).toEqual([
      { type: "compaction", summary: block.content, signature: JSON.stringify(block) },
    ]);
    // The summary call is reported under `iterations`, the top level is zero.
    expect(message.usage).toMatchObject({ input: 144, output: 276, cacheRead: 9000 });
    expect(seen[0]?.headers.get("anthropic-beta")).toBe(
      "claude-code-20250219,oauth-2025-04-20,compact-2026-09-04",
    );
    const asked = sentBody<Record<string, unknown>>(0);
    expect(asked.compaction).toEqual({ type: "summarize", instructions });
    // A compaction request refuses a forced tool.
    expect(asked.tool_choice).toBeUndefined();

    await collect(subscription(next(message)));
    expect(seen[1]?.headers.get("anthropic-beta")).toBe(
      "claude-code-20250219,oauth-2025-04-20,compact-2026-09-04",
    );
    const later = sentBody<{ messages: { role: string; content: Record<string, unknown>[] }[] }>(1);
    expect(later).not.toHaveProperty("compaction");
    expect(later.messages[0]?.role).toBe("assistant");
    // A breakpoint after the summary is allowed; everything else is the block as it came.
    const { cache_control: _breakpoint, ...replayed } = later.messages[0]?.content[0] ?? {};
    expect(JSON.stringify(replayed)).toBe(JSON.stringify(block));

    // Another model cannot read the signed block: it gets the summary as text, and no beta is needed.
    const other = anthropicBody({
      ...request("anthropic-messages", { provider: "anthropic", context: next(message) }),
      model: model("anthropic-messages", { id: "m-2" }),
    }) as { messages: { content: Record<string, unknown>[] }[] };
    expect(other.messages[0]?.content[0]).toMatchObject({ type: "text", text: block.content });
  });

  test("OpenAI: the trigger goes last, and the encrypted item goes back as the server wrote it", async () => {
    const item = { id: "cmp_1", type: "compaction", encrypted_content: "gAAAA-enc", created_by: "server" };
    replies = [
      {
        body: sse([
          ["response.created", { type: "response.created", response: { id: "resp_c" } }],
          ["response.output_item.done", { type: "response.output_item.done", output_index: 0, item }],
          [
            "response.completed",
            {
              type: "response.completed",
              response: { id: "resp_c", usage: { input_tokens: 5000, output_tokens: 300 } },
            },
          ],
        ]),
      },
      { body: "" },
    ];
    const openai = (context: Context) => streamResponses(request("openai-responses", { context }));
    const { message } = await collect(openai(compacting({ ...userContext(), toolChoice: "read" })));
    expect(message.content).toEqual([{ type: "compaction", summary: "", signature: JSON.stringify(item) }]);
    const asked = sentBody<{ input: Record<string, unknown>[]; tool_choice?: unknown }>(0);
    expect(asked.input.at(-1)).toEqual({ type: "compaction_trigger" });
    expect(asked.tool_choice).toBeUndefined();

    await collect(openai(next(message)));
    const later = sentBody<{ input: Record<string, unknown>[] }>(1);
    expect(JSON.stringify(later.input[0])).toBe(JSON.stringify(item));
    expect(later.input.some((entry) => entry.type === "compaction_trigger")).toBe(false);
  });

  test("only the providers' own APIs take it, for the models their documentation lists; others fail without a request", async () => {
    const providers = builtinProviders();
    const of = (id: string) => {
      const provider = providers.find((candidate) => candidate.id === id);
      if (!provider?.remoteCompaction) throw new Error(`No ${id} provider`);
      return provider as Required<Pick<typeof provider, "remoteCompaction" | "stream">>;
    };
    const anthropic = of("anthropic");
    const claude = (id: string) => anthropic.remoteCompaction(model("anthropic-messages", { id }));
    expect(
      ["claude-opus-4-6", "claude-sonnet-4-6", "claude-opus-5-5", "claude-haiku-5-5", "claude-fable-5"].map(
        claude,
      ),
    ).toEqual([true, true, true, true, true]);
    expect(["claude-opus-4-5", "claude-sonnet-4-5-20250929", "claude-haiku-4-5"].map(claude)).toEqual([
      false,
      false,
      false,
    ]);
    expect(of("openai").remoteCompaction(model("openai-responses", { id: "gpt-6.3-astra" }))).toBe(true);
    const relay = of("openrouter");
    const relayed = model("anthropic-messages", { id: "anthropic/claude-opus-4.8" });
    expect(relay.remoteCompaction(relayed)).toBe(false);
    const { message } = await collect(
      relay.stream({
        model: relayed,
        context: compacting(userContext()),
        credential: { type: "api_key", key: "k" },
        signal: new AbortController().signal,
        sessionId: "s",
        maxRetryDelayMs: 0,
      }),
    );
    expect(message.stopReason).toBe("error");
    expect(seen).toHaveLength(0);
  });
});
