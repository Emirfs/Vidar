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

/** Owner only. Applies from the tester's next round. */
export const TesterSettingsSet = request("tester_settings_set", TesterSettings.shape);

/**
 * Owner only: starts or stops the test Vidar, puts its sample data back (`reset`), or moves it to the newest
 * `origin/main` (`update`).
 */
export const TesterEnvRequest = request("tester_env", { op: z.enum(["start", "stop", "reset", "update"]) });
