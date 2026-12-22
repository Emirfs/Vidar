/**
 * Bots (ADR 0022): named agents that work in the user's place, like a person would. Each holds a job (what
 * it owns, what it does on its own, when it asks), works in its own chat that the service wakes (cards
 * handed to it, messages from the user's phone, other agents, its checks and routines), and reports. A
 * team has a lead that takes work, hands it to the others and reports to the user.
 */
import { z } from "zod";
import { FailureClass } from "./failures.ts";
import { BotGithub } from "./github.ts";
import { WakeTrigger } from "./runs.ts";
import { WakeCheck } from "./wake-check.ts";

/**
 * lead: takes any work, hands it on, follows up, reports · technician: field boxes and the systems they
 * drive · infra: the broker, the service, the network and the server · engineer: the firmware and software
 * repository, CI, Jira and releases · field_ops: sites, customers, technicians and stock · device: one ESP
 * device's own agent (ADR 0032), made with the device and woken by its board events too · custom: the user's
 * own.
 */
export const BotRole = z.enum([
  "lead",
  "technician",
  "infra",
  "engineer",
  "field_ops",
  "device",
  "custom",
  "tester",
]);
export type BotRole = z.infer<typeof BotRole>;

/** Name a bot is reached by: `@handle` from the phone, `agent_send` from other agents. */
export const BotHandle = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "Use lowercase letters, digits and dashes (at most 32).");

/**
 * Where a goal stands (ADR 0038). active: the bot works on it, step after step · review: the bot proved every
 * criterion and wrote its report; the owner approves it or sends it back · stuck: its turns kept failing, or
 * 10 steps went by with no progress; the owner says go on · done: approved, or a test run that proved itself.
 */
export const GoalState = z.enum(["active", "review", "stuck", "done"]);
export type GoalState = z.infer<typeof GoalState>;

/** One criterion of a goal and what shows it is met. */
export const GoalProof = z.object({ criterion: z.string(), evidence: z.string() });
export type GoalProof = z.infer<typeof GoalProof>;

/** What a goal must reach to be done: one line each. */
export const GoalCriteria = z.array(z.string().trim().min(1).max(1_000)).max(20);

/**
 * A goal saved to run again (ADR 0038), e.g. "box acceptance test" after every firmware: its words and its
 * criteria. Started from a template, a goal is a test run unless the owner says otherwise.
 */
export const GoalTemplate = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(120),
  goal: z.string().trim().min(1).max(4_000),
  criteria: GoalCriteria,
});
export type GoalTemplate = z.infer<typeof GoalTemplate>;

/**
 * When a bot works on its own initiative (its checks and goal steps): always, office hours (weekdays
 * `OFFICE_HOURS`) or at night (`NIGHT_HOURS`). Messages from the owner and other agents reach it at any time.
 */
export const BotHours = z.enum(["always", "office", "night"]);
export type BotHours = z.infer<typeof BotHours>;

/** Office hours: Monday to Friday, from the first hour up to the second. */
export const OFFICE_HOURS = { from: 9, to: 18 } as const;
/** Night: from the first hour over midnight up to the second. */
export const NIGHT_HOURS = { from: 22, to: 7 } as const;

/**
 * Until when a bot with these hours rests at `now` (local time), as epoch ms: the start of its next working
 * hours. Undefined while it may work.
 */
export function botRestsUntil(hours: BotHours | undefined, now: Date): number | undefined {
  if (hours === undefined || hours === "always") return undefined;
  const hour = now.getHours();
  const at = (days: number, h: number) => {
    const next = new Date(now);
    next.setDate(next.getDate() + days);
    next.setHours(h, 0, 0, 0);
    return next.getTime();
  };
  if (hours === "night")
    return hour >= NIGHT_HOURS.to && hour < NIGHT_HOURS.from ? at(0, NIGHT_HOURS.from) : undefined;
  const day = now.getDay();
  const weekday = day >= 1 && day <= 5;
  if (weekday && hour >= OFFICE_HOURS.from && hour < OFFICE_HOURS.to) return undefined;
  // The next weekday morning: today if it is a weekday before opening, else the next Monday to Friday.
  let days = weekday && hour < OFFICE_HOURS.from ? 0 : 1;
  while (((day + days) % 7 === 0 || (day + days) % 7 === 6) && days < 7) days += 1;
  return at(days, OFFICE_HOURS.from);
}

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
  /**
   * The command its periodic check runs first: the bot is woken only when it prints something new, with
   * what it printed. Without one every periodic check wakes it.
   */
  check: WakeCheck.optional(),
  goal: z.string().optional(),
  goalState: GoalState.optional(),
  /** What must be true for the goal to be done (ADR 0038); none: the goal itself is the one criterion. */
  goalCriteria: GoalCriteria.optional(),
  /** A test run: done by itself once every criterion is proven; the report still goes to the owner. */
  goalTest: z.boolean().optional(),
  /** The bot's own words when it called the goal done. */
  goalSummary: z.string().optional(),
  /** Each criterion with what shows it, as the bot gave them at done. */
  goalProof: z.array(GoalProof).optional(),
  /** The report `done` wrote, a path in the bot's folder. */
  goalReport: z.string().optional(),
  /** Why it is stuck, or what the owner said when they sent it back. */
  goalNote: z.string().optional(),
  /** The mail accounts it may use (ADR 0033); none when omitted. */
  mailAccounts: z.array(z.string()).optional(),
  /** Its GitHub work as Vidar's app (ADR 0034); none when omitted. */
  github: BotGithub.optional(),
  /** When it works on its own initiative; always when omitted. */
  hours: BotHours.optional(),
  /** Its box commands and mail changes wait for the owner's approval; they go unasked when omitted. */
  askFirst: z.boolean().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Bot = z.infer<typeof Bot>;

/**
 * What a bot does now; `offline` only for a device bot whose board is silent. `queued`: a wake waits for a free
 * turn (only so many bots work at once); `retrying`: its last turn stopped on an error and it tries again at
 * `failure.retryAt`; `stuck`: it stopped trying (`failure.gaveUp`) until someone wakes it.
 */
export const BotState = z.enum([
  "off",
  "listening",
  "thinking",
  "acting",
  "waiting",
  "paused",
  "slowed",
  "offline",
  "queued",
  "retrying",
  "stuck",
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

/** The turn a bot works on now: what woke it, what it does, and how far its plan is. */
export const BotTurn = z.object({
  startedAt: z.iso.datetime(),
  /** Omitted for a turn the user started by writing in its chat. */
  trigger: WakeTrigger.optional(),
  /** The tool it runs or ran last, with the plan step it was for ("github_read · Read the pull request"). */
  doing: z.string().optional(),
  /** Its plan (`todo`) in this turn: items done, all items, and the one in progress. */
  plan: z
    .object({
      done: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
      current: z.string().optional(),
    })
    .optional(),
});
export type BotTurn = z.infer<typeof BotTurn>;

/** Why the bot's last turn stopped, and what the service does about it. */
export const BotFailure = z.object({
  kind: FailureClass,
  message: z.string(),
  at: z.iso.datetime(),
  /** Turns in a row that stopped on an error. */
  attempts: z.number().int().positive(),
  /** When it goes on by itself; omitted once it gave up. */
  retryAt: z.iso.datetime().optional(),
  /** It stopped trying: an error that does not pass by itself, or too many in a row. */
  gaveUp: z.boolean(),
});
export type BotFailure = z.infer<typeof BotFailure>;

export const BotView = Bot.extend({
  /** Its conversation; created with the bot. */
  chatId: z.string().optional(),
  state: BotState,
  slowedUntil: z.iso.datetime().optional(),
  waitUntil: z.iso.datetime().optional(),
  lastWakeAt: z.iso.datetime().optional(),
  lastTrigger: WakeTrigger.optional(),
  /** When its check command last found nothing new, so it was not woken. */
  quietAt: z.iso.datetime().optional(),
  /** Wakes waiting for its turn to end. */
  pending: z.number().int().nonnegative(),
  /** The turn in progress. */
  turn: BotTurn.optional(),
  /** How long its recent turns took (the median), for an estimate of when this one ends. */
  typicalTurnMs: z.number().int().nonnegative().optional(),
  /** The last turn stopped on an error; cleared by the next turn that ends well. */
  failure: BotFailure.optional(),
  /** Its place among the bots waiting for a free turn, from 1, while `queued`. */
  queuePosition: z.number().int().positive().optional(),
  /** Open board cards handed to it. */
  cards: z.number().int().nonnegative(),
  lessons: z.array(BotLesson),
  skills: z.array(BotSkill),
  /**
   * Who the bot stands in for (ADR 0042 §2): `text` is the approved soul.md in its folder, `draft` one
   * waiting for the owner. Only bots that have one; the tester needs an approved one to turn on.
   */
  soul: z.object({ text: z.string().optional(), draft: z.string().optional() }).optional(),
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
