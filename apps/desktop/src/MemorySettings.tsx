/**
 * What the agent remembers about the user across chats and runs (F10), newest change first. The agent keeps
 * it with its `memory` tool; here the user reads it, deletes a wrong fact, or clears it all. Viewers only read.
 */
import type { MemoryView } from "@cockpit/protocol";
import { useState } from "react";
import { locale, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction } from "./ui.tsx";

function MemoryRow({ memory, canChange }: { memory: MemoryView; canChange: boolean }) {
  const { request } = useStore();
  const remove = useAction(() => request({ type: "memory_delete", memoryId: memory.id }));
  return (
    <li className="project-row">
      <div className="project-text">
        <span className="memory-text">{memory.text}</span>
        <span className="muted memory-meta">
          {memory.tags.map((tag) => (
            <span key={tag} className="pill memory-tag">
              {tag}
            </span>
          ))}
          <span title={new Date(memory.updatedAt).toLocaleString(locale())}>
            {memory.updatedAt === memory.createdAt
              ? t("remembered {time}", { time: timeAgo(memory.updatedAt) })
              : t("updated {time}", { time: timeAgo(memory.updatedAt) })}
          </span>
        </span>
      </div>
      <span />
      {canChange && (
        <div className="row-actions">
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={remove.busy}
            aria-label={t("Delete memory: {text}", { text: memory.text.slice(0, 60) })}
            onClick={() => void remove.trigger()}
          >
            {t("Delete")}
          </button>
        </div>
      )}
      {remove.error && (
        <span className="inline-error project-error" role="alert">
          {remove.error}
        </span>
      )}
    </li>
  );
}

export function MemorySettings() {
  const { workspace, request } = useStore();
  const [confirming, setConfirming] = useState(false);
  const clear = useAction(
    () => request({ type: "memory_clear" }),
    () => setConfirming(false),
  );
  const memories = workspace?.memories ?? [];
  const canChange = (workspace?.team.me.role ?? "owner") !== "viewer";

  return (
    <section className="panel" aria-labelledby="memory-title">
      <div className="panel-head">
        <h2 className="panel-title" id="memory-title">
          {t("Agent memory")}
        </h2>
        <span className="pill">{memories.length}</span>
      </div>
      <p className="field-hint">
        {t(
          "Facts the agent chose to keep about you, your projects and your preferences. It recalls them in later chats and runs, and is told never to store secrets. Delete anything wrong or out of date.",
        )}
      </p>
      {memories.length === 0 ? (
        <p className="muted empty-line">{t("The agent remembers nothing yet.")}</p>
      ) : (
        <ul className="project-list memory-list">
          {memories.map((memory) => (
            <MemoryRow key={memory.id} memory={memory} canChange={canChange} />
          ))}
        </ul>
      )}
      {canChange && memories.length > 0 && (
        <div className="row-actions memory-actions">
          {confirming ? (
            <>
              <button
                type="button"
                className="button button-primary"
                disabled={clear.busy}
                onClick={() => void clear.trigger()}
              >
                {t("Forget all {count}", { count: memories.length })}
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
    </section>
  );
}
