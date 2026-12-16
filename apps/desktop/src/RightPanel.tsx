/**
 * The right panel (ADR 0045, amended 2026-12-15): beside the panes, one per window. Its first tab, Home, is
 * there unless the Home board is on screen: Home's compact cards with the usage bars at their foot. ⤢ opens
 * the Home board (the `home` page) like the rail's Home, ✕ (or Ctrl+.) closes the panel. While the board
 * shows, the panel leaves its Home tab out, and with no other tab it stays away until the board goes (its
 * open flag is kept). Whether it is open and which tab it shows are kept per window in localStorage. On a
 * phone it is a sheet over the chat, closed until asked for.
 *
 * Other tabs (the focused conversation's changes, document and plan, `ConversationPanel.tsx`) come from
 * whoever owns them: `publishPanelTabs` adds them while their owner is on screen, and `showPanelTab` opens
 * the panel on one from anywhere in the window. Styled under `.right-panel` in `styles/shell.css`, the
 * conversation's tabs in `styles/panel.css`.
 */
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { HomeCards } from "./Home.tsx";
import { t } from "./i18n.tsx";
import { CloseIcon, HomeIcon, ZoomIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { useNav } from "./nav.tsx";
import { PaneError } from "./PaneError.tsx";
import { useShortcut } from "./shortcuts.ts";

/** A tab of the panel besides Home: its name, its body and, when it may be closed, what closing does. */
export interface PanelTab {
  /** Unique among the panel's tabs; `home` is taken. */
  id: string;
  label: string;
  icon?: ReactNode;
  body: ReactNode;
  onClose?: () => void;
}

const HOME = "home";
const OPEN_KEY = "vidar.rightPanel";
const TAB_KEY = "vidar.rightPanel.tab";

const published = new Map<string, readonly PanelTab[]>();
let tabsNow: readonly PanelTab[] = [];
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const showers = new Set<(tab: string) => void>();

/** Opens the panel on a tab: a file chip opens Changes, an artifact card the document. */
export function showPanelTab(tab: string): void {
  for (const show of showers) show(tab);
}

/** Shows `tabs` in the panel after Home until the returned function takes them away again. */
export function publishPanelTabs(owner: string, tabs: readonly PanelTab[]): () => void {
  published.set(owner, tabs);
  tabsNow = [...published.values()].flat();
  for (const listener of listeners) listener();
  return () => {
    if (published.get(owner) !== tabs) return;
    published.delete(owner);
    tabsNow = [...published.values()].flat();
    for (const listener of listeners) listener();
  };
}

/** The tabs published besides Home, as they are now. */
export function usePanelTabs(): readonly PanelTab[] {
  return useSyncExternalStore(subscribe, () => tabsNow);
}

export interface RightPanelState {
  open: boolean;
  /** The tab shown: `home` or a published tab's id. */
  tab: string;
  close: () => void;
  /** Opens the panel on a tab. */
  show: (tab: string) => void;
}

/**
 * The panel's state for this window. A phone shows it as a sheet: closed at start and not remembered, so the
 * chat comes first.
 */
export function useRightPanel(narrow: boolean): RightPanelState {
  const [wideOpen, setWideOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== "closed");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [tab, setTab] = useState(() => localStorage.getItem(TAB_KEY) ?? HOME);
  const open = narrow ? sheetOpen : wideOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (narrow) {
        setSheetOpen(next);
        return;
      }
      localStorage.setItem(OPEN_KEY, next ? "open" : "closed");
      setWideOpen(next);
    },
    [narrow],
  );
  const show = useCallback(
    (next: string) => {
      localStorage.setItem(TAB_KEY, next);
      setTab(next);
      setOpen(true);
    },
    [setOpen],
  );
  useEffect(() => {
    showers.add(show);
    return () => {
      showers.delete(show);
    };
  }, [show]);
  const close = useCallback(() => setOpen(false), [setOpen]);
  return { open, tab, close, show };
}

/**
 * The panel itself. `homeShown`: the Home board is on screen, so the Home tab is left out (and with no
 * other tab, the panel with it).
 */
export function RightPanel({ state, homeShown }: { state: RightPanelState; homeShown: boolean }) {
  const tabs = usePanelTabs();
  const toggleKeys = useShortcut("right-panel");
  const { open } = useNav();
  const current = tabs.find((tab) => tab.id === state.tab) ?? (homeShown ? tabs[0] : undefined);
  const shown = current?.id ?? HOME;
  if (!state.open || (homeShown && !current)) return null;
  return (
    <aside className="pane right-panel" data-tab={shown} aria-label={t("Right panel")}>
      <header className="right-panel-head">
        <div className="right-panel-tabs" role="tablist">
          {!homeShown && (
            <button
              type="button"
              role="tab"
              className="right-panel-tab"
              aria-selected={shown === HOME}
              onClick={() => state.show(HOME)}
            >
              <HomeIcon />
              {t("Home")}
            </button>
          )}
          {tabs.map((tab) => (
            <span key={tab.id} className="right-panel-tab-group">
              <button
                type="button"
                role="tab"
                className="right-panel-tab"
                aria-selected={shown === tab.id}
                onClick={() => state.show(tab.id)}
              >
                {tab.icon}
                {tab.label}
              </button>
              {tab.onClose && (
                <button
                  type="button"
                  className="right-panel-tab-close"
                  aria-label={t("Close {title}", { title: tab.label })}
                  onClick={tab.onClose}
                >
                  <CloseIcon />
                </button>
              )}
            </span>
          ))}
        </div>
        {shown === HOME && (
          <IconButton
            label={t("Open the Home board")}
            className="right-panel-wide"
            onClick={(event) => open({ page: "home" }, event)}
          >
            <ZoomIcon />
          </IconButton>
        )}
        <IconButton label={t("Close the panel")} combo={toggleKeys} onClick={state.close}>
          <CloseIcon />
        </IconButton>
      </header>
      <div className="right-panel-body">
        {/* A tab that fails shows its error here; the panel's tabs and ✕ above, and the panes, keep working. */}
        <PaneError
          key={shown}
          onBack={shown === HOME || homeShown ? undefined : () => state.show(HOME)}
          onClose={current?.onClose ?? state.close}
        >
          {current ? current.body : <HomeCards variant="panel" />}
        </PaneError>
      </div>
    </aside>
  );
}
