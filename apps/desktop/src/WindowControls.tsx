/**
 * The desktop window has no Windows title bar (`decorations: false` in tauri.conf.json): the tab strip is
 * the title bar. Its empty space drags the window and a double click there maximizes it, as Windows does;
 * these three buttons minimize, maximize or restore, and close. In a browser (Vite, the phone app) there is
 * no window to control, so nothing renders.
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { t } from "./i18n.tsx";
import { IN_TAURI } from "./shortcuts.ts";

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!IN_TAURI) return;
    const win = getCurrentWindow();
    let live = true;
    const read = () =>
      void win
        .isMaximized()
        .then((value) => {
          if (live) setMaximized(value);
        })
        .catch(() => {});
    read();
    const stop = win.onResized(read);
    return () => {
      live = false;
      void stop.then((unlisten) => unlisten());
    };
  }, []);

  if (!IN_TAURI) return null;
  const win = getCurrentWindow();
  return (
    <div className="window-controls">
      <button
        type="button"
        className="window-control"
        aria-label={t("Minimize")}
        title={t("Minimize")}
        onClick={() => void win.minimize()}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M1 5h8" />
        </svg>
      </button>
      <button
        type="button"
        className="window-control"
        aria-label={maximized ? t("Restore") : t("Maximize")}
        title={maximized ? t("Restore") : t("Maximize")}
        onClick={() => void win.toggleMaximize()}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M3 1.5h5.5V7M1.5 3h5.5v5.5H1.5z" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.5 1.5h7v7h-7z" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="window-control window-close"
        aria-label={t("Close")}
        title={t("Close")}
        onClick={() => void win.close()}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
        </svg>
      </button>
    </div>
  );
}
