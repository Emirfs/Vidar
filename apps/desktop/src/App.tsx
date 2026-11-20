import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type Command, CommandPalette } from "./CommandPalette.tsx";
import { AutopilotIcon, InboxIcon, Mark, MenuIcon, OverviewIcon, RunsIcon, SpendIcon } from "./icons.tsx";
import { Overview } from "./Overview.tsx";
import { useService } from "./useService.ts";

type Theme = "light" | "dark";
const THEME_KEY = "cockpit.theme";

function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return [
    theme,
    (next) => {
      localStorage.setItem(THEME_KEY, next);
      setTheme(next);
    },
  ];
}

/** Destinations that arrive in later phases are listed but disabled, so the shape of the product is visible. */
const LATER: { label: string; icon: ReactNode }[] = [
  { label: "Runs", icon: <RunsIcon /> },
  { label: "Inbox", icon: <InboxIcon /> },
  { label: "Spend", icon: <SpendIcon /> },
  { label: "Autopilots", icon: <AutopilotIcon /> },
];

const isMac = navigator.platform.toLowerCase().includes("mac");

export function App() {
  const { connection, reconnect } = useService();
  const [theme, setTheme] = useTheme();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const commands = useMemo<Command[]>(
    () => [
      {
        id: "theme",
        title: theme === "dark" ? "Switch to light theme" : "Switch to dark theme",
        run: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
      { id: "reconnect", title: "Reconnect to the service", run: reconnect },
    ],
    [theme, setTheme, reconnect],
  );

  return (
    <div className="shell">
      <header className="topbar">
        <div className="product">
          <Mark size={24} />
          <span className="product-name">cockpit</span>
        </div>
        <button
          type="button"
          className="nav-item"
          aria-label="Menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <MenuIcon />
        </button>
      </header>

      <nav className="sidebar" data-open={menuOpen} aria-label="Main">
        <div className="product">
          <Mark />
          <div>
            <div className="product-name">cockpit</div>
            <div className="product-scope">Personal workspace</div>
          </div>
        </div>
        <button type="button" className="palette-trigger" onClick={() => setPaletteOpen(true)}>
          <span>Search</span>
          <kbd>{isMac ? "⌘K" : "Ctrl K"}</kbd>
        </button>
        <button type="button" className="nav-item" aria-current="page">
          <OverviewIcon />
          Overview
        </button>
        <div className="nav-group-label">Coming next</div>
        {LATER.map((item) => (
          <button type="button" className="nav-item" disabled key={item.label}>
            {item.icon}
            {item.label}
          </button>
        ))}
        <div className="sidebar-foot">
          <button
            type="button"
            className="nav-item"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </button>
        </div>
      </nav>

      <main className="canvas">
        <Overview connection={connection} onReconnect={reconnect} />
      </main>

      {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
    </div>
  );
}
