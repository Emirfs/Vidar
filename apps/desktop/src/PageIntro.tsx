/**
 * The few sentences at the top of a page that say what it is for (`PLACES` in `places.ts`), so nobody has
 * to guess what a place in the sidebar does. "Got it" folds the intro away for that page; the ⓘ button in
 * the pane's header brings it back. Which pages are folded is kept in this browser.
 */
import type { PaneView } from "@cockpit/protocol";
import { useSyncExternalStore } from "react";
import { t } from "./i18n.tsx";
import { InfoIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { PLACES } from "./places.ts";

const KEY = "cockpit.intros.folded";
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
  if (!place || hidden) return null;
  return (
    <aside className="page-intro" aria-label={t("About this page")}>
      <InfoIcon />
      <p>
        <strong>{t(place.label)}</strong> {t(place.about)}
      </p>
      <button type="button" className="button button-secondary" onClick={() => setFolded(page, true)}>
        {t("Got it")}
      </button>
    </aside>
  );
}

/** The pane header's ⓘ: shows the page's intro again, or folds it. Nothing for pages without one. */
export function IntroButton({ page }: { page: PaneView["page"] }) {
  const hidden = useFolded(page);
  if (!PLACES[page]) return null;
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
