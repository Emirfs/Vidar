/**
 * What the Crew page and its panel tabs share in this window: the chosen bot, the pair whose conversation is
 * filtered, the line under the pointer, and a card to bring into view. The page's map and the panel's
 * conversation live in different trees (the panel is the window's), so they meet here.
 */
import { useSyncExternalStore } from "react";

export interface CrewState {
  /** The chosen bot's id. */
  selected?: string;
  /** The pair key (`pairKey`) the conversation is filtered to. */
  filter?: string;
  /** The pair whose line lights up: a message or card under the pointer, or the line itself. */
  hover?: string;
  /** A card in the pinned stack to scroll to and flash, with a counter so the same one flashes again. */
  focus?: { key: string; at: number };
}

let state: CrewState = {};
const listeners = new Set<() => void>();

export function setCrew(next: (current: CrewState) => CrewState): void {
  const changed = next(state);
  if (changed === state) return;
  state = changed;
  for (const listener of listeners) listener();
}

export function useCrew(): CrewState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

/** Chooses a bot (or none): the conversation's filter goes. */
export function selectBot(botId: string | undefined): void {
  setCrew((current) => ({ ...current, selected: botId, filter: undefined }));
}

/** Filters the conversation to a pair (or shows all again); the chosen bot goes. */
export function filterPair(pair: string | undefined): void {
  setCrew((current) => ({ ...current, filter: pair, selected: undefined }));
}

export function hoverPair(pair: string | undefined): void {
  setCrew((current) => (current.hover === pair ? current : { ...current, hover: pair }));
}

export function focusCard(key: string): void {
  setCrew((current) => ({ ...current, selected: undefined, focus: { key, at: Date.now() } }));
}
