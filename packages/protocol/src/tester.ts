/**
 * The tester bot (ADR 0042): the test Vidar it runs, its settings, and the look-only page of the owner's
 * real Vidar. The bot itself is an ordinary bot of role `tester` (`bots.ts`).
 */
import { z } from "zod";
import { request } from "./request.ts";

/**
 * The tester's settings (owner only). `repo`: the folder of Vidar's git repository; the test Vidar runs from
 * a working copy of it at `origin/main`. Rounds on its check only between `fromHour` and `toHour` (local
 * time), every `everyMinutes`, at most `dailyRounds` a day; a merge or a phone message wakes it anyway.
 */
export const TesterSettings = z.object({
  repo: z.string().max(1_000),
  fromHour: z.number().int().min(0).max(23),
  toHour: z.number().int().min(1).max(24),
  everyMinutes: z.number().int().min(15).max(1_440),
  dailyRounds: z.number().int().min(1).max(50),
});
export type TesterSettings = z.infer<typeof TesterSettings>;

export const DEFAULT_TESTER_SETTINGS: TesterSettings = {
  repo: "",
  fromHour: 9,
  toHour: 19,
  everyMinutes: 120,
  dailyRounds: 6,
};

/** The test Vidar as it is now: its addresses while it runs, why it failed, its latest output lines. */
export const TesterEnvView = z.object({
  state: z.enum(["off", "starting", "on", "failed"]),
  /** The test web app, to open in the preview. */
  webUrl: z.string().optional(),
  /** The test service's WebSocket. */
  serviceUrl: z.string().optional(),
  /** The commit of `origin/main` it runs, short. */
  head: z.string().optional(),
  startedAt: z.iso.datetime().optional(),
  error: z.string().optional(),
  log: z.array(z.string()),
});
export type TesterEnvView = z.infer<typeof TesterEnvView>;

/** What the owner's app shows of the tester (owner only). */
export const TesterView = z.object({
  settings: TesterSettings,
  env: TesterEnvView,
  /** The look-only page of this Vidar, when the web app is built; the tester opens it to look. */
  lookUrl: z.string().optional(),
  /** Rounds run today, toward `settings.dailyRounds`. */
  roundsToday: z.number().int().nonnegative(),
  /** Why its check would not start a round now: outside its hours, or the daily cap is reached. */
  waiting: z.enum(["hours", "cap"]).optional(),
});
export type TesterView = z.infer<typeof TesterView>;

/**
 * Adds the tester bot, `@tester`, off (owner only). It turns on only once its soul.md is approved. The ack's
 * `createdId` is its id.
 */
export const BotTesterCreate = request("bot_tester_create", {
  model: z.string().min(1),
  accountId: z.string().optional(),
});

/**
 * Writes a draft soul.md for the bot from the owner's history (owner only): imported Claude Code sessions,
 * their chats, their memory's preferences and lessons, and what they taught the bots. One model call with
 * the bot's model; the draft shows on its page.
 */
export const SoulDraft = request("soul_draft", { botId: z.string() });

/** Saves the owner's soul.md for the bot (owner only): `approve` makes it the bot's, else it stays a draft. */
export const SoulSave = request("soul_save", {
  botId: z.string(),
  text: z.string().trim().min(1).max(30_000),
  approve: z.boolean(),
});

/**
 * Owner only: the tester starts a round now, whatever the hour (it counts toward the day). Turning the
 * tester on starts its first round too.
 */
export const TesterRound = request("tester_round", {});

/** Owner only. Applies from the tester's next round. */
export const TesterSettingsSet = request("tester_settings_set", TesterSettings.shape);

/**
 * Owner only: starts or stops the test Vidar, puts its sample data back (`reset`), or moves it to the newest
 * `origin/main` (`update`).
 */
export const TesterEnvRequest = request("tester_env", { op: z.enum(["start", "stop", "reset", "update"]) });

/**
 * A finding's life (ADR 0042 §5–6): open → approved (the owner) → fixing (a run works on it) → fixed (its pull
 * request merged) → verified (the tester played it again). rejected: the owner said it is not a problem.
 */
export const FindingState = z.enum(["open", "approved", "fixing", "fixed", "verified", "rejected"]);
export type FindingState = z.infer<typeof FindingState>;

/** What kind of problem: layout (overflow, cut text, small targets), error, text, speed, flow (a dead end), other. */
export const FindingKind = z.enum(["layout", "error", "text", "speed", "flow", "other"]);
export type FindingKind = z.infer<typeof FindingKind>;

/** A picture of a finding at one width, before or after its fix; `url` is on the service. */
export const FindingPicture = z.object({
  width: z.number().int().positive(),
  when: z.enum(["before", "after"]),
  url: z.string(),
});
export type FindingPicture = z.infer<typeof FindingPicture>;

/** A problem the tester saw (ADR 0042 §5). One card per finding; seen again, it only counts. */
export const FindingView = z.object({
  id: z.string(),
  title: z.string(),
  /** What is wrong. */
  what: z.string(),
  /** What the owner would expect instead. */
  expected: z.string(),
  kind: FindingKind,
  /** In the test Vidar, or look-only on the real one. */
  place: z.enum(["test", "real"]),
  /** The page's address. */
  page: z.string(),
  widths: z.array(z.number().int().positive()),
  /** The recorded flow that reaches it, by name, in the tester's conversation. */
  journey: z.string().optional(),
  /** The tester's conversation, whose flows play the journey. */
  conversation: z.string().optional(),
  state: FindingState,
  /** How often it was seen. */
  count: z.number().int().positive(),
  firstSeen: z.iso.datetime(),
  lastSeen: z.iso.datetime(),
  /** Its board card. */
  taskId: z.string().optional(),
  /** The run fixing it, and its branch. */
  runId: z.string().optional(),
  branch: z.string().optional(),
  /** The owner's or the tester's last word on it. */
  note: z.string().optional(),
  pictures: z.array(FindingPicture),
});
export type FindingView = z.infer<typeof FindingView>;

/**
 * The owner's decision on a finding (owner only): `approve` starts a run of Vidar's agent that fixes it on a
 * branch of its own and opens a pull request; `reject` closes it, and the tester learns it is not a problem;
 * `fixed` says it was fixed outside the fix loop (by hand, in another pull request): it is `fixed`, its card
 * goes to Review, and the tester checks it on its next round, as after a merged fix.
 */
export const FindingDecide = request("finding_decide", {
  findingId: z.string(),
  decision: z.enum(["approve", "reject", "fixed"]),
  note: z.string().trim().max(2_000).optional(),
});
