/**
 * Turning what the user gives the composer (a picked file, a pasted screenshot, a box's serial log) into the
 * attachments `chat_send` and `run_send` carry. Pictures are scaled down to what models read anyway, so a
 * phone photo does not fill the service's frame; anything else must be text.
 */
import {
  ATTACHMENT_IMAGE_MAX_CHARS,
  ATTACHMENT_IMAGE_TYPES,
  ATTACHMENT_TEXT_MAX_CHARS,
  type Attachment,
  type SerialLine,
} from "@vidar/protocol";
import { t } from "./i18n.tsx";

/** The longest side models look at in full (Anthropic's advice); larger pictures are scaled to it. */
const IMAGE_MAX_SIDE = 1568;

type ImageType = (typeof ATTACHMENT_IMAGE_TYPES)[number];
const isImageType = (type: string): type is ImageType =>
  (ATTACHMENT_IMAGE_TYPES as readonly string[]).includes(type);

/** Base64 of a blob, without the `data:` prefix. */
async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** The picture drawn again at most `IMAGE_MAX_SIDE` wide and high: PNG, or JPEG when PNG stays too large. */
async function redrawn(blob: Blob): Promise<{ data: string; mimeType: ImageType }> {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type: ImageType, quality?: number) => {
    const { promise, resolve, reject } = Promise.withResolvers<Blob>();
    canvas.toBlob((out) => (out ? resolve(out) : reject(new Error("encode"))), type, quality);
    return promise;
  };
  const png = await base64(await encode("image/png"));
  if (png.length <= ATTACHMENT_IMAGE_MAX_CHARS) return { data: png, mimeType: "image/png" };
  return { data: await base64(await encode("image/jpeg", 0.85)), mimeType: "image/jpeg" };
}

/** A picture as an image attachment: kept as it is when it is small enough, else redrawn smaller. */
export async function imageAttachment(blob: Blob, name: string): Promise<Attachment> {
  if (isImageType(blob.type) && blob.size <= 1_500_000) {
    const bitmap = await createImageBitmap(blob).catch(() => undefined);
    const fits = bitmap !== undefined && Math.max(bitmap.width, bitmap.height) <= IMAGE_MAX_SIDE;
    bitmap?.close();
    if (fits) return { kind: "image", name, mimeType: blob.type, data: await base64(blob) };
  }
  try {
    return { kind: "image", name, ...(await redrawn(blob)) };
  } catch {
    throw new Error(t("{name} could not be read as a picture.", { name }));
  }
}

/** A picked or dropped file: a picture (not SVG, which is text) as an image, anything else as text. */
export async function fileAttachment(file: File): Promise<Attachment> {
  if (file.type.startsWith("image/") && file.type !== "image/svg+xml")
    return imageAttachment(file, file.name);
  if (file.size > ATTACHMENT_TEXT_MAX_CHARS * 4)
    throw new Error(t("{name} is too large to attach; attach a part of it.", { name: file.name }));
  const text = await file.text();
  if (text.includes("\u0000"))
    throw new Error(t("{name} is neither a text file nor a picture.", { name: file.name }));
  if (text.length > ATTACHMENT_TEXT_MAX_CHARS)
    throw new Error(t("{name} is too large to attach; attach a part of it.", { name: file.name }));
  return { kind: "text", name: file.name, text };
}

/** `HH-MM` of now, for the names of screenshots and logs taken now. */
const clock = (now: Date) =>
  `${String(now.getHours()).padStart(2, "0")}-${String(now.getMinutes()).padStart(2, "0")}`;

/** A screenshot's file name, from when it was taken. */
export const screenshotName = (now = new Date()) => t("screen-{time}.png", { time: clock(now) });

/**
 * The picture on the clipboard (a screenshot taken with Win+Shift+S or Print Screen) as an image attachment;
 * undefined when the clipboard holds none.
 */
export async function clipboardImage(): Promise<Attachment | undefined> {
  const items = await navigator.clipboard.read();
  for (const item of items) {
    const type = item.types.find((kind) => kind.startsWith("image/"));
    if (type) return imageAttachment(await item.getType(type), screenshotName());
  }
  return undefined;
}

/** A box's serial lines as a text attachment named after the box and the time, one `time ⇄ text` per line. */
export function serialLogAttachment(box: string, lines: readonly SerialLine[], now = new Date()): Attachment {
  const arrow = { rx: "<", tx: ">", note: "#" } as const;
  const text = lines.map((line) => `${line.at.slice(11, 23)} ${arrow[line.kind]} ${line.text}`).join("\n");
  return {
    kind: "text",
    name: t("serial-log-{box}-{time}.txt", { box, time: clock(now) }),
    text: text.slice(-ATTACHMENT_TEXT_MAX_CHARS),
  };
}
