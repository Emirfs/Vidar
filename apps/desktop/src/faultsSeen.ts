/**
 * The box faults the owner marked seen, kept on this device. A box reports a fault for as long as it holds
 * and nothing in the app ends one, so its card on Home would wait for ever with nothing to answer. Seen
 * takes it out of what waits until the box reports something the owner has not seen: another fault, the
 * same one once more, or the same one begun again. A box that is offline does not wait either: its faults
 * are its last words, and its face already says it is gone. The fault stays on the box's page and its face.
 */
import type { DeviceFault, DeviceSummary } from "@vidar/protocol";
import { useSyncExternalStore } from "react";

const SEEN_KEY = "vidar.faultsSeen";

/** By device: when its faults were marked seen, and how often each had been counted by then. */
export type FaultsSeen = Readonly<Record<string, { at: string; counts: Readonly<Record<string, number>> }>>;

function load(): FaultsSeen {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "null");
    if (stored && typeof stored === "object") return stored as FaultsSeen;
  } catch {}
  return {};
}

let state: FaultsSeen | undefined;
const listeners = new Set<() => void>();

const current = (): FaultsSeen => {
  state ??= load();
  return state;
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The faults of a box that wait for the owner: an online box's, without those marked seen. */
export function unseenFaults(seen: FaultsSeen, device: DeviceSummary): DeviceFault[] {
  if (!device.online) return [];
  const mark = seen[device.id];
  return (device.info?.faults ?? []).filter((fault) => {
    const counted = mark?.counts[fault.code];
    return (
      !mark ||
      counted === undefined ||
      (fault.count ?? 0) > counted ||
      (fault.since !== undefined && fault.since > mark.at)
    );
  });
}

/** Marks the faults the box reports now as seen. */
export function markFaultsSeen(device: DeviceSummary): void {
  const counts = Object.fromEntries(
    (device.info?.faults ?? []).map((fault) => [fault.code, fault.count ?? 0]),
  );
  state = { ...current(), [device.id]: { at: new Date().toISOString(), counts } };
  localStorage.setItem(SEEN_KEY, JSON.stringify(state));
  for (const listener of listeners) listener();
}

export function useFaultsSeen(): FaultsSeen {
  return useSyncExternalStore(subscribe, current);
}
