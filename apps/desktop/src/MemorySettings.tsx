/**
 * Settings' pointer to what the agent remembers about the user across chats and runs (F10; cards since
 * ADR 0028). The cards themselves, their recent changes with Undo and clearing them all live on the memory
 * page, the one place for them; this panel says what memory is, how many cards there are, and links there.
 */
import { t } from "./i18n.tsx";
import { cardCount, openChangesNext } from "./memoryNav.ts";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";

export function MemorySettings() {
  const { workspace } = useStore();
  const { open } = useNav();
  const memories = workspace?.memories ?? [];
  const changes = workspace?.memoryChanges ?? [];

  return (
    <section className="panel" aria-labelledby="memory-title">
      <h2 className="panel-title" id="memory-title">
        {t("Agent memory")}
      </h2>
      <p className="field-hint">
        {t(
          "Cards the agent keeps about you, your projects and your preferences: what it chose to remember, and what it distilled when a chat went quiet. It recalls them in later chats and runs, pinned cards and preferences at the start of each one, and is told never to store secrets.",
        )}
      </p>
      <p className="memory-links">
        <span>{memories.length === 0 ? t("The agent remembers nothing yet.") : cardCount(memories)}</span>
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={(event) => open({ page: "memory" }, event)}
        >
          {t("Open Memory")}
        </button>
        {changes.length > 0 && (
          <button
            type="button"
            className="link-button"
            onClick={(event) => {
              openChangesNext();
              open({ page: "memory" }, event);
            }}
          >
            {t("Recent changes and undo ({count})", { count: changes.length })}
          </button>
        )}
      </p>
    </section>
  );
}
