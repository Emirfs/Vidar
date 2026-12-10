/**
 * Peek (ADR 0043): a quick look at a file, a pull request or a task named somewhere, opened over the page
 * from the right without moving anything, and closed with Esc, the close button or a click outside. It is
 * for looking, not for working: what it shows opens for real from its own button.
 */
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import { t } from "./i18n.tsx";
import { CloseIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { useLeaving } from "./motion.ts";

export interface PeekContent {
  title: string;
  /** What it is, in a word or two: "file", "pull request". */
  kind?: string;
  body: ReactNode;
  /** Opens the thing itself, when it has a place of its own. */
  open?: { label: string; run: () => void };
}

let current: PeekContent | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Shows `content` in the peek, or closes it. */
export function peek(content: PeekContent | undefined): void {
  current = content;
  for (const listener of listeners) listener();
}

/** The peek's layer: mounted once at the app's root, empty until something is peeked at. */
export function PeekLayer() {
  const content = useSyncExternalStore(subscribe, () => current);
  useEffect(() => {
    if (!content) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") peek(undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [content]);
  return useLeaving(content ? <PeekSheet content={content} /> : null);
}

function PeekSheet({ content, ...rest }: { content: PeekContent; "data-leaving"?: string }) {
  return (
    <div className="peek-layer" data-leaving={rest["data-leaving"]}>
      <button
        type="button"
        className="peek-backdrop"
        aria-label={t("Close")}
        tabIndex={-1}
        onClick={() => peek(undefined)}
      />
      <section className="peek" aria-label={content.title}>
        <header className="peek-head">
          <strong className="peek-title" title={content.title}>
            {content.title}
          </strong>
          {content.kind && <span className="peek-kind">{content.kind}</span>}
          <span className="peek-actions">
            {content.open && (
              <button
                type="button"
                className="button button-secondary"
                onClick={() => {
                  content.open?.run();
                  peek(undefined);
                }}
              >
                {content.open.label}
              </button>
            )}
            <IconButton label={t("Close")} combo="esc" onClick={() => peek(undefined)}>
              <CloseIcon />
            </IconButton>
          </span>
        </header>
        <div className="peek-body">{content.body}</div>
      </section>
    </div>
  );
}
