/**
 * Keyboard combos written once, as "mod+shift+d": matched against key events and shown as keycaps.
 * `mod` is ⌘ on macOS and Ctrl elsewhere, like Tern and every editor.
 */
import type { ReactNode } from "react";

export const IS_MAC = navigator.platform.toLowerCase().includes("mac");

const KEY_NAMES: Record<string, [mac: string, other: string]> = {
  mod: ["⌘", "Ctrl"],
  ctrl: ["⌃", "Ctrl"],
  alt: ["⌥", "Alt"],
  shift: ["⇧", "Shift"],
  enter: ["↵", "Enter"],
  tab: ["⇥", "Tab"],
  arrowleft: ["←", "←"],
  arrowright: ["→", "→"],
  arrowup: ["↑", "↑"],
  arrowdown: ["↓", "↓"],
};

/** The keycaps of a combo, e.g. ["Ctrl", "Shift", "D"]. */
export function keyCaps(combo: string): string[] {
  return combo.split("+").map((part) => {
    const named = KEY_NAMES[part];
    if (named) return IS_MAC ? named[0] : named[1];
    return part.length === 1 ? part.toUpperCase() : part;
  });
}

export const keyLabel = (combo: string): string => keyCaps(combo).join(IS_MAC ? "" : " ");

/** True when the event is exactly this combo: same modifiers, same key (by layout-independent code for letters and digits). */
export function matchesCombo(event: KeyboardEvent, combo: string): boolean {
  const parts = combo.split("+");
  const key = parts.at(-1) ?? "";
  const wants = new Set(parts.slice(0, -1));
  const ctrl = wants.has("ctrl") || (wants.has("mod") && !IS_MAC);
  const meta = wants.has("mod") && IS_MAC;
  if (event.ctrlKey !== ctrl || event.metaKey !== meta) return false;
  if (event.altKey !== wants.has("alt") || event.shiftKey !== wants.has("shift")) return false;
  if (/^[a-z]$/.test(key)) return event.code === `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return event.code === `Digit${key}`;
  if (key === "\\") return event.code === "Backslash";
  if (key === "[" || key === "]") return event.code === (key === "[" ? "BracketLeft" : "BracketRight");
  if (key === ".") return event.code === "Period";
  return event.key.toLowerCase() === key;
}

export function Keys({ combo }: { combo: string }) {
  return (
    <span className="keys">
      {keyCaps(combo).map((cap) => (
        <kbd key={cap}>{cap}</kbd>
      ))}
    </span>
  );
}

/** The window's edge a tooltip keeps clear of. */
const TIP_MARGIN = 8;

/**
 * Moves a button's tooltip sideways just enough to keep it inside the window: a button at the right edge
 * of the last pane (the composer's, say) would otherwise open its tooltip off screen.
 */
function keepTipOnScreen(button: Element) {
  const tip = button.querySelector<HTMLElement>(":scope > .tip");
  if (!tip) return;
  tip.style.removeProperty("translate");
  const box = tip.getBoundingClientRect();
  const limit = document.documentElement.clientWidth - TIP_MARGIN;
  const shift = box.right > limit ? limit - box.right : box.left < TIP_MARGIN ? TIP_MARGIN - box.left : 0;
  if (shift !== 0) tip.style.translate = `${Math.round(shift)}px 0`;
}

/**
 * Keeps every tooltip (a `.tip` inside a button, IconButton's or one drawn by hand) inside the window when
 * its button is hovered or focused. Installed once for the whole document by `main.tsx`.
 */
export function keepTipsOnScreen(): void {
  const place = (event: Event) => {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (button) keepTipOnScreen(button);
  };
  document.addEventListener("pointerover", place, { passive: true });
  document.addEventListener("focusin", place);
}

/**
 * A square icon button with a tooltip naming the action and its keys, like Tern's toolbar buttons.
 * The label is also the accessible name.
 */
export function IconButton({
  label,
  combo,
  onClick,
  children,
  className,
  pressed,
  disabled,
  tipSide = "below",
}: {
  label: string;
  combo?: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  className?: string;
  pressed?: boolean;
  disabled?: boolean;
  tipSide?: "below" | "above" | "right";
}) {
  return (
    <button
      type="button"
      className={className ? `icon-button ${className}` : "icon-button"}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
      <span className="tip" data-side={tipSide} role="tooltip">
        {label}
        {combo && <Keys combo={combo} />}
      </span>
    </button>
  );
}
