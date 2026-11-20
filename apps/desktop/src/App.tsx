import type { AccountView } from "@cockpit/protocol";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { AccountDialog } from "./AccountDialog.tsx";
import { AccountsPage } from "./AccountsPage.tsx";
import { type Command, CommandPalette } from "./CommandPalette.tsx";
import {
  AutopilotIcon,
  FolderIcon,
  InboxIcon,
  KeyIcon,
  Mark,
  MenuIcon,
  OverviewIcon,
  RunsIcon,
  SpendIcon,
} from "./icons.tsx";
import { NewRunDialog } from "./NewRunDialog.tsx";
import { type Nav, NavContext, type View } from "./nav.tsx";
import { Overview } from "./Overview.tsx";
import { ProjectsPage } from "./ProjectsPage.tsx";
import { RunsPage } from "./RunsPage.tsx";
import { RunView } from "./RunView.tsx";
import { ServiceProvider, useStore } from "./store.tsx";
import { isLive, needsYou } from "./ui.tsx";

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
  { label: "Inbox", icon: <InboxIcon /> },
  { label: "Spend", icon: <SpendIcon /> },
  { label: "Autopilots", icon: <AutopilotIcon /> },
];

const isMac = navigator.platform.toLowerCase().includes("mac");
const MOD = isMac ? "⌘" : "Ctrl ";

export function App() {
  return (
    <ServiceProvider>
      <Shell />
    </ServiceProvider>
  );
}

function Shell() {
  const { workspace, request, reconnect } = useStore();
  const [theme, setTheme] = useTheme();
  const [view, setView] = useState<View>({ page: "overview" });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [newRunFor, setNewRunFor] = useState<{ projectId?: string }>();
  /** The account dialog: `{}` adds an account, `{ relogin }` logs in again to one. */
  const [accountDialog, setAccountDialog] = useState<{ relogin?: AccountView }>();

  const nav = useMemo<Nav>(
    () => ({
      view,
      go: (next) => {
        setView(next);
        setMenuOpen(false);
      },
      newRun: (projectId) => setNewRunFor({ projectId }),
      addAccount: () => setAccountDialog({}),
      reloginAccount: (account) => setAccountDialog({ relogin: account }),
    }),
    [view],
  );

  const runs = workspace?.runs ?? [];
  const waitingCount = runs.filter(needsYou).length;
  const currentRun = view.page === "run" ? runs.find((r) => r.id === view.runId) : undefined;

  useEffect(() => {
    document.title = waitingCount > 0 ? `(${waitingCount}) cockpit` : "cockpit";
  }, [waitingCount]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (key === "n") {
        event.preventDefault();
        setNewRunFor({});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const commands = useMemo<Command[]>(() => {
    const list: Command[] = [
      { id: "new-run", title: "New run", hint: `${MOD}N`, run: () => setNewRunFor({}) },
      { id: "go-overview", title: "Go to Overview", run: () => nav.go({ page: "overview" }) },
      { id: "go-runs", title: "Go to Runs", run: () => nav.go({ page: "runs" }) },
      { id: "go-projects", title: "Go to Projects", run: () => nav.go({ page: "projects" }) },
      { id: "go-accounts", title: "Go to Accounts", run: () => nav.go({ page: "accounts" }) },
      { id: "add-account", title: "Add account", run: () => setAccountDialog({}) },
    ];
    if (currentRun) {
      const pending = currentRun.pendingApprovals[0];
      if (pending) {
        const answer = (allow: boolean) =>
          void request({ type: "run_answer", runId: currentRun.id, approvalId: pending.approvalId, allow });
        list.push(
          { id: "allow", title: `Allow: ${pending.summary}`, run: () => answer(true) },
          { id: "deny", title: `Deny: ${pending.summary}`, run: () => answer(false) },
        );
      }
      if (isLive(currentRun))
        list.push({
          id: "stop",
          title: currentRun.status === "idle" ? "Finish this run" : "Stop this run",
          run: () => void request({ type: "run_stop", runId: currentRun.id }),
        });
      list.push({
        id: "raw",
        title: rawOpen ? "Hide raw output" : "Show raw output",
        run: () => setRawOpen((o) => !o),
      });
    }
    for (const project of workspace?.projects ?? [])
      list.push({
        id: `new-${project.id}`,
        title: `New run in ${project.name}`,
        run: () => setNewRunFor({ projectId: project.id }),
      });
    for (const account of workspace?.accounts ?? []) {
      if (account.kind === "oauth")
        list.push({
          id: `relogin-${account.id}`,
          title: `Log in again: ${account.label} (${account.provider})`,
          run: () => setAccountDialog({ relogin: account }),
        });
    }
    for (const run of runs.slice(0, 20))
      list.push({
        id: `open-${run.id}`,
        title: `Open run: ${run.title}`,
        run: () => nav.go({ page: "run", runId: run.id }),
      });
    list.push(
      {
        id: "theme",
        title: theme === "dark" ? "Switch to light theme" : "Switch to dark theme",
        run: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
      { id: "reconnect", title: "Reconnect to the service", run: reconnect },
    );
    return list;
  }, [nav, currentRun, rawOpen, workspace, runs, theme, setTheme, reconnect, request]);

  const navItem = (
    page: "overview" | "runs" | "projects" | "accounts",
    label: string,
    icon: ReactNode,
    badge?: number,
  ) => {
    const active = view.page === page || (page === "runs" && view.page === "run");
    return (
      <button
        type="button"
        className="nav-item"
        aria-current={active ? "page" : undefined}
        onClick={() => nav.go({ page })}
      >
        {icon}
        {label}
        {badge ? <span className="nav-badge">{badge}</span> : null}
      </button>
    );
  };

  return (
    <NavContext.Provider value={nav}>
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
          <button type="button" className="new-run-button" onClick={() => setNewRunFor({})}>
            <span>New run</span>
            <kbd>{MOD}N</kbd>
          </button>
          <button type="button" className="palette-trigger" onClick={() => setPaletteOpen(true)}>
            <span>Search</span>
            <kbd>{MOD}K</kbd>
          </button>
          {navItem("overview", "Overview", <OverviewIcon />)}
          {navItem("runs", "Runs", <RunsIcon />, waitingCount)}
          {navItem("projects", "Projects", <FolderIcon />)}
          {navItem("accounts", "Accounts", <KeyIcon />)}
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
          {view.page === "overview" && <Overview />}
          {view.page === "runs" && <RunsPage />}
          {view.page === "projects" && <ProjectsPage />}
          {view.page === "accounts" && <AccountsPage />}
          {view.page === "run" && (
            <RunView runId={view.runId} rawOpen={rawOpen} onToggleRaw={() => setRawOpen((open) => !open)} />
          )}
        </main>

        {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
        {newRunFor && (
          <NewRunDialog projectId={newRunFor.projectId} onClose={() => setNewRunFor(undefined)} />
        )}
        {accountDialog && (
          <AccountDialog
            relogin={
              accountDialog.relogin && {
                accountId: accountDialog.relogin.id,
                provider: accountDialog.relogin.provider,
                label: accountDialog.relogin.label,
              }
            }
            onClose={() => setAccountDialog(undefined)}
          />
        )}
      </div>
    </NavContext.Provider>
  );
}
