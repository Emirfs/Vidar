/**
 * What the agent remembers about the user across chats and runs (F10; cards since ADR 0028), newest change
 * first. The agent keeps it with its `memory` tool and a distillation writes cards when a chat goes quiet;
 * here the user reads it, deletes a wrong card, undoes any recent change, or clears it all. Viewers only read.
 */
import type { MemoryChange, MemoryView } from "@cockpit/protocol";
import { useState } from "react";
import { locale, msg, t } from "./i18n.tsx";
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
          {memory.kind && <span className="pill memory-tag">{memory.kind}</span>}
          {memory.pinned && <span className="pill memory-tag">{t("pinned")}</span>}
          {memory.distilled && (
            <span
              className="pill memory-tag"
              title={memory.source ? t("Distilled from {source}", { source: memory.source }) : undefined}
            >
              {t("distilled")}
            </span>
          )}
          {memory.supersededBy && <span className="pill memory-tag">{t("replaced")}</span>}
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
          <span title={new Date(change.at).toLocaleString()}>{timeAgo(change.at)}</span>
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

export function MemorySettings() {
  const { workspace, request } = useStore();
  const [confirming, setConfirming] = useState(false);
  const clear = useAction(
    () => request({ type: "memory_clear" }),
    () => setConfirming(false),
  );
  const memories = workspace?.memories ?? [];
  const changes = workspace?.memoryChanges ?? [];
  const [showChanges, setShowChanges] = useState(false);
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
          "Cards the agent keeps about you, your projects and your preferences: what it chose to remember, and what it distilled when a chat went quiet. It recalls them in later chats and runs, pinned cards and preferences at the start of each one, and is told never to store secrets. Undo or delete anything wrong.",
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
    </section>
  );
}
