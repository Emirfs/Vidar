/**
 * The pane's ← drawn in a page's own head: a lone page that heads itself (Home, GitHub, Crew, Boxes) hides
 * the pane header (`data-bare`), so the way back the header offered moves here. Nothing while there is no
 * way back, or while the pane header shows (beside other panes).
 */
import { useContext } from "react";
import { t } from "./i18n.tsx";
import { BackIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { PaneHeadBackContext } from "./nav.tsx";
import { useShortcut } from "./shortcuts.ts";

export function PageBack() {
  const goBack = useContext(PaneHeadBackContext);
  const keys = useShortcut("back");
  if (!goBack) return null;
  return (
    <IconButton label={t("Back")} combo={keys} className="page-back" onClick={goBack}>
      <BackIcon />
    </IconButton>
  );
}
