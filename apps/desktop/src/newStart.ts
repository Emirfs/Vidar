/**
 * The New chat button of a conversation (a chat or a run of Vidar's agent): the start screen it opens begins
 * a chat in that conversation's folder with its model. Taken once by the next start screen to appear.
 */
export interface StartFrom {
  folder: string;
  model: string;
}

let next: StartFrom | undefined;

/** Remembers where the next start screen begins; call right before opening it. */
export function startLike(from: StartFrom): void {
  next = from;
}

/** What the next start screen begins with, if a New chat button asked; it stays until `forgetStart`. */
export const pendingStart = (): StartFrom | undefined => next;

/** The start screen took it: a start screen opened another way begins as usual. */
export function forgetStart(): void {
  next = undefined;
}

/** How long after a start screen closes its folder is still offered to the one that replaces it. */
const REMOUNT_MS = 2000;
let left: { folder: string; at: number } | undefined;

/**
 * A start screen closes with a folder chosen. Splitting its pane (the Git chip opens the Git client
 * beside it) mounts the screen again at once, and it should keep the folder.
 */
export function leaveStart(folder: string): void {
  left = folder ? { folder, at: Date.now() } : undefined;
}

/** The folder a start screen that closed a moment ago had; taken once. */
export function takeLeftFolder(): string | undefined {
  const folder = left && Date.now() - left.at < REMOUNT_MS ? left.folder : undefined;
  left = undefined;
  return folder;
}
