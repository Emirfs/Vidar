/**
 * In the notes app's Info panel beside the memory cards (ADR 0028, ADR 0048): the timeline of recent changes
 * to the cards, newest first, each with Undo, and clearing the whole memory. The agent changes cards with its
 * `memory` tool and the distillation when a chat goes quiet; here the user takes back what is wrong. Viewers
 * only read. Settings › Agent behaviour links here (`openChangesNext`).
 */
import type { MemoryChange } from "@vidar/protocol";
import { useEffect, useRef, useState } from "react";
import { locale, msg, t } from "./i18n.tsx";
import { takeUnfoldChanges } from "./memoryNav.ts";
import { useStore } from "./store.tsx";
import { timeAgo, useAction } from "./ui.tsx";

const ACTION_TEXT: Record<MemoryChange["action"], string> = {
  created: msg("Remembered"),
  updated: msg("Updated"),
  replaced: msg("Replaced"),
  deleted: msg("Deleted"),
};

function ChangeRow({ change, canChange }: { change: MemoryChange; canChange: boolean }) {
  const { request } = useStore();
  const undo = useAction(() => request({ type: "memory_undo", changeId: change.id }));
  return (
    <li className="project-row" data-undone={change.undone || undefined}>
      <div className="project-text">
        <span className="memory-text">
          {t(ACTION_TEXT[change.action])}: {change.text}
        </span>
        <span className="muted memory-meta">
          {change.distilled && <span className="pill memory-tag">{t("distilled")}</span>}
          {change.source && (
            <span>
              {change.source === "agent" ? t("by the agent") : t("from {source}", { source: change.source })}
            </span>
          )}
          <span title={new Date(change.at).toLocaleString(locale())}>{timeAgo(change.at)}</span>
          {change.undone && <span>{t("undone")}</span>}
        </span>
      </div>
      <span />
      {canChange && !change.undone && (
        <div className="row-actions">
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={undo.busy}
            aria-label={t("Undo: {text}", { text: change.text.slice(0, 60) })}
            onClick={() => void undo.trigger()}
          >
            {t("Undo")}
          </button>
        </div>
      )}
      {undo.error && (
        <span className="inline-error project-error" role="alert">
          {undo.error}
        </span>
      )}
    </li>
  );
}

export function MemoryChanges({ canChange }: { canChange: boolean }) {
  const { workspace, request } = useStore();
  const [confirming, setConfirming] = useState(false);
  const clear = useAction(
    () => request({ type: "memory_clear" }),
    () => setConfirming(false),
  );
  const cards = workspace?.memories.length ?? 0;
  const changes = workspace?.memoryChanges ?? [];
  const [showChanges, setShowChanges] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Opened from Settings' "Recent changes" link: unfold them once, and bring them into view.
  useEffect(() => {
    if (!takeUnfoldChanges()) return;
    setShowChanges(true);
    requestAnimationFrame(() => ref.current?.scrollIntoView({ block: "start" }));
  }, []);

  return (
    <div className="memory-changes" ref={ref}>
      {changes.length > 0 && (
        <>
          <button type="button" className="link-button" onClick={() => setShowChanges((shown) => !shown)}>
            {showChanges
              ? t("Hide recent changes")
              : t("Recent changes ({count})", { count: changes.length })}
          </button>
          {showChanges && (
            <ul className="project-list memory-list" aria-label={t("Recent memory changes")}>
              {changes.map((change) => (
                <ChangeRow key={change.id} change={change} canChange={canChange} />
              ))}
            </ul>
          )}
        </>
      )}
      {canChange && cards > 0 && (
        <div className="row-actions memory-actions">
          {confirming ? (
            <>
              <button
                type="button"
                className="button button-primary"
                disabled={clear.busy}
                onClick={() => void clear.trigger()}
              >
                {t("Forget all {count}", { count: cards })}
              </button>
              <button type="button" className="button button-secondary" onClick={() => setConfirming(false)}>
                {t("Keep")}
              </button>
            </>
          ) : (
            <button type="button" className="button button-secondary" onClick={() => setConfirming(true)}>
              {t("Clear all…")}
            </button>
          )}
        </div>
      )}
      {confirming && (
        <p className="field-hint">{t("The agent forgets everything it remembers. This cannot be undone.")}</p>
      )}
      {clear.error && (
        <p className="inline-error" role="alert">
          {clear.error}
        </p>
      )}
    </div>
  );
}
