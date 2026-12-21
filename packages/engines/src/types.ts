import type {
  ApprovalDecision,
  ApprovalMode,
  Attachment,
  EngineId,
  QueueMode,
  RunEvent,
} from "@vidar/protocol";

export interface RunStart {
  runId: string;
  /** Absolute path of the project directory the engine works in. */
  cwd: string;
  /** The run's first message, or the follow-up that resumes it. */
  prompt: string;
  /** Engine-specific model name; the engine's default when omitted. */
  model?: string;
  /** For engines that use Vidar's accounts: a specific account, or undefined for the provider's rotation. */
  accountId?: string;
  /**
   * The run's approval mode for its first turn, for engines that take it outside `controls` (Claude Code);
   * later turns bring theirs with `RunHandle.send`. Undefined: always-ask.
   */
  approvals?: ApprovalMode;
  /** Set when the run had an engine before (released when idle, or the service restarted): go on from there. */
  resume?: RunResume;
  /**
   * Start at rest, without a turn (`prompt` unused), to compact or clear a released run. Only engines that
   * implement `RunHandle.compact` (Vidar's own) are started this way.
   */
  idle?: boolean;
  /**
   * Nobody is watching the turn start: a schedule, a task (Board, Jira, peer, autopilot) or a chat gateway
   * started the run. Engines that plan and review for a watching user (Vidar's own) skip the forced first
   * plan and the completion review.
   */
  unattended?: boolean;
}

/** `nothing`: too little conversation to summarise; `failed`: the summary call failed (reported as an error). */
export type CompactOutcome = "compacted" | "nothing" | "failed";

/** What a run that had an engine before needs to go on (ADR 0018). */
export interface RunResume {
  /** The last reference the engine reported through `sink.session`, if any. */
  session?: string;
  /** Every entry the engine reported through `sink.context`, oldest first. */
  context: readonly unknown[];
  /** The messages so far, for an engine that has neither (runs from before ADR 0018). */
  transcript: readonly TranscriptMessage[];
  /** Turns the run already had: the resumed one is turn `turns + 1`. */
  turns: number;
}

export interface TranscriptMessage {
  role: "user" | "assistant";
  text: string;
}

/** Where an adapter reports. The service persists and forwards everything sent here. */
export interface RunSink {
  emit(event: RunEvent): void;
  /** One raw frame or line from the engine, for the raw drawer. Not persisted. */
  raw(line: string): void;
  /**
   * How to continue this conversation in a later process (Claude Code's session id, omp's session file).
   * The service keeps the latest and hands it back in `RunStart.resume.session`.
   */
  session?(ref: string): void;
  /**
   * One change to a conversation the service keeps for the engine (Vidar's own engine). Stored in order
   * and handed back in `RunStart.resume.context`.
   */
  context?(entry: unknown): void;
  /** A message sent with `Queueing` reached the model (engines that queue, Vidar's own). */
  delivered?(id: string): void;
  /** Live text of the agent's current model call, its answer or its thinking; not stored (Vidar's own). */
  stream?(stream: "text" | "thinking", text: string): void;
}

/** A message sent while a turn works: it waits in the engine until `mode` says it reaches the model. */
export interface Queueing {
  mode: QueueMode;
  /** Reported through `RunSink.delivered` when the message reaches the model; `unqueue` drops it before. */
  id: string;
}

export interface RunHandle {
  /**
   * The next message. At rest it starts a turn; engines that queue (Vidar's own) take one while working
   * with `queue`. `controls` are the turn's controls for engines that take them (Vidar's own: the
   * harness's `TurnControls`); other engines ignore them. `attachments` (images, text files) go to the
   * model after the text; only Vidar's own engine takes them, the service refuses them for the others.
   */
  send(text: string, controls?: unknown, queue?: Queueing, attachments?: readonly Attachment[]): void;
  /**
   * Drops a queued message that has not reached the model; false when it already did or is unknown. Only
   * engines that queue implement it.
   */
  unqueue?(id: string): boolean;
  /**
   * Stops one tool call (`callId` of its `tool_call` event) while it runs; the turn goes on and the model
   * reads that the call was cancelled. False (or a rejection, for a run on a worker) when no such call is
   * running. Only engines that run their own tools (Vidar's own) implement it.
   */
  cancelTool?(callId: string): boolean | Promise<boolean>;
  answer(approvalId: string, decision: ApprovalDecision): void;
  /**
   * The model (`provider/modelId`) and account (undefined: the provider's rotation) for the next model
   * calls. Only engines that use Vidar's models (Vidar's own) implement it.
   */
  setModel?(model: string, accountId: string | undefined): void;
  /** Answers a `question` event. Only engines that ask questions (Vidar's own) implement it. */
  reply?(questionId: string, answer: string): void;
  /**
   * Puts back the files of a `checkpoint` event and of every later one, newest first, and emits
   * `checkpoint_undone` for each. Rejects with a message for the user (unknown, already undone, run busy).
   * Only engines that keep checkpoints (Vidar's own) implement it.
   */
  undo?(checkpointId: string): Promise<void>;
  /**
   * Summarises the conversation before the latest user message now, between turns; rejects while a turn
   * works. Only engines that hold their own conversation (Vidar's own) implement it.
   */
  compact?(): Promise<CompactOutcome>;
  /** Drops the whole conversation, plan and notes between turns; throws while a turn works. Like `compact`. */
  clear?(): void;
  /**
   * Ends the engine: a turn in progress is cut off, open approvals and questions are settled, the process
   * exits. Emits no status: the service decides what the run's status is, and the run goes on with a new
   * engine (`RunStart.resume`). Resolves once the process has exited.
   */
  stop(): Promise<void>;
}

export interface EngineAvailability {
  ok: boolean;
  /** Why the engine cannot run, in words the user can act on. */
  reason?: string;
  version?: string;
}

export interface Engine {
  readonly id: EngineId;
  readonly label: string;
  available(): Promise<EngineAvailability>;
  /**
   * Why a new run with these settings could only fail, in words the user can act on; checked before the
   * run is stored. Undefined when it can start.
   */
  refuse?(run: Pick<RunStart, "model">): string | undefined;
  /**
   * Starts a run (or resumes one, see `RunStart.resume`) and returns at once. Every later change arrives
   * through `sink`, starting with `status: starting`; it works on `prompt` at once. Must never throw after
   * returning: failures become `error` + `status: failed`, after which this engine is spent and the service
   * starts a new one for the next message.
   */
  start(run: RunStart, sink: RunSink): RunHandle;
}
