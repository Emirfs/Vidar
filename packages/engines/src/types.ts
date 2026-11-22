import type { ApprovalDecision, EngineId, RunEvent } from "@cockpit/protocol";

export interface RunStart {
  runId: string;
  /** Absolute path of the project directory the engine works in. */
  cwd: string;
  prompt: string;
  /** Engine-specific model name; the engine's default when omitted. */
  model?: string;
  /** For engines that use cockpit's accounts: a specific account, or undefined for the provider's rotation. */
  accountId?: string;
}

/** Where an adapter reports. The service persists and forwards everything sent here. */
export interface RunSink {
  emit(event: RunEvent): void;
  /** One raw frame or line from the engine, for the raw drawer. Not persisted. */
  raw(line: string): void;
}

export interface RunHandle {
  /** A follow-up message. Valid when the run is idle; engines may queue it while working. */
  send(text: string): void;
  answer(approvalId: string, decision: ApprovalDecision): void;
  /** Answers a `question` event. Only engines that ask questions (cockpit's own) implement it. */
  reply?(questionId: string, answer: string): void;
  /**
   * Puts back the files of a `checkpoint` event and of every later one, newest first, and emits
   * `checkpoint_undone` for each. Rejects with a message for the user (unknown, already undone, run busy).
   * Only engines that keep checkpoints (cockpit's own) implement it.
   */
  undo?(checkpointId: string): Promise<void>;
  /**
   * Ends the run and its process. Emits a final status (`cancelled` while working, `done` while idle)
   * unless the run already reached a final status. Resolves once the process has exited.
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
   * Starts a run and returns at once. Every later change arrives through `sink`, starting with
   * `status: starting`. Must never throw after returning: failures become `error` + `status: failed`.
   */
  start(run: RunStart, sink: RunSink): RunHandle;
}
