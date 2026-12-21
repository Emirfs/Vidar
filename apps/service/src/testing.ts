/** Fakes and a WebSocket client for the service's tests: engines, accounts and models without real agents. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Engine, RunSink, RunStart } from "@vidar/engines";
import { createVidarEngine } from "@vidar/harness";
import type { Account, AssistantMessage, CallRequest, Llm, ModelCall, ModelInfo } from "@vidar/llm";
import { memorySecretStore } from "@vidar/llm";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import { PROTOCOL_VERSION, type RunEvent, type ServiceMessage } from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";
import { Ledger } from "./ledger.ts";
import { type RunningService, type ServiceOptions, startService } from "./server.ts";

/** What the fake model saw and what it will answer. */
export interface FakeModel {
  /** Every call that reached the accounts, after the ledger's budget checks. */
  calls: CallRequest[];
  /** Answers the model gives before it falls back to echoing. */
  script: AssistantMessage[];
  /** Reasons the next calls report through `onFallback`, one per call, as if a limit moved them to another model. */
  fallbacks?: string[];
  /** What `models()` lists, as if accounts offered them; none by default. */
  offered?: ModelInfo[];
}

export const hello = { type: "hello", protocolVersion: PROTOCOL_VERSION, client: "web" };

/**
 * A service on `db` with the fake engines and model, home in `dir`, and a ledger that reads logs from
 * `dir/claude` and `dir/omp`. `vidarEngine` adds Vidar's own engine on the fake model, asking the
 * service for each run's extras like `main.ts` does.
 */
/** A computer with no serial ports and no esptool. */
export const noSerialPorts: NonNullable<ServiceOptions["serialSystem"]> = {
  list: async () => [],
  open: () => {
    throw new Error("No serial ports in tests.");
  },
  esptool: async () => undefined,
  run: async () => -1,
};

export function startTestService(
  db: ServiceDatabase,
  dir: string,
  model: FakeModel,
  options: Pick<
    ServiceOptions,
    | "telegram"
    | "whatsapp"
    | "voice"
    | "remote"
    | "machines"
    | "devices"
    | "runs"
    | "jira"
    | "loopbackOrigins"
  > & {
    secrets?: ServiceOptions["secrets"];
    /** Where the fake engines record every start, resumes included. */
    starts?: RunStart[];
    vidarEngine?: boolean;
    serialSystem?: ServiceOptions["serialSystem"];
    /** Keeps the owner's plan reminders as stored; without it they start off, so scripted turns stay as written. */
    planReminders?: boolean;
    /** Keeps the owner's gates (ADR 0041) as stored; without it they start off, so scripted turns stay as written. */
    gates?: boolean;
    /** Writes checkpoints to disk under the data folder (ADR 0055); without it they stay in memory, as timing tests expect. */
    snapshots?: boolean;
  } = {},
): { service: RunningService; ledger: Ledger } {
  if (!options.planReminders && db.getUiValue("plan_reminders") === undefined)
    db.setUiValue("plan_reminders", { enabled: false, max: 3, firstPlan: false });
  if (!options.gates && db.getUiValue("gates") === undefined)
    db.setUiValue("gates", { checks: false, readFirst: false, proof: false, review: false });
  const accounts = fakeLlm(model);
  const ledger = new Ledger(db, accounts, [
    { kind: "claude-code", root: join(dir, "claude") },
    { kind: "omp", root: join(dir, "omp") },
  ]);
  const llm = ledger.meter(accounts);
  let started: RunningService | undefined;
  const service = startService({
    port: 0,
    db,
    version: "0.0.0-test",
    engines: [
      fakeEngine(options.starts),
      askingEngine(options.starts),
      ...(options.vidarEngine ? [createVidarEngine(llm, (run) => started?.runExtras(run) ?? {})] : []),
    ],
    ...(options.runs ? { runs: options.runs } : {}),
    projectRoots: [],
    llm,
    homeDir: dir,
    ledger,
    secrets: options.secrets ?? memorySecretStore(),
    dataDir: join(dir, "data"),
    snapshots: options.snapshots === true,
    ...(options.telegram ? { telegram: options.telegram } : {}),
    ...(options.whatsapp ? { whatsapp: options.whatsapp } : {}),
    // No real serial port is listed or opened in a test.
    serialSystem: options.serialSystem ?? noSerialPorts,
    // No real cloudflared or Tailscale is looked for or run in a test.
    remote: options.remote ?? { tunnels: { cloudflared: null, tailscale: null } },
    ...(options.machines ? { machines: options.machines } : {}),
    ...(options.devices ? { devices: options.devices } : {}),
    ...(options.jira ? { jira: options.jira } : {}),
    // Without stubs, voice finds nothing: no real PowerShell, ffmpeg or whisper runs in a test.
    voice: options.voice ?? { platform: "linux", which: () => null },
    ...(options.loopbackOrigins ? { loopbackOrigins: true } : {}),
  });
  started = service;
  return { service, ledger };
}

/**
 * A scripted engine: every prompt asks for one approval, then answers "ok" after it is granted.
 * Lets the tests drive the full run lifecycle without a real agent.
 */
export function fakeEngine(starts: RunStart[] = []): Engine {
  return {
    id: "claude",
    label: "Fake",
    available: async () => ({ ok: true, version: "test" }),
    start(run, sink: RunSink) {
      starts.push(run);
      // A resumed run counts its turns on, like the real engines.
      let turn = run.resume?.turns ?? 0;
      let stopped = false;
      const emit = (event: RunEvent) => {
        if (!stopped) sink.emit(event);
      };
      const ask = () => {
        turn++;
        emit({ kind: "status", status: "working" });
        emit({ kind: "approval", approvalId: `a${turn}`, tool: "Bash", summary: "echo hi", input: {} });
        emit({ kind: "status", status: "waiting" });
      };
      queueMicrotask(() => {
        emit({ kind: "status", status: "starting" });
        sink.session?.(`session-${run.runId}`);
        ask();
      });
      return {
        send: () => ask(),
        answer: (approvalId, decision) => {
          emit({ kind: "approval_resolved", approvalId, allowed: decision.allow });
          emit({
            kind: "message",
            role: "assistant",
            text: decision.allow ? `ok in ${run.cwd}` : "denied",
          });
          emit({
            kind: "usage",
            model: "fake-1",
            inputTokens: 10,
            outputTokens: 5,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0.01,
            costIsEstimate: true,
          });
          emit({ kind: "status", status: "idle" });
        },
        // Ends the engine silently: the service decides the run's status.
        stop: async () => {
          stopped = true;
        },
      };
    },
  };
}

/**
 * A scripted engine with questions and checkpoints, like Vidar's own: it asks one question, and the
 * answer ends the turn with a checkpoint that `undo` can take back once.
 */
export function askingEngine(starts: RunStart[] = []): Engine {
  return {
    id: "vidar",
    label: "Fake Vidar",
    available: async () => ({ ok: true }),
    start(run, sink: RunSink) {
      starts.push(run);
      let undone = false;
      queueMicrotask(() => {
        sink.emit({ kind: "status", status: "starting" });
        sink.emit({ kind: "status", status: "working" });
        sink.emit({ kind: "status", status: "waiting" });
        sink.emit({
          kind: "question",
          questionId: "q1",
          question: "Which one?",
          options: ["A", "B"],
          allowText: false,
        });
      });
      return {
        send: () => {},
        answer: () => {},
        reply: (questionId, answer) => {
          sink.emit({ kind: "question_answered", questionId, answer });
          sink.emit({ kind: "status", status: "working" });
          sink.emit({
            kind: "checkpoint",
            checkpointId: "cp1",
            turn: 1,
            files: [{ path: "a.txt", change: "modified" }],
          });
          sink.emit({ kind: "status", status: "idle" });
        },
        undo: async (checkpointId) => {
          if (checkpointId !== "cp1" || undone) throw new Error("These changes were already undone.");
          undone = true;
          sink.emit({ kind: "checkpoint_undone", checkpointId });
        },
        stop: async () => {},
      };
    },
  };
}

/**
 * Accounts without a real provider. `login` asks for one code and creates an account from the
 * answer, so the tests can drive a full login round trip through the WebSocket. `call` answers with
 * the next message queued in `script`, else with "echo: <last user message> (<messages sent>)".
 */
export function fakeLlm(model: FakeModel): Llm {
  const accounts: Account[] = [];
  const unsupported = () => {
    throw new Error("not used in these tests");
  };
  return {
    providers: () => [{ id: "anthropic", name: "Anthropic", methods: ["api_key", "oauth"] }],
    accounts: () => accounts,
    models: async () => model.offered ?? [],
    addApiKey: unsupported,
    async addLocal(params) {
      const account: Account = {
        id: `acc-${accounts.length + 1}`,
        provider: "local",
        kind: "local",
        label: params.label,
        baseUrl: params.baseUrl,
        order: accounts.length,
        createdAt: new Date().toISOString(),
      };
      accounts.push(account);
      return account;
    },
    async login(params, interaction) {
      interaction.notify({ type: "auth_url", url: "https://example.com/authorize" });
      const code = await interaction.prompt({ type: "manual_code", message: "Paste the code" });
      if (code !== "good") throw new Error("That code was rejected.");
      const account: Account = {
        id: `acc-${accounts.length + 1}`,
        provider: params.provider,
        label: params.label,
        kind: "oauth",
        order: accounts.length,
        createdAt: new Date().toISOString(),
      };
      accounts.push(account);
      return account;
    },
    remove: async () => {},
    reorder: () => {},
    rename: () => {},
    setRotation: () => {},
    rotation: () => "failover",
    setFallbackModel: () => {},
    fallbackModel: () => undefined,
    price: () => undefined,
    call(request): ModelCall {
      model.calls.push(request);
      const fallback = model.fallbacks?.shift();
      if (fallback !== undefined) request.onFallback?.(request.model, "fake/fallback-1", fallback);
      const last = request.context.messages.at(-1);
      // A user message with attachments echoes its text blocks and names each image's type and size.
      const said =
        typeof last?.content === "string"
          ? last.content
          : last?.role === "user"
            ? last.content
                .map((block) =>
                  block.type === "text" ? block.text : `<${block.mimeType} ${block.data.length}>`,
                )
                .join(" ")
            : "";
      // The loop's context reminders (ADR 0062) are not the user's words: the echo leaves them out.
      const words = said.replace(/<system-reminder>[\s\S]*?<\/system-reminder>\s*/g, "");
      const text = `echo: ${words} (${request.context.messages.length})`;
      const message: AssistantMessage = model.script.shift() ?? {
        role: "assistant",
        content: [{ type: "text", text }],
        api: "openai-completions",
        provider: "fake",
        model: "echo-1",
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      };
      return {
        events: (async function* () {})(),
        result: async () => message,
        account: () => undefined,
      };
    },
  };
}

/**
 * A test client that queues every frame so assertions can await the next one of a given type. `target` is
 * the loopback port or a full `ws://` address (the remote listener), opened with `headers`.
 */
export async function connect(target: number | string, headers?: Record<string, string>) {
  const url = typeof target === "number" ? `ws://127.0.0.1:${target}` : target;
  const socket = headers ? new WebSocket(url, { headers }) : new WebSocket(url);
  const inbox: ServiceMessage[] = [];
  /** Everyone waiting for a frame: several waits may run at once (a listener's request and the test's). */
  const wakers = new Set<() => void>();
  const listeners = new Set<(message: ServiceMessage) => void>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as ServiceMessage;
    inbox.push(message);
    for (const listener of listeners) listener(message);
    for (const wake of [...wakers]) wake();
    wakers.clear();
  });
  const closed = Promise.withResolvers<number>();
  socket.addEventListener("close", (event) => closed.resolve(event.code));
  const opened = Promise.withResolvers<void>();
  socket.addEventListener("open", () => opened.resolve());
  await opened.promise;
  let nextId = 0;
  const client = {
    send: (frame: unknown) => socket.send(typeof frame === "string" ? frame : JSON.stringify(frame)),
    /** Resolves with the next queued frame of `type` that matches `where`, dropping earlier frames of that type. */
    async next<T extends ServiceMessage["type"]>(
      type: T,
      where: (m: Extract<ServiceMessage, { type: T }>) => boolean = () => true,
    ): Promise<Extract<ServiceMessage, { type: T }>> {
      for (;;) {
        const index = inbox.findIndex(
          (m) => m.type === type && where(m as Extract<ServiceMessage, { type: T }>),
        );
        if (index >= 0) {
          const found = inbox[index] as Extract<ServiceMessage, { type: T }>;
          // Earlier frames of this type are stale by now: a later wait must not match them.
          for (let i = index; i >= 0; i--) if (inbox[i]?.type === type) inbox.splice(i, 1);
          return found;
        }
        const { promise, resolve } = Promise.withResolvers<void>();
        wakers.add(resolve);
        await promise;
      }
    },
    /** Whether a frame of `type` matching `where` is queued now; takes nothing off the queue. */
    holds<T extends ServiceMessage["type"]>(
      type: T,
      where: (m: Extract<ServiceMessage, { type: T }>) => boolean = () => true,
    ): boolean {
      return inbox.some((m) => m.type === type && where(m as Extract<ServiceMessage, { type: T }>));
    },
    /** Sends a request and returns its ack. */
    async request(frame: Record<string, unknown>) {
      const id = String(++nextId);
      client.send({ ...frame, id });
      return client.next("ack", (a) => a.id === id);
    },
    /** Hears every frame as it arrives, besides the queue (a window answering the agent's CAD calls). */
    onMessage(listener: (message: ServiceMessage) => void) {
      listeners.add(listener);
    },
    close: () => socket.close(),
    closed: closed.promise,
  };
  return client;
}

/**
 * Stub programs for voice, as Bun scripts in `dir`: "PowerShell" writes `SPOKEN:<text>` as the WAV, "ffmpeg"
 * copies its input with a `converted:` mark, and "whisper" hears whatever follows `SPOKEN:` in its input.
 * So audio made of the bytes `SPOKEN:hello` transcribes to "hello", and speaking then transcribing round-trips.
 * The base model is put in place, so nothing downloads.
 */
export function voiceStubs(dir: string): NonNullable<ServiceOptions["voice"]> {
  mkdirSync(join(dir, "stubs"), { recursive: true });
  const stub = (name: string, body: string) => {
    const path = join(dir, "stubs", `${name}.ts`);
    writeFileSync(
      path,
      [
        `import { readFileSync, writeFileSync } from "node:fs";`,
        `const args = process.argv.slice(2);`,
        `const after = (flag: string) => args[args.indexOf(flag) + 1] ?? "";`,
        body,
      ].join("\n"),
    );
    return [process.execPath, path];
  };
  const models = join(dir, "data", "voice", "models");
  mkdirSync(models, { recursive: true });
  writeFileSync(join(models, "ggml-base.bin"), "");
  return {
    platform: "win32",
    which: () => null,
    ffmpeg: stub(
      "ffmpeg",
      `writeFileSync(args.at(-1) as string, "converted:" + readFileSync(after("-i"), "utf8"));`,
    ),
    whisper: stub(
      "whisper",
      `writeFileSync(after("-of") + ".txt", readFileSync(after("-f"), "utf8").split("SPOKEN:")[1] ?? "");`,
    ),
    powershell: stub(
      "powershell",
      `const script = Buffer.from(after("-EncodedCommand"), "base64").toString("utf16le");
       if (script.includes("GetInstalledVoices")) console.log("Microsoft Zira Desktop\\ten-US");
       else {
         const path = /-LiteralPath '((?:[^']|'')+)'/.exec(script)?.[1]?.replaceAll("''", "'") ?? "";
         const job = JSON.parse(readFileSync(path, "utf8"));
         writeFileSync(job.out, "SPOKEN:" + job.text);
       }`,
    ),
  };
}

/** One answer of a test Vidar's script: text, tool calls, or both, after what the model thought. */
interface ScriptEntry {
  thinking?: string;
  text?: string;
  tools?: { name: string; args: Record<string, unknown> }[];
}

/**
 * A test Vidar's scripted answers (`VIDAR_FAKE_SCRIPT`, ADR 0042 §3A): a JSON list, one entry per model
 * answer, each `{ "text": "…" }`, `{ "tools": [{ "name": "read", "args": { … } }] }` or both, with an optional
 * `"thinking"` that shows as the answer's thoughts. They answer
 * the next model calls in order, so the test Vidar's pages can show tool calls, a plan and an artifact;
 * after the last one the fake model echoes again. No path, no script.
 */
export function loadFakeScript(path: string | undefined): AssistantMessage[] {
  if (!path) return [];
  const entries = JSON.parse(readFileSync(path, "utf8")) as ScriptEntry[];
  // Call ids unique to this start: a chat keeps the calls of earlier starts, and a repeated id would pin a
  // new result on an old call.
  const run = Date.now().toString(36);
  return entries.map((entry, at) => {
    const blocks = [
      ...(entry.thinking ? [{ type: "thinking" as const, thinking: entry.thinking }] : []),
      ...(entry.text ? [{ type: "text" as const, text: entry.text }] : []),
      ...(entry.tools ?? []).map((tool, i) =>
        toolCallBlock(tool.name, tool.args as never, { id: `script-${run}-${at}-${i}` }),
      ),
    ];
    return scriptedAnswer(blocks);
  });
}
