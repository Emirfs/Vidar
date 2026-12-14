/**
 * Conversations between agents (ADR 0021): every agent of the owner has a handle, one writes to another with
 * `agent_send`, and each pair's messages form a thread the owner reads on the Conversations page and writes
 * into as themself. A loop guard holds a thread whose agents write too fast, or too long without the owner,
 * until the owner lets it go on or drops what it held.
 */
import { z } from "zod";
import { request } from "./request.ts";

/** The handle the owner writes as. */
export const OWNER_HANDLE = "owner";
/** Handles no agent gets: a chat or run whose title makes one is given `<handle>-agent` instead. */
export const RESERVED_HANDLES: readonly string[] = [OWNER_HANDLE, "all", "me", "everyone"];
/** At most this many messages between two agents in a minute. */
export const TALK_PAIR_PER_MINUTE = 6;
/** At most this many messages in a thread since the owner last stepped in (wrote there, or let it go on). */
export const TALK_WITHOUT_OWNER = 12;
/** The longest message, in characters. */
export const TALK_MAX_TEXT = 8_000;

/**
 * Who an agent is: Vidar's own agent (a chat, a run of Vidar's engine), a Claude Code or omp run (they only
 * receive: they have no tool to write back), or a bot (a device's agent is a bot too).
 */
export const TalkEngine = z.enum(["vidar", "claude", "omp", "bot"]);
export type TalkEngine = z.infer<typeof TalkEngine>;

/** An agent another one can write to, as `agent_list` and the Conversations page list it. */
export const TalkAgent = z.object({
  /** `chat:<id>`, `run:<id>`, `device:<id>` or `bot:<id>`. */
  id: z.string(),
  /** What others write to, without `@`: a bot's own handle, a chat's or run's made from its title. */
  handle: z.string(),
  kind: z.enum(["chat", "run", "device", "bot"]),
  engine: TalkEngine,
  title: z.string(),
  /** working, waiting, idle, listening, … */
  status: z.string(),
  /** It can write to others; Claude Code and omp runs only receive. */
  sends: z.boolean(),
});
export type TalkAgent = z.infer<typeof TalkAgent>;

/**
 * pending: on its way, waiting for the receiver's turn to end · delivered: it reached the receiver's model ·
 * read: the sender waited for it (`agent_send` with `wait`) and got it as its answer, so it is not delivered
 * again · held: the loop guard keeps it until the owner decides · dropped: it never reached the receiver
 * (the owner dropped it, or the receiver was stopped first).
 */
export const TalkMessageState = z.enum(["pending", "delivered", "read", "held", "dropped"]);
export type TalkMessageState = z.infer<typeof TalkMessageState>;

/** Why the loop guard holds a thread: too many messages in a minute, or too many without the owner. */
export const TalkHoldReason = z.enum(["rate", "quiet"]);
export type TalkHoldReason = z.infer<typeof TalkHoldReason>;

export const TalkMessage = z.object({
  id: z.number().int(),
  at: z.iso.datetime(),
  /** The pair's thread (`threadKey`). */
  thread: z.string(),
  /** `notice`: Vidar's own line in a thread (it held the thread, the owner let it go on or dropped it). */
  kind: z.enum(["message", "notice"]),
  /** What a notice says, for the app to say it in the owner's language. */
  notice: z.enum(["held", "resumed", "dropped"]).optional(),
  /** A held notice's or held message's reason. */
  reason: TalkHoldReason.optional(),
  /** Handles at the time of writing; `owner` for the owner. */
  from: z.string(),
  fromEngine: TalkEngine.optional(),
  to: z.string(),
  toEngine: TalkEngine.optional(),
  text: z.string(),
  state: TalkMessageState,
  deliveredAt: z.iso.datetime().optional(),
  /** Why it was held or dropped. */
  note: z.string().optional(),
});
export type TalkMessage = z.infer<typeof TalkMessage>;

/** One side of a thread: an agent (its id) or the owner (`owner`), with its handle. */
export const TalkSide = z.object({ id: z.string(), handle: z.string(), engine: TalkEngine.optional() });
export type TalkSide = z.infer<typeof TalkSide>;

export const TalkThread = z.object({
  key: z.string(),
  a: TalkSide,
  b: TalkSide,
  lastAt: z.iso.datetime(),
  /** The latest ones, oldest first. */
  messages: z.array(TalkMessage),
  /** Messages on their way. */
  pending: z.number().int().nonnegative(),
  /** Set while the loop guard holds the thread: why, and how many messages wait for the owner. */
  held: z.object({ reason: TalkHoldReason, count: z.number().int().positive() }).optional(),
});
export type TalkThread = z.infer<typeof TalkThread>;

/** The `talk` section of the owner's state. */
export const TalkView = z.object({
  agents: z.array(TalkAgent),
  /** Newest first. */
  threads: z.array(TalkThread),
  /** The loop guard's limits. */
  limits: z.object({
    pairPerMinute: z.number().int().positive(),
    withoutOwner: z.number().int().positive(),
  }),
});
export type TalkView = z.infer<typeof TalkView>;

/** The thread of two sides (agent ids, or `owner`): the same whoever writes first. */
export function threadKey(a: string, b: string): string {
  return [a, b].sort().join("|");
}

export const TALK_REQUESTS = {
  /**
   * The owner writes as themself to an agent (its handle or id). With `thread`, a thread between that agent
   * and another, the message goes into it, and stepping in starts the loop guard's count over.
   */
  talk_send: {
    to: z.string().trim().min(1).max(200),
    text: z.string().trim().min(1).max(TALK_MAX_TEXT),
    thread: z.string().min(1).max(400).optional(),
  },
  /** The owner lets a held thread go on: its held messages are delivered, and the count starts over. */
  talk_resume: { thread: z.string().min(1).max(400) },
  /** The owner drops what a held thread holds: the messages are never delivered. */
  talk_drop: { thread: z.string().min(1).max(400) },
};

export const TalkSend = request("talk_send", TALK_REQUESTS.talk_send);
export const TalkResume = request("talk_resume", TALK_REQUESTS.talk_resume);
export const TalkDrop = request("talk_drop", TALK_REQUESTS.talk_drop);
