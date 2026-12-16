/**
 * How far a bot is with what it does now, in words (ADR 0037): how long its turn has run, which plan step it
 * is on, about how long is left, and why it is not working when it waits (a free turn, a retry after an
 * error, an error it stopped on). The Bots at work board and the agents panel beside a chat both show it.
 *
 * The estimate is only that: from the plan, the time per finished step times the steps left; without a plan,
 * its usual turn length less what has run. A turn that runs past its usual length says so instead of a time.
 */
import type { BotView, FailureClass, ModelView, WakeTrigger } from "@vidar/protocol";
import { locale, msg, plural, t } from "./i18n.tsx";

/** What woke an agent, as its thread and a bot's decision log say it: every trigger has its words. */
export const WAKE_LABEL: Record<WakeTrigger, string> = {
  event: msg("Board event"),
  goal: msg("Goal step"),
  interval: msg("Periodic check"),
  agent: msg("Message from an agent"),
  card: msg("Card handed over"),
  phone: msg("Message from your phone"),
  finding: msg("Health check found something"),
  schedule: msg("Routine"),
  github: "GitHub",
  retry: msg("Going on after an error"),
  merge: msg("A merge to main"),
};

/** What each failure class is called (the same words as a run's failure banner). */
export const BOT_FAILURE_LABEL: Record<FailureClass, string> = {
  auth: msg("Sign-in problem"),
  limit: msg("Limit reached"),
  timeout: msg("Timed out"),
  provider: msg("Provider trouble"),
  runtime: msg("Engine problem"),
  agent: msg("Agent stopped"),
  other: msg("Failed"),
};

/** A length of time as people say it: "40 s", "4 min", "1 h 20 min". */
export function formatSpan(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return t("{n} s", { n: seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("{n} min", { n: minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? t("{h} h", { h: hours }) : t("{h} h {m} min", { h: hours, m: rest });
}

/** A time of day, "14:05". */
export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
}

/** How long the turn in progress has run. */
export function elapsedMs(bot: BotView, now: number): number | undefined {
  return bot.turn ? Math.max(0, now - Date.parse(bot.turn.startedAt)) : undefined;
}

/**
 * About how long the turn has left: from the plan when a step is done and some are left, else from its usual
 * turn length. Undefined when there is nothing to go on, or the turn already ran past its usual length.
 */
export function remainingMs(bot: BotView, now: number): number | undefined {
  const elapsed = elapsedMs(bot, now);
  if (elapsed === undefined) return undefined;
  const plan = bot.turn?.plan;
  if (plan && plan.done > 0 && plan.total > plan.done)
    return (elapsed / plan.done) * (plan.total - plan.done);
  if (plan && plan.total > 0 && plan.done >= plan.total) return undefined;
  if (bot.typicalTurnMs !== undefined && bot.typicalTurnMs > elapsed) return bot.typicalTurnMs - elapsed;
  return undefined;
}

export type WorkTone = "busy" | "wait" | "error" | "idle" | "off";

export interface BotProgress {
  tone: WorkTone;
  /** One line: what it does and how far it is. */
  line: string;
  /** The plan step it is on, "Step 2 of 5: Read the pull request". */
  step?: string;
  /** The tool it runs (or ran last) in this turn. */
  doing?: string;
  /** "about 3 min left" or "longer than usual". */
  eta?: string;
  /** Why it stopped: the error's words. */
  problem?: string;
  /** Share of the plan done, 0 to 1, when there is a plan. */
  share?: number;
}

/** The bot's progress as the board and the agents panel say it. */
export function botProgress(bot: BotView, now: number): BotProgress {
  const failure = bot.failure;
  if (bot.turn) {
    const elapsed = elapsedMs(bot, now) ?? 0;
    const plan = bot.turn.plan;
    const left = remainingMs(bot, now);
    const late =
      left === undefined &&
      bot.typicalTurnMs !== undefined &&
      elapsed > bot.typicalTurnMs * 1.5 &&
      elapsed > 60_000;
    const step =
      plan && plan.total > 0
        ? plan.current
          ? t("Step {n} of {total}: {step}", {
              n: Math.min(plan.done + 1, plan.total),
              total: plan.total,
              step: plan.current,
            })
          : t("{done} of {total} steps done", { done: plan.done, total: plan.total })
        : undefined;
    return {
      tone: bot.state === "waiting" ? "wait" : "busy",
      line:
        bot.state === "waiting"
          ? t("Waiting for you · working for {span}", { span: formatSpan(elapsed) })
          : t("Working for {span}", { span: formatSpan(elapsed) }),
      ...(step ? { step } : {}),
      ...(bot.turn.doing ? { doing: bot.turn.doing } : {}),
      ...(left !== undefined
        ? { eta: t("about {span} left", { span: formatSpan(Math.max(left, 30_000)) }) }
        : late
          ? { eta: t("taking longer than usual") }
          : {}),
      ...(plan && plan.total > 0 ? { share: plan.done / plan.total } : {}),
    };
  }
  if (bot.state === "stuck" && failure)
    return {
      tone: "error",
      line: plural(
        failure.attempts,
        "Stopped after {count} error ({kind})",
        "Stopped after {count} errors ({kind})",
        {
          kind: t(BOT_FAILURE_LABEL[failure.kind]),
        },
      ),
      problem: failure.message,
    };
  if (bot.state === "retrying" && failure?.retryAt)
    return {
      tone: "error",
      line: t("{kind}: tries again at {time} (attempt {n})", {
        kind: t(BOT_FAILURE_LABEL[failure.kind]),
        time: clockTime(failure.retryAt),
        n: failure.attempts + 1,
      }),
      problem: failure.message,
    };
  if (bot.state === "queued")
    return {
      tone: "wait",
      line:
        bot.queuePosition === undefined || bot.queuePosition <= 1
          ? t("Next in line for a free turn")
          : t("Waiting for a free turn: {n} ahead of it", { n: bot.queuePosition - 1 }),
    };
  if (bot.state === "slowed" && bot.slowedUntil)
    return {
      tone: "wait",
      line: t("Slowed down until {time}: the plan window is nearly spent", {
        time: clockTime(bot.slowedUntil),
      }),
    };
  if (bot.state === "offline") return { tone: "wait", line: t("Waiting for the board to come online") };
  if (bot.state === "paused") return { tone: "off", line: t("Paused: wakes wait until you resume it") };
  if (bot.state === "off") return { tone: "off", line: t("Off: only messages reach it") };
  return {
    tone: "idle",
    line: bot.lastWakeAt
      ? t("Listening · last worked {span} ago", { span: formatSpan(now - Date.parse(bot.lastWakeAt)) })
      : t("Listening"),
  };
}

/** What `threadProgress` reads of a conversation: its timeline's items (`TimelineItem`). */
export interface ThreadItem {
  at: string;
  role?: string;
  event?: { kind: string; items?: readonly { text: string; status: string }[] };
}

/**
 * The progress of a chat or run that is not a bot, from its thread: the turn started at its latest message
 * from the user or another agent (or a wake), and its plan is the latest one after that. Undefined at rest.
 */
export function threadProgress(
  items: readonly ThreadItem[],
  busy: boolean,
  now: number,
): BotProgress | undefined {
  if (!busy) return undefined;
  const start = items.findLastIndex((item) => item.role === "user" || item.event?.kind === "wake");
  const startedAt = start === -1 ? undefined : items[start]?.at;
  const todo = items.slice(Math.max(0, start)).findLast((item) => item.event?.kind === "todo")?.event?.items;
  const plan =
    todo && todo.length > 0
      ? {
          done: todo.filter((item) => item.status === "done").length,
          total: todo.length,
          ...(todo.find((item) => item.status === "in_progress")
            ? { current: todo.find((item) => item.status === "in_progress")?.text as string }
            : {}),
        }
      : undefined;
  if (!startedAt) return { tone: "busy", line: t("Working") };
  // The same words as a bot's: a turn with a plan, without a usual length to go on.
  const asBot = {
    state: "thinking",
    turn: { startedAt, ...(plan ? { plan } : {}) },
  } as unknown as BotView;
  return botProgress(asBot, now);
}

const LATEST = / \(latest\)$/;

/**
 * The models a bot may run on, each once. A provider's "(latest)" alias and the dated snapshot of the same name
 * are one model, so the alias stays, under the plain name, and the snapshot goes. `keep` (the model chosen now)
 * stays listed whatever it is; when it is such a snapshot, the alias keeps its "(latest)" to tell them apart.
 */
export function distinctModels(models: readonly ModelView[], keep?: string): ModelView[] {
  const key = (model: ModelView) => `${model.provider}/${model.name.replace(LATEST, "")}`;
  const aliases = new Set(models.filter((m) => LATEST.test(m.name)).map(key));
  const kept = models.find((m) => m.ref === keep && !LATEST.test(m.name) && aliases.has(key(m)));
  return models.flatMap((model) => {
    if (LATEST.test(model.name))
      return [kept && key(kept) === key(model) ? model : { ...model, name: model.name.replace(LATEST, "") }];
    return aliases.has(key(model)) && model !== kept ? [] : [model];
  });
}
