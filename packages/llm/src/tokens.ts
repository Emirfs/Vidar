/**
 * Rough token counts, for decisions that cannot wait for a provider's real count: how much output to ask for,
 * where compaction cuts, what pruning a tool result frees. Text is about four characters a token. An image is
 * not: its base64 data is hundreds of kilobytes, while providers bill it by pixel area. Its size is read from
 * the picture's own header (PNG, JPEG, GIF, WebP) and counted as Anthropic does: scaled down to fit 1,568
 * pixels on the long edge and about 1.15 megapixels, then one token per 750 pixels (OpenAI's and Google's
 * tiles come out lower). A picture whose size cannot be read counts as `IMAGE_TOKENS`, about the most one
 * can cost.
 */
import type { Context, ImageContent, Message } from "./messages.ts";

export const IMAGE_TOKENS = 1_600;

const textTokens = (text: string): number => Math.ceil(text.length / 4);

const MAX_EDGE = 1_568;
const MAX_PIXELS = 1_150_000;
const PIXELS_PER_TOKEN = 750;
/** Base64 read for a JPEG's size: its frame header may come after an EXIF block with a thumbnail. */
const HEADER_CHARS = 65_536;

const be16 = (bytes: Uint8Array, at: number): number => ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
const le16 = (bytes: Uint8Array, at: number): number => (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
const le24 = (bytes: Uint8Array, at: number): number => le16(bytes, at) | ((bytes[at + 2] ?? 0) << 16);
const ascii = (bytes: Uint8Array, at: number, text: string): boolean =>
  [...text].every((char, index) => bytes[at + index] === char.charCodeAt(0));

/** The first bytes of base64 `data`; empty when it is not base64. */
function headOf(data: string, chars: number): Uint8Array {
  const length = Math.min(data.length, chars);
  try {
    const binary = atob(data.slice(0, length - (length % 4)));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
}

/** Width and height from a picture's header; undefined for another format or a damaged one. */
function pictureSize(data: string): { width: number; height: number } | undefined {
  const head = headOf(data, 64);
  if (head[0] === 0x89 && ascii(head, 1, "PNG"))
    return {
      width: (be16(head, 16) << 16) | be16(head, 18),
      height: (be16(head, 20) << 16) | be16(head, 22),
    };
  if (ascii(head, 0, "GIF8")) return { width: le16(head, 6), height: le16(head, 8) };
  if (ascii(head, 0, "RIFF") && ascii(head, 8, "WEBP")) {
    if (ascii(head, 12, "VP8 ")) return { width: le16(head, 26) & 0x3fff, height: le16(head, 28) & 0x3fff };
    if (ascii(head, 12, "VP8X")) return { width: le24(head, 24) + 1, height: le24(head, 27) + 1 };
    if (ascii(head, 12, "VP8L")) {
      const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = head.subarray(21, 25);
      return {
        width: 1 + (((b1 & 0x3f) << 8) | b0),
        height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
      };
    }
    return undefined;
  }
  if (head[0] !== 0xff || head[1] !== 0xd8) return undefined;
  // JPEG: segments up to the frame header (SOF0–SOF15 but DHT, JPG and DAC), which holds the size.
  const bytes = headOf(data, HEADER_CHARS);
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { width: be16(bytes, at + 7), height: be16(bytes, at + 5) };
    at += 2 + be16(bytes, at + 2);
  }
  return undefined;
}

/** Pictures are counted once: a conversation's images are estimated again on every call. */
const counted = new WeakMap<ImageContent, number>();

/** Rough tokens of one picture, by its pixel area as the provider scales it. */
export function imageTokens(image: ImageContent): number {
  const known = counted.get(image);
  if (known !== undefined) return known;
  const size = pictureSize(image.data);
  let tokens = IMAGE_TOKENS;
  if (size !== undefined && size.width > 0 && size.height > 0) {
    const pixels = size.width * size.height;
    const scale = Math.min(1, MAX_EDGE / Math.max(size.width, size.height), Math.sqrt(MAX_PIXELS / pixels));
    tokens = Math.max(1, Math.ceil((pixels * scale * scale) / PIXELS_PER_TOKEN));
  }
  counted.set(image, tokens);
  return tokens;
}

/** Rough tokens of one message's content: its text as written, each image by `imageTokens`. */
export function estimateMessageTokens(message: Message): number {
  const { content } = message;
  if (typeof content === "string") return textTokens(content);
  let tokens = 0;
  for (const block of content) {
    // A readable compaction summary is what the provider reads; an encrypted one is counted by its size.
    tokens +=
      block.type === "image"
        ? imageTokens(block)
        : block.type === "compaction"
          ? textTokens(block.summary || block.signature)
          : textTokens(JSON.stringify(block));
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
