/**
 * The thinking level of each message (ADR 0065): a level the user picked, else one picked from the message by
 * a local rule (`auto`, or nothing picked); and the conversation's level, recorded on its user messages so the
 * request's head stays the same when the level changes and a restored chat sends the same bytes.
 */
import {
  type Message,
  type ModelInfo,
  nearestLevel,
  type ThinkingEffort,
  type UserMessage,
} from "@vidar/llm";
import type { ThinkingChoice } from "@vidar/protocol";

/** Code, a stack trace or an error: the message wants careful reading. */
const CODE = /```|^\s*(?:at \S+ \(|File "|Traceback)|\b\w+(?:Error|Exception)\b|^ {4,}\S/m;
/** Words that ask for reasoning rather than a quick answer, English and Turkish. */
const REASONING =
  /\b(?:why|how|explain|design|architect|debug|refactor|implement|plan|compare|prove|optimi[sz]e|investigate|analy[sz]e)|(?:^|[\s,.;:!?(])(?:neden|niye|nasıl|açıkla|tasarla|planla|karşılaştır|incele|analiz|hata ayıkla)/i;
/** Longer than this, a message carries enough to think about at length. */
const LONG = 1_500;
/** Shorter than this and without a question, a message is a quick one ("yes", "go on", "thanks"). */
const SHORT = 200;

/**
 * `auto`'s level for a message, from the message alone, without a model call: high for code, a stack trace, a
 * long message, or a long one that asks for reasoning; medium for a question, reasoning words, attachments or
 * a message of some length; low for a short reply.
 */
export function autoEffort(text: string, attachments = 0): ThinkingEffort {
  const words = text.trim();
  if (words.length > LONG || CODE.test(words)) return "high";
  const reasoning = REASONING.test(words);
  if (reasoning && words.length > SHORT) return "high";
  if (reasoning || attachments > 0 || words.includes("?") || words.length > SHORT) return "medium";
  return "low";
}

/**
 * The level a message is worked at: a picked level as it is; with `auto` or nothing picked (gateways, calls,
 * schedules), `autoEffort`'s pick within the model's levels. Undefined for a listed model without levels; a
 * model the list does not have gets the pick unclamped, and the wire drops what it does not take.
 */
export function messageEffort(
  choice: ThinkingChoice | undefined,
  model: ModelInfo | undefined,
  text: string,
  attachments = 0,
): ThinkingEffort | undefined {
  if (choice !== undefined && choice !== "auto") return choice;
  if (model === undefined) return autoEffort(text, attachments);
  const levels = model.thinkingLevels;
  return levels === undefined ? undefined : nearestLevel(autoEffort(text, attachments), levels);
}

const recorded = (message: Message): message is UserMessage & { thinking: ThinkingEffort } =>
  message.role === "user" && message.thinking !== undefined;

/** The conversation's level: the first one its user messages recorded, which every request sends on top. */
export const conversationEffort = (messages: readonly Message[]): ThinkingEffort | undefined =>
  messages.find(recorded)?.thinking;

/** The level in force after `messages`: the last one recorded. */
export const effortInForce = (messages: readonly Message[]): ThinkingEffort | undefined =>
  messages.findLast(recorded)?.thinking;

/**
 * A compacted conversation starts over from `level`, the one in force before it: its new head is sent anyway,
 * so the level goes on its first user message and the earlier changes are dropped.
 */
export function restartEffort(messages: readonly Message[], level: ThinkingEffort | undefined): Message[] {
  const first = messages.findIndex((message) => message.role === "user");
  return messages.map((message, index): Message => {
    if (message.role !== "user" || (index !== first && message.thinking === undefined)) return message;
    if (index === first && level !== undefined) return { ...message, thinking: level };
    const { thinking: _, ...rest } = message;
    return rest;
  });
}
