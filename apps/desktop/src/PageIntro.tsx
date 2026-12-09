/**
 * The few sentences at the top of a page that say what it is for (`PLACES` in `places.ts`), so nobody has
 * to guess what a place in the sidebar does. "Got it" folds the intro away for that page; the ⓘ button in
 * the pane's header brings it back. Which pages are folded is kept in this browser. While the intro shows, a
 * page's own line under its title that only says the same in other words (`data-about`) steps aside.
 */
import type { PaneView } from "@vidar/protocol";
import { useSyncExternalStore } from "react";
import { t } from "./i18n.tsx";
import { InfoIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { useNav } from "./nav.tsx";
import { familyOf, PLACES } from "./places.ts";
import { isSettingsPage } from "./Settings.tsx";

const KEY = "vidar.intros.folded";
const listeners = new Set<() => void>();

function read(): ReadonlySet<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(
      Array.isArray(saved) ? saved.filter((page): page is string => typeof page === "string") : [],
    );
  } catch {
    return new Set();
  }
}

let folded = typeof window === "undefined" ? new Set<string>() : read();

function setFolded(page: string, fold: boolean): void {
  const next = new Set(folded);
  if (fold) next.add(page);
  else next.delete(page);
  folded = next;
  try {
    localStorage.setItem(KEY, JSON.stringify([...next]));
  } catch {
    // Folded until the window reloads.
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const useFolded = (page: string): boolean => useSyncExternalStore(subscribe, () => folded.has(page));

export function PageIntro({ page }: { page: PaneView["page"] }) {
  const place = PLACES[page];
  const hidden = useFolded(page);
  // A settings section says what it is for in its own title line, beside the list that names it.
  if (!place || hidden || isSettingsPage(page)) return null;
  return (
    <aside className="page-intro" aria-label={t("About this page")}>
      <InfoIcon />
      {/* The page's name is already on its tab and over the page: the intro only says what it is for. */}
      <p>{t(place.about)}</p>
      <button type="button" className="button button-secondary" onClick={() => setFolded(page, true)}>
        {t("Got it")}
      </button>
    </aside>
  );
}

/** The pane header's ⓘ: shows the page's intro again, or folds it. Nothing for pages without one. */
export function IntroButton({ page }: { page: PaneView["page"] }) {
  const hidden = useFolded(page);
  if (!PLACES[page] || isSettingsPage(page)) return null;
  return (
    <IconButton
      label={hidden ? t("What is this page for?") : t("Hide the page's intro")}
      pressed={!hidden}
      onClick={() => setFolded(page, !hidden)}
    >
      <InfoIcon />
    </IconButton>
  );
}

/**
 * In the pane header of a page that shares its sidebar item with others (`PLACE_FAMILIES`): the family's
 * pages as tabs, in place of the pane's title, so the parts library sits next to the designs, the agent map
 * next to the bots, the field records next to the operations overview.
 */
export function PlaceTabs({ page }: { page: PaneView["page"] }) {
  const { go } = useNav();
  const family = familyOf(page);
  if (!family) return null;
  return (
    <nav className="place-tabs" aria-label={t("Pages of this place")}>
      {family.map((sibling) => {
        const place = PLACES[sibling];
        return (
          <button
            key={sibling}
            type="button"
            className="place-tab"
            aria-current={sibling === page ? "page" : undefined}
            title={place ? t(place.hint) : undefined}
            onClick={() => go({ page: sibling } as PaneView)}
          >
            {place ? t(place.label) : sibling}
          </button>
        );
      })}
    </nav>
  );
}
