/**
 * What a message carries besides its text (the composer's + menu, a pasted screenshot, a box's serial log):
 * images go to the model as image blocks, text files as text blocks after the message. Stored messages
 * keep only an `AttachmentRef` per attachment (its kind and name) to show under the message; the model's
 * copy keeps the content so the conversation replays after a restart.
 */
import { z } from "zod";

/** Image types every provider Vidar speaks to takes. */
export const ATTACHMENT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
/** At most this many attachments per message. */
export const ATTACHMENTS_MAX = 8;
/** One image's base64 at most (about 3.7 MB of image); the composer scales larger pictures down first. */
export const ATTACHMENT_IMAGE_MAX_CHARS = 5_000_000;
/** One text file at most, in characters. */
export const ATTACHMENT_TEXT_MAX_CHARS = 200_000;
/** All of a message's attachments together, in characters, below the service's frame limit. */
export const ATTACHMENTS_TOTAL_MAX_CHARS = 16_000_000;

const name = z.string().trim().min(1).max(200);

export const ImageAttachment = z.object({
  kind: z.literal("image"),
  name,
  mimeType: z.enum(ATTACHMENT_IMAGE_TYPES),
  /** Base64, without a `data:` prefix. */
  data: z.string().min(1).max(ATTACHMENT_IMAGE_MAX_CHARS),
});
export type ImageAttachment = z.infer<typeof ImageAttachment>;

export const TextAttachment = z.object({
  kind: z.literal("text"),
  name,
  text: z.string().max(ATTACHMENT_TEXT_MAX_CHARS),
});
export type TextAttachment = z.infer<typeof TextAttachment>;

export const Attachment = z.discriminatedUnion("kind", [ImageAttachment, TextAttachment]);
export type Attachment = z.infer<typeof Attachment>;

/** A message's attachments, as `chat_create`, `chat_send` and `run_send` take them. */
export const Attachments = z
  .array(Attachment)
  .min(1)
  .max(ATTACHMENTS_MAX)
  .refine(
    (list) =>
      list.reduce((sum, a) => sum + (a.kind === "image" ? a.data.length : a.text.length), 0) <=
      ATTACHMENTS_TOTAL_MAX_CHARS,
    { message: "The attachments are too large together; send fewer or smaller files." },
  );

/** An attachment as a stored message names it: what it was and its file name. */
export const AttachmentRef = z.object({ kind: z.enum(["image", "text"]), name: z.string() });
export type AttachmentRef = z.infer<typeof AttachmentRef>;

/** The refs of `attachments`, or undefined when there are none. */
export function attachmentRefs(attachments: readonly Attachment[] | undefined): AttachmentRef[] | undefined {
  return attachments?.length ? attachments.map(({ kind, name }) => ({ kind, name })) : undefined;
}

/** The longest path `files_suggest` takes as its query. */
export const FILES_SUGGEST_QUERY_MAX = 200;
/** How many paths `files_suggest` answers with at most. */
export const FILES_SUGGEST_LIMIT = 30;
