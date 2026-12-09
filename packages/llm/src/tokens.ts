/**
 * Rough token counts, for decisions that cannot wait for a provider's real count: how much output to ask for,
 * where compaction cuts. Text is about four characters a token. An image is not: its base64 data is hundreds
 * of kilobytes, while providers bill it by pixel area, capped near this many tokens (Anthropic scales images
 * down to about 1.15 megapixels, about 1,600 tokens; OpenAI's and Google's tiles stay below it).
 */
import type { Context, Message } from "./messages.ts";

export const IMAGE_TOKENS = 1_600;

const textTokens = (text: string): number => Math.ceil(text.length / 4);

/** Rough tokens of one message's content: its text as written, each image at `IMAGE_TOKENS`. */
export function estimateMessageTokens(message: Message): number {
  const { content } = message;
  if (typeof content === "string") return textTokens(content);
  let tokens = 0;
  for (const block of content) {
    tokens += block.type === "image" ? IMAGE_TOKENS : textTokens(JSON.stringify(block));
  }
  return tokens;
}

/** Rough tokens of a whole request: system prompt, tool definitions and messages. */
export function estimateContextTokens(context: Context): number {
  let tokens = textTokens(context.systemPrompt ?? "");
  for (const tool of context.tools ?? []) tokens += textTokens(JSON.stringify(tool));
  for (const message of context.messages) tokens += estimateMessageTokens(message);
  return tokens;
}
