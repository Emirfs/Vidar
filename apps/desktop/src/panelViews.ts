/**
 * What the right panel can show and what it shows now, per window (ADR 0045, amended 2026-12-18). The panel
 * is a viewer: whoever owns something to show beside the panes publishes it as a view (`publishPanelViews`)
 * while it is on screen, and the panel is there only while one of them is open (`showPanelView`). Closing
 * takes it away again; nothing is kept across restarts. `RightPanel.tsx` draws it.
 *
 * A view's id is `<scope>/<name>` (`chat:<id>/doc`, `crew/talk`), so a conversation's document never opens
 * on another conversation. A view that goes away with its owner (a chat switch, a page left) closes with it
 * and does not come back by itself.
 */
import type { ReactNode } from "react";

export interface PanelView {
  /** `<scope>/<name>`, unique among what is published. */
  id: string;
  /** Its title in the panel's head. */
  label: string;
  icon?: ReactNode;
  body: ReactNode;
  /** Buttons before ✕ in the panel's head. */
  actions?: ReactNode;
  /** What closing it does besides taking it out of the panel (a board lets its selection go). */
  onClose?: () => void;
  /** The body draws its own head, with `PanelClose` in it: the panel adds no title row. */
  bare?: boolean;
  /** Reading matter (a document, an artifact) gets a wider column. */
  wide?: boolean;
}

export interface PanelState {
  /** Every published view, the focused pane's first. */
  views: readonly PanelView[];
  /** The view on screen, when the one asked for is published. */
  current: PanelView | undefined;
}

interface Published {
  views: readonly PanelView[];
  front: boolean;
}

const published = new Map<string, Published>();
const listeners = new Set<() => void>();
/** The view asked for; it shows once (and while) someone publishes it. */
let asked: string | undefined;
/** The view closed last: what the toggle brings back first. */
let last: string | undefined;
let state: PanelState = { views: [], current: undefined };

function emit(): void {
  const entries = [...published.values()];
  const views = [
    ...entries.filter((entry) => entry.front),
    ...entries.filter((entry) => !entry.front),
  ].flatMap((entry) => entry.views);
  state = { views, current: views.find((view) => view.id === asked) };
  for (const listener of listeners) listener();
}

export function subscribePanel(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const panelState = (): PanelState => state;

/**
 * Offers `views` to the panel until the returned function takes them away again. `front` marks the owner
 * the user is looking at (the focused pane): the toggle opens its views before anyone else's.
 */
export function publishPanelViews(owner: string, views: readonly PanelView[], front = true): () => void {
  const entry: Published = { views, front };
  published.set(owner, entry);
  emit();
  return () => {
    if (published.get(owner) !== entry) return;
    published.delete(owner);
    emit();
    // An owner that publishes again in the same commit (new content, the same views) keeps its view open;
    // one that is gone takes it along.
    const shown = asked;
    if (shown === undefined || !views.some((view) => view.id === shown)) return;
    queueMicrotask(() => {
      if (asked !== shown || state.current) return;
      asked = undefined;
      emit();
    });
  };
}

/** Opens the panel on a view: an artifact card opens the document, a file chip the changes. */
export function showPanelView(id: string): void {
  asked = id;
  emit();
}

/** Takes the open view off the screen; the toggle brings it back while it is still published. */
export function hidePanel(): void {
  if (state.current) last = state.current.id;
  asked = undefined;
  emit();
}

/** Closes the open view for good: its owner hears of it (`onClose`). */
export function closePanel(): void {
  const closing = state.current;
  hidePanel();
  closing?.onClose?.();
}

/** Ctrl+. and the tab strip's button: hides what is open, else opens what was closed last, else the first view there is. */
export function togglePanel(): void {
  if (state.current) {
    hidePanel();
    return;
  }
  const next = state.views.find((view) => view.id === last) ?? state.views[0];
  if (next) showPanelView(next.id);
}

/** For tests: forgets everything. */
export function resetPanel(): void {
  published.clear();
  asked = undefined;
  last = undefined;
  emit();
}
