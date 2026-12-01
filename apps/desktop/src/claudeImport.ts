/**
 * Sending a Claude export to the service (ADR 0025): the file is read in the page and sent in
 * `IMPORT_CHUNK_BYTES` chunks as base64 (`import_upload`), so it works the same from the file picker, from
 * a drop on the window, in the browser and from a team member's phone. A file dropped on the window is
 * handed to the Import page through `offerClaudeExport`, which keeps it until the page takes it.
 */
import { type Ack, IMPORT_CHUNK_BYTES, IMPORT_MAX_BYTES } from "@cockpit/protocol";
import type { Request } from "./store.tsx";

function base64(bytes: Uint8Array): string {
  let text = "";
  // In slices: spreading megabytes into one call overflows the stack.
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/**
 * Sends `file` to the service; resolves to the upload id, or throws with the service's reason. `progress`
 * hears the share sent so far (0–1).
 */
export async function uploadExport(
  request: (request: Request) => Promise<Ack>,
  file: Blob,
  progress: (share: number) => void,
): Promise<string> {
  if (file.size > IMPORT_MAX_BYTES) throw new Error(`> ${IMPORT_MAX_BYTES / 1024 / 1024} MB`);
  const uploadId = crypto.randomUUID();
  for (let offset = 0; offset < file.size || offset === 0; offset += IMPORT_CHUNK_BYTES) {
    const chunk = new Uint8Array(await file.slice(offset, offset + IMPORT_CHUNK_BYTES).arrayBuffer());
    if (chunk.length === 0) break;
    const ack = await request({ type: "import_upload", uploadId, offset, data: base64(chunk) });
    if (!ack.ok) throw new Error(ack.error ?? "upload failed");
    progress(Math.min(1, (offset + chunk.length) / file.size));
  }
  return uploadId;
}

let pending: File | undefined;
const takers = new Set<(file: File) => void>();

/** A Claude export dropped on the window: the open Import page takes it, else the next one to open. */
export function offerClaudeExport(file: File): void {
  const [taker] = takers;
  if (taker) taker(file);
  else pending = file;
}

/** The Import page listens while it is open; it gets a file dropped before it opened at once. */
export function takeClaudeExports(taker: (file: File) => void): () => void {
  takers.add(taker);
  if (pending) {
    const file = pending;
    pending = undefined;
    taker(file);
  }
  return () => {
    takers.delete(taker);
  };
}
