/**
 * In the pane header of a page that shares its sidebar item with others (`PLACE_FAMILIES`): the family's
 * pages as tabs, in place of the pane's title, so the parts library sits next to the designs, the agent map
 * next to the bots, the field records next to the operations overview.
 */
import type { PaneView } from "@vidar/protocol";
import { t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { familyOf, PLACES } from "./places.ts";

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
            title={place?.hint ? t(place.hint) : undefined}
            onClick={() => go({ page: sibling } as PaneView)}
          >
            {place ? t(place.label) : sibling}
          </button>
        );
      })}
    </nav>
  );
}
