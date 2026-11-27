/**
 * The New chat button of a conversation: the start screen it opens begins in that conversation's folder,
 * model and kind (a chat, or a run of cockpit's agent). Taken once by the next start screen to appear.
 */
export interface StartFrom {
  folder: string;
  model: string;
  mode: "chat" | "cockpit";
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
