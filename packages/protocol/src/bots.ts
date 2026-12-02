/**
 * Bots (ADR 0022): named agents that work in the user's place, like a person would. Each holds a job (what
 * it owns, what it does on its own, when it asks), works in its own chat that the service wakes (cards
 * handed to it, messages from the user's phone, other agents, its checks and routines), and reports. A
 * team has a lead that takes work, hands it to the others and reports to the user.
 */
import { z } from "zod";
import { BotGithub } from "./github.ts";
import { WakeTrigger } from "./runs.ts";

/**
 * lead: takes any work, hands it on, follows up, reports · technician: field boxes and the systems they
 * drive · infra: the broker, the service, the network and the server · engineer: the firmware and software
 * repository, CI, Jira and releases · field_ops: sites, customers, technicians and stock · device: one ESP
 * device's own agent (ADR 0032), made with the device and woken by its board events too · custom: the user's
 * own.
 */
export const BotRole = z.enum(["lead", "technician", "infra", "engineer", "field_ops", "device", "custom"]);
export type BotRole = z.infer<typeof BotRole>;

/** Name a bot is reached by: `@handle` from the phone, `agent_send` from other agents. */
export const BotHandle = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "Use lowercase letters, digits and dashes (at most 32).");

/** A bot as the user set it up; the service keeps it as it is. */
export const Bot = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(60),
  handle: BotHandle,
  role: BotRole,
  /** Its job description: what it owns, what it may do on its own, when it must ask. */
  job: z.string().trim().min(1).max(8_000),
  /** Anything else it should keep in mind. */
  instructions: z.string().max(8_000),
  /** `provider/modelId`. */
  model: z.string().min(1),
  /** A specific account, or omitted for the provider's rotation. */
  accountId: z.string().optional(),
  /** The folder it works in (its own folder under Vidar's data unless set). */
  workspace: z.string().min(1),
  enabled: z.boolean(),
  paused: z.boolean(),
  /** Its lead in a team: the bot it reports to. */
  leadId: z.string().optional(),
  /**
   * A device bot's device (ADR 0032): its home for the device tools, its board events wake it, its chat is the
   * device's chat (the one its Telegram topic talks to), and it goes when the device is removed.
   */
  deviceId: z.string().optional(),
  /** Its periodic check, in minutes; none when omitted. */
  intervalMinutes: z.number().int().min(1).max(10_080).optional(),
  goal: z.string().optional(),
  goalState: z.enum(["active", "done"]).optional(),
  goalSummary: z.string().optional(),
  /** The mail accounts it may use (ADR 0033); none when omitted. */
  mailAccounts: z.array(z.string()).optional(),
  /** Its GitHub work as Vidar's app (ADR 0034); none when omitted. */
  github: BotGithub.optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Bot = z.infer<typeof Bot>;

/** What a bot does now; `offline` only for a device bot whose board is silent. */
export const BotState = z.enum([
  "off",
  "listening",
  "thinking",
  "acting",
  "waiting",
  "paused",
  "slowed",
  "offline",
]);
export type BotState = z.infer<typeof BotState>;

/** Something the user taught a bot ("this is not important", "don't do it like that"); shown in its prompt. */
export const BotLesson = z.object({
  id: z.string(),
  text: z.string(),
  at: z.iso.datetime(),
});
export type BotLesson = z.infer<typeof BotLesson>;

/** A recipe the bot saved from a finished job (`skill_save`), with how often it was used and worked. */
export const BotSkill = z.object({
  name: z.string(),
  description: z.string(),
  uses: z.number().int().nonnegative(),
  successes: z.number().int().nonnegative(),
});
export type BotSkill = z.infer<typeof BotSkill>;

export const BotView = Bot.extend({
  /** Its conversation; created with the bot. */
  chatId: z.string().optional(),
  state: BotState,
  slowedUntil: z.iso.datetime().optional(),
  waitUntil: z.iso.datetime().optional(),
  lastWakeAt: z.iso.datetime().optional(),
  lastTrigger: WakeTrigger.optional(),
  /** Wakes waiting for its turn to end. */
  pending: z.number().int().nonnegative(),
  /** Open board cards handed to it. */
  cards: z.number().int().nonnegative(),
  lessons: z.array(BotLesson),
  skills: z.array(BotSkill),
});
export type BotView = z.infer<typeof BotView>;

/** The fields `bot_create` takes; the rest are filled in. */
export const BotDraft = Bot.pick({
  name: true,
  handle: true,
  role: true,
  job: true,
  instructions: true,
  model: true,
  accountId: true,
  leadId: true,
  intervalMinutes: true,
}).extend({ workspace: z.string().min(1).optional() });
export type BotDraft = z.infer<typeof BotDraft>;
