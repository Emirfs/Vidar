/**
 * The right panel (ADR 0045, amended 2026-12-18): a viewer beside the panes, one per window, as Claude shows
 * an artifact. It is there only while something is open in it (an artifact, a document, a conversation's
 * changes, a board's detail) and gone once that is closed: no tabs and nothing fixed. Home's cards left it
 * for the sidebar's foot (`SideHome.tsx`). ✕ closes what it shows; Ctrl+. (`right-panel`) and the tab
 * strip's button hide it and bring it back. On a phone it is a sheet over the chat.
 *
 * What it can show comes from whoever owns it (`panelViews.ts`): `publishPanelViews` offers views while
 * their owner is on screen, `showPanelView` opens one from anywhere in the window. Styled under
 * `.right-panel` in `styles/shell.css`, a conversation's views in `styles/panel.css`.
 */
import { createContext, useContext, useSyncExternalStore } from "react";
import { t } from "./i18n.tsx";
import { CloseIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { PaneError } from "./PaneError.tsx";
import { closePanel, type PanelState, panelState, subscribePanel } from "./panelViews.ts";
import { useShortcut } from "./shortcuts.ts";

/** The panel as it is now: the views on offer and the one on screen. */
export function usePanel(): PanelState {
  return useSyncExternalStore(subscribePanel, panelState);
}

/** Set inside the panel: a body that draws its own head puts `PanelClose` in it. */
const InPanel = createContext(false);

/** The panel's ✕, for the panel's own head or a view's (`PanelView.bare`). Nothing outside the panel. */
export function PanelClose() {
  const inside = useContext(InPanel);
  const keys = useShortcut("right-panel");
  if (!inside) return null;
  return (
    <IconButton label={t("Close")} combo={keys} className="right-panel-close" onClick={closePanel}>
      <CloseIcon />
    </IconButton>
  );
}

export function RightPanel() {
  const { current } = usePanel();
  if (!current) return null;
  return (
    <aside
      className="pane right-panel"
      data-wide={current.wide || undefined}
      aria-label={t("Beside the page: {title}", { title: current.label })}
    >
      <InPanel.Provider value={true}>
        {!current.bare && (
          <header className="right-panel-head">
            <h2 className="right-panel-title" title={current.label}>
              {current.icon}
              <span>{current.label}</span>
            </h2>
            {current.actions}
            <PanelClose />
          </header>
        )}
        <div className="right-panel-body">
          {/* A view that fails shows its error here; ✕ and the panes keep working. */}
          <PaneError key={current.id} onClose={closePanel}>
            {current.body}
          </PaneError>
        </div>
      </InPanel.Provider>
    </aside>
  );
}
