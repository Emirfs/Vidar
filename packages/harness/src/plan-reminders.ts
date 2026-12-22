/**
 * Plan reminders: the loop keeps the agent from ending a turn while steps of its plan (`todo`) are still
 * open, nudges it to keep the plan current during long stretches of work, and can make a plan the first
 * step of a conversation. Adapted from omp's todo tracker (oh-my-pi, MIT licence,
 * `packages/coding-agent/src/session/todo-tracker.ts`), which settled these rules over many releases:
 *
 * - A turn that ends with open steps gets a reminder listing them and goes on, at most `max` times per user
 *   message. A reminder that brought no tool call is not repeated, and an answer that hands a question to
 *   the user is left alone: the user's reply is the next step.
 * - After 12 tool calls that changed something without a plan update, a hidden nudge asks the agent to mark
 *   what it finished; at most twice until the plan changes.
 * - With `firstPlan`, the first message of a conversation must start with a `todo` call that covers the
 *   whole request. The message asks for it (`FIRST_PLAN`); the loop does not force the tool with
 *   `tool_choice`, since a choice that changes between calls rewrites the provider's message cache, and one
 *   that stays forced for the whole message would never let the turn end (ADR 0062).
 */
import type { TodoItem } from "@vidar/protocol";

export interface PlanReminderSettings {
  /** Off: no reminder, no nudge and no forced first plan. */
  enabled: boolean;
  /** Reminders at most per user message when the agent stops with open steps. */
  max: number;
  /** The first message of a conversation starts with a plan covering the whole request. */
  firstPlan: boolean;
}

/** As omp's todo tracker starts: reminders and nudges on, a first plan only when the owner asks for one. */
export const DEFAULT_PLAN_REMINDERS: PlanReminderSettings = { enabled: true, max: 3, firstPlan: false };
export const PLAN_REMINDERS_MAX = 5;

/**
 * The settings one session runs with: a consultation gets none; a bot (and a device's agent, which is a
 * bot) at most one reminder and no forced first plan, since every wake would pay for them; an unattended
 * session (started by a schedule, a task or a gateway) no forced first plan, since nobody reads it.
 */
export function sessionPlanSettings(
  chosen: PlanReminderSettings,
  session: { consult: boolean; bot: boolean; unattended?: boolean },
): PlanReminderSettings {
  if (session.consult) return { ...chosen, enabled: false };
  if (session.bot) return { ...chosen, max: Math.min(chosen.max, 1), firstPlan: false };
  return session.unattended ? { ...chosen, firstPlan: false } : chosen;
}

/** Changes without a plan update before a nudge. */
const NUDGE_AFTER = 12;
/** Unanswered nudges before going quiet until the plan changes. */
const NUDGES_PER_CYCLE = 2;

/** What the loop does when the agent stopped with open steps. */
export interface StopReminder {
  /** Goes to the model as the next user message. */
  text: string;
  /** The open steps, as the plan names them. */
  open: string[];
  attempt: number;
  max: number;
}

/** Done, dropped and untried steps are closed; a dropped or untried one carries its reason for the user. */
export const isOpenStep = (item: TodoItem): boolean =>
  item.status === "pending" || item.status === "in_progress";
const isOpen = isOpenStep;

/**
 * The reminder and nudge budgets of one session; `settings` is read at each decision, so a change in the
 * app applies to the next turn.
 */
export class PlanGuard {
  readonly #settings: () => PlanReminderSettings;
  #reminders = 0;
  #awaitingProgress = false;
  #changesSinceTouch = 0;
  #nudges = 0;

  constructor(settings: () => PlanReminderSettings) {
    this.#settings = settings;
  }

  /** A new user message: the reminder and nudge budgets start over. */
  resetCycle(): void {
    this.#reminders = 0;
    this.#awaitingProgress = false;
    this.#changesSinceTouch = 0;
    this.#nudges = 0;
  }

  /** A tool call finished; `changed`: it succeeded and may have changed something (write or exec tier). */
  onToolResult(name: string, changed: boolean): void {
    if (name === "todo") this.#changesSinceTouch = 0;
    else if (changed) this.#changesSinceTouch++;
    this.#awaitingProgress = false;
  }

  /** The plan was written (by the agent or the user): the nudge budget re-arms. */
  onPlanChanged(): void {
    this.#nudges = 0;
  }

  /** The reminder for an answer that ended the turn, or undefined to let the turn end. */
  stop(items: readonly TodoItem[], answer: string): StopReminder | undefined {
    const settings = this.#settings();
    if (!settings.enabled || this.#awaitingProgress) return undefined;
    const max = Math.max(0, Math.min(PLAN_REMINDERS_MAX, Math.floor(settings.max)));
    if (this.#reminders >= max) return undefined;
    const open = items.flatMap((item, index) =>
      isOpen(item) ? [{ number: index + 1, text: item.text }] : [],
    );
    if (open.length === 0) {
      this.#reminders = 0;
      return undefined;
    }
    if (awaitingAnswer(answer)) return undefined;
    this.#reminders++;
    this.#changesSinceTouch = 0;
    this.#awaitingProgress = true;
    const list = open.map((step) => `${step.number}. ${step.text}`).join("\n");
    const text = [
      "<system-reminder>",
      `You stopped with ${open.length} open step(s) in your plan:`,
      list,
      "",
      "Continue working on them, or mark them done with the todo tool if they are finished. If one cannot or should not be done now, mark it dropped and say why in your answer; never leave it silently.",
      `(Reminder ${this.#reminders}/${max})`,
      "</system-reminder>",
    ].join("\n");
    return { text, open: open.map((step) => step.text), attempt: this.#reminders, max };
  }

  /** The hidden nudge to send after a batch of tool calls, or undefined. */
  nudge(items: readonly TodoItem[]): string | undefined {
    if (!this.#settings().enabled) return undefined;
    if (this.#nudges >= NUDGES_PER_CYCLE || this.#changesSinceTouch < NUDGE_AFTER) return undefined;
    const open = items.filter(isOpen).length;
    if (open === 0) return undefined;
    this.#changesSinceTouch = 0;
    this.#nudges++;
    return [
      "<system-reminder>",
      `${open} step${open === 1 ? "" : "s"} of your plan still open. If you finished a step since your last todo update, mark it done now so the user sees the progress; otherwise keep working.`,
      "</system-reminder>",
    ].join("\n");
  }

  /**
   * The instruction that makes the first message of a conversation start with a plan, or undefined: only with
   * `firstPlan`, before any earlier user message, while the plan is empty, and not for a plain question or
   * exclamation. `checks`: the gate that refuses a step without a check is on, so the plan is asked for them.
   */
  firstPlan(
    text: string,
    firstMessage: boolean,
    items: readonly TodoItem[],
    checks: boolean,
  ): string | undefined {
    const settings = this.#settings();
    if (!settings.enabled || !settings.firstPlan || !firstMessage || items.length > 0) return undefined;
    const trimmed = text.trimEnd();
    if (trimmed === "" || trimmed.endsWith("?") || trimmed.endsWith("!")) return undefined;
    return checks ? FIRST_PLAN_CHECKED : FIRST_PLAN;
  }
}

const firstPlan = (step: string): string =>
  [
    "<system-reminder>",
    "Before substantive work, set a plan.",
    "You MUST call todo first in this turn, with items that cover the entire request, from investigation through implementation and verification, not just the next step.",
    "Give every separate thing the user asked for its own step, so that none of them is lost.",
    step,
    "After todo succeeds, continue the request in the same turn. Call todo again only when the state of a step changes.",
    "</system-reminder>",
  ].join("\n");

/** Makes the first model call of a conversation set the plan. */
export const FIRST_PLAN = firstPlan("Each step is a concise, specific label of 5-10 words.");
/** The same with the checks gate on: a step without a check would be refused. */
export const FIRST_PLAN_CHECKED = firstPlan(
  "Each step is a concise, specific label of 5-10 words, with its surfaces (desktop, phone, service, bot, device, text, docs) and a check: how it will be shown to work.",
);

/** Added to a message the user sent while the agent worked. */
export const STEER_TO_PLAN =
  "[Sent while you were working. If it asks for something new, add it to your plan with the todo tool before you go on; do not drop anything it asks for.]";

// Whether an answer hands control back to the user, with Turkish added.

const MARKDOWN_PROMPT_PREFIX_RE = /^(?:>\s*)?(?:(?:[-*+]|\d+[.)])\s+)*/;
const PROMPT_LABEL_RE = /^(?:q(?:uestion)?|ask|soru)\s*\d*\s*[:.)-]\s*/i;
const INLINE_EMPHASIS_RE = /(\*\*|__)(.*?)\1/g;
const OPTION_LINE_RE = /^(?:[-*+]|\d+[.)])\s+\S/;
const RECOMMENDATION_RE =
  /^(?:➡️?|(?:i(?:'d| would)?\s+recommend|(?:my\s+)?recommendation)\b|recommended\s*[:：]|önerim\b|tavsiyem\b)/iu;
const CHOICE_CONFIRMATION_RE = /^(?:go|proceed|continue|stick)\s+with\b/i;
const QUESTION_PROMPT_RE =
  /^(?:what|which|when|where|why|how|who|whom|whose|do|does|did|can|could|would|will|should|is|are|am|may|shall)\b/i;
const USER_DIRECTED_PROMPT_RE = /\b(?:you|your|we|our)\b/i;
const ADDRESSEE_RE = /\b(?:you|your)\b/i;
const USER_RESPONSE_CUE_RE =
  /^(?:please\s+)?(?:confirm|reply|choose|pick|decide|advise|answer|approve)\b|^(?:please\s+)?(?:let\s+me\s+know|(?:tell|message|ping)\s+me)\b|^(?:if|once|when)\s+you\s+(?:confirm|approve|agree|allow|okay|ok|give)\b/i;
const LEADING_CONNECTIVE_RE =
  /^(?:and|or|so|then|also|otherwise|alternatively|separately|finally)\b,?\s*(?=(?:please\b|let\s+me\s+know\b|(?:tell|message|ping)\s+me\b|(?:if|once|when)\s+you\b))/i;
/** Turkish asks that end without a question mark: "onaylarsan devam ederim", "haber ver", "söyle". */
const TURKISH_CUE_RE =
  /(?:onaylarsan|onaylarsanız|haber ver|söyle(?:yin)?|bildir(?:in)?|seç(?:in)?|karar ver)\b[^.?!]*$/iu;
const SENTENCE_BREAK_RE = /(?<=[.!?…])\s+|(?<=[。！？])/;
/** A "?"-terminated line with any non-ASCII letter is real prose; Turkish has ç, ğ, ı, ö, ş, ü. */
const NON_ASCII_TEXT_RE = /[\u0080-\u{10FFFF}]/u;
/**
 * Turkish questions that may be plain ASCII: a yes/no particle ("Devam edeyim mi?"), a question word
 * ("Hangisini…?", "Nasıl…?") or a second-person ending ("…tercih edersin?").
 */
const TURKISH_QUESTION_RE =
  /(?:^|\s)m[iıuü](?:[sy]\w*)?\s*[?？]\s*$|s[iıuü]n(?:[iıuü]z)?\s*[?？]\s*$|^(?:hangi|neden|niye|nasıl|nerede|nereye|kim|kaç|ne)\p{L}*\b/iu;
const WRAPPED_EMPHASIS_RE = /^(\*\*\*|\*\*|\*|___|__|_)([\s\S]+)\1$/;

interface PromptLine {
  text: string;
  hadPromptLabel: boolean;
}

function promptLine(line: string): PromptLine {
  const withoutMarkdownPrefix = line
    .trim()
    .replace(INLINE_EMPHASIS_RE, "$2")
    .replace(MARKDOWN_PROMPT_PREFIX_RE, "")
    .trim();
  const withoutPromptLabel = withoutMarkdownPrefix.replace(PROMPT_LABEL_RE, "").trim();
  const withoutEmphasis = withoutPromptLabel.replace(WRAPPED_EMPHASIS_RE, "$2").trim();
  return { text: withoutEmphasis, hadPromptLabel: withoutPromptLabel !== withoutMarkdownPrefix };
}

function isQuestionPromptLine(line: string): boolean {
  const candidate = promptLine(line);
  if (!/[?？]\s*$/.test(candidate.text)) return false;
  return (
    candidate.hadPromptLabel ||
    QUESTION_PROMPT_RE.test(candidate.text) ||
    CHOICE_CONFIRMATION_RE.test(candidate.text) ||
    USER_DIRECTED_PROMPT_RE.test(candidate.text) ||
    NON_ASCII_TEXT_RE.test(candidate.text) ||
    TURKISH_QUESTION_RE.test(candidate.text)
  );
}

function isResponseCueLine(line: string): boolean {
  const candidate = promptLine(line)
    .text.replace(/[.!?。！？]+$/, "")
    .replace(LEADING_CONNECTIVE_RE, "")
    .trim();
  return USER_RESPONSE_CUE_RE.test(candidate) || TURKISH_CUE_RE.test(candidate);
}

/** How a closing span hands control back, strongest first. */
type ClosingAsk = "none" | "question" | "request" | "cue";

function askOf(span: string): ClosingAsk {
  if (isResponseCueLine(span)) return "cue";
  if (!isQuestionPromptLine(span)) return "none";
  const candidate = promptLine(span);
  return candidate.hadPromptLabel ||
    ADDRESSEE_RE.test(candidate.text) ||
    NON_ASCII_TEXT_RE.test(candidate.text)
    ? "request"
    : "question";
}

/** The last two sentences of the prose lines closing `paragraph`; a list item ends the walk. */
function closingSentences(paragraph: string): string[] {
  const sentences: string[] = [];
  const lines = paragraph.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0 && sentences.length < 2; index--) {
    const line = (lines[index] ?? "").trim();
    if (OPTION_LINE_RE.test(line)) break;
    const lineSentences = line.split(SENTENCE_BREAK_RE).filter(Boolean);
    sentences.unshift(...lineSentences.slice(sentences.length - 2));
  }
  return sentences;
}

function closingAsk(paragraph: string): ClosingAsk {
  const lastLine = paragraph.slice(paragraph.lastIndexOf("\n") + 1).trim();
  const sentences = closingSentences(paragraph);
  const asks = [askOf(lastLine), ...sentences.slice(-1).map(askOf)];
  const foreignQuestion =
    sentences.length === 2 &&
    NON_ASCII_TEXT_RE.test(sentences[0] ?? "") &&
    isQuestionPromptLine(sentences[0] ?? "");
  if (asks.includes("cue")) return "cue";
  if (foreignQuestion || asks.includes("request")) return "request";
  return asks.includes("question") ? "question" : "none";
}

/** Whether the answer ends by waiting for the user: a question, a choice of options, or "tell me…". */
export function awaitingAnswer(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "") return false;
  const paragraphs = trimmed.split(/\r?\n\s*\r?\n/);
  const lastParagraph = paragraphs.at(-1)?.trim() ?? "";
  if (closingAsk(lastParagraph) !== "none") return true;
  // A one-line closing note does not withdraw an instruction in the paragraph before it.
  const previousParagraph = paragraphs.at(-2)?.trim();
  if (previousParagraph && !OPTION_LINE_RE.test(lastParagraph)) {
    const previousAsk = closingAsk(previousParagraph);
    if (previousAsk === "cue" && !lastParagraph.includes("\n")) return true;
    const openingLine = lastParagraph.split(/\r?\n/, 1)[0] ?? "";
    if (previousAsk !== "none" && RECOMMENDATION_RE.test(promptLine(openingLine).text)) return true;
  }
  // Options and a recommendation do not answer the question on the user's behalf.
  let optionCount = 0;
  let hasRecommendation = false;
  const lines = trimmed.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = (lines[index] ?? "").trim();
    if (!line) continue;
    if (OPTION_LINE_RE.test(line)) {
      optionCount++;
      continue;
    }
    const candidate = promptLine(line);
    if (optionCount > 0) {
      return (
        optionCount >= 2 &&
        isQuestionPromptLine(line) &&
        (hasRecommendation ||
          candidate.hadPromptLabel ||
          USER_DIRECTED_PROMPT_RE.test(candidate.text) ||
          CHOICE_CONFIRMATION_RE.test(candidate.text) ||
          NON_ASCII_TEXT_RE.test(candidate.text))
      );
    }
    if (RECOMMENDATION_RE.test(candidate.text)) {
      hasRecommendation = true;
      continue;
    }
    return false;
  }
  return false;
}
