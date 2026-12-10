/**
 * The design line's motion (ADR 0043, docs/design-line.md) for what CSS alone cannot start: a view that
 * changes inside the same element, and something that leaves before it is removed. Only opacity and
 * transform move, so the compositor does the work; with reduced motion nothing moves.
 */
import {
  cloneElement,
  isValidElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

export const reducedMotion = (): boolean =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Fades and lifts `element` in, as a new view arriving: 200 ms, 4 px. */
export function enter(element: HTMLElement | null, lift = 4, ms = 200): void {
  if (!element || reducedMotion() || typeof element.animate !== "function") return;
  element.animate(
    [
      { opacity: 0, transform: `translateY(${lift}px)` },
      { opacity: 1, transform: "none" },
    ],
    { duration: ms, easing: EASE },
  );
}

/** Plays `enter` on the element each time `key` changes, the first time included. */
export function useEnterOn<T extends HTMLElement>(key: unknown): React.RefObject<T | null> {
  const ref = useRef<T>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on each new key.
  useLayoutEffect(() => enter(ref.current), [key]);
  return ref;
}

/** How long something takes to leave. */
export const LEAVE_MS = 180;

/**
 * Keeps the last shown element on screen for `LEAVE_MS` after it is gone, marked `data-leaving` so CSS
 * can fade it out, then removes it. While something is shown, it is that.
 */
export function useLeaving(shown: ReactNode): ReactNode {
  const last = useRef<ReactNode>(null);
  const [leaving, setLeaving] = useState(false);
  const present = Boolean(shown);
  if (present) last.current = shown;
  const was = useRef(present);
  useEffect(() => {
    const before = was.current;
    was.current = present;
    if (present || !before || reducedMotion()) {
      setLeaving(false);
      return;
    }
    setLeaving(true);
    const timer = window.setTimeout(() => setLeaving(false), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [present]);
  if (present) return shown;
  if (!leaving || !isValidElement(last.current)) return null;
  return cloneElement(last.current as React.ReactElement<Record<string, unknown>>, {
    "data-leaving": "true",
    inert: true,
  });
}
