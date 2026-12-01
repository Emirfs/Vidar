/**
 * What the agent remembers about the user across chats and runs (F10; cards since ADR 0028), newest change
 * first. The agent keeps it with its `memory` tool and a distillation writes cards when a chat goes quiet;
 * here the user reads it, deletes a wrong card, undoes any recent change, or clears it all. Viewers only read.
 */
import type { MemoryChange, MemoryView } from "@cockpit/protocol";
import { useState } from "react";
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
          {memory.pinned && <span className="pill memory-tag">pinned</span>}
          {memory.distilled && (
            <span
              className="pill memory-tag"
              title={memory.source ? `Distilled from ${memory.source}` : undefined}
            >
              distilled
            </span>
          )}
          {memory.supersededBy && <span className="pill memory-tag">replaced</span>}
          {memory.tags.map((tag) => (
            <span key={tag} className="pill memory-tag">
              {tag}
            </span>
          ))}
          <span title={new Date(memory.updatedAt).toLocaleString()}>
            {memory.updatedAt === memory.createdAt ? "remembered" : "updated"} {timeAgo(memory.updatedAt)}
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
            aria-label={`Delete memory: ${memory.text.slice(0, 60)}`}
            onClick={() => void remove.trigger()}
          >
            Delete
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
  created: "Remembered",
  updated: "Updated",
  replaced: "Replaced",
  deleted: "Deleted",
};

function ChangeRow({ change, canChange }: { change: MemoryChange; canChange: boolean }) {
  const { request } = useStore();
  const undo = useAction(() => request({ type: "memory_undo", changeId: change.id }));
  return (
    <li className="project-row" data-undone={change.undone || undefined}>
      <div className="project-text">
        <span className="memory-text">
          {ACTION_TEXT[change.action]}: {change.text}
        </span>
        <span className="muted memory-meta">
          {change.distilled && <span className="pill memory-tag">distilled</span>}
          {change.source && (
            <span>{change.source === "agent" ? "by the agent" : `from ${change.source}`}</span>
          )}
          <span title={new Date(change.at).toLocaleString()}>{timeAgo(change.at)}</span>
          {change.undone && <span>undone</span>}
        </span>
      </div>
      <span />
      {canChange && !change.undone && (
        <div className="row-actions">
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={undo.busy}
            aria-label={`Undo: ${change.text.slice(0, 60)}`}
            onClick={() => void undo.trigger()}
          >
            Undo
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
          Agent memory
        </h2>
        <span className="pill">{memories.length}</span>
      </div>
      <p className="field-hint">
        Cards the agent keeps about you, your projects and your preferences: what it chose to remember, and
        what it distilled when a chat went quiet. It recalls them in later chats and runs, pinned cards and
        preferences at the start of each one, and is told never to store secrets. Undo or delete anything
        wrong.
      </p>
      {memories.length === 0 ? (
        <p className="muted empty-line">The agent remembers nothing yet.</p>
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
                {`Forget all ${memories.length}`}
              </button>
              <button type="button" className="button button-secondary" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" className="button button-secondary" onClick={() => setConfirming(true)}>
              Clear all…
            </button>
          )}
        </div>
      )}
      {confirming && (
        <p className="field-hint">The agent forgets everything it remembers. This cannot be undone.</p>
      )}
      {clear.error && (
        <p className="inline-error" role="alert">
          {clear.error}
        </p>
      )}
      {changes.length > 0 && (
        <>
          <button type="button" className="link-button" onClick={() => setShowChanges((shown) => !shown)}>
            {showChanges ? "Hide recent changes" : `Recent changes (${changes.length})`}
          </button>
          {showChanges && (
            <ul className="project-list memory-list" aria-label="Recent memory changes">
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
