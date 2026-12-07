/**
 * Settings: one place for everything set up once and changed rarely, in six sections (`SETTINGS_SECTIONS`).
 * Each settings page is still its own page kind in the layout (`accounts`, `gateways`, …), so a stored
 * layout and every link to a page keep working; this frame only puts the six sections beside whichever
 * page a pane shows, and a section's other pages above it: tabs for the agent's pages, a way back to the
 * list for a connection.
 */
import type { PaneView } from "@vidar/protocol";
import { type ReactNode, useEffect, useRef } from "react";
import { msg, t } from "./i18n.tsx";
import {
  AgentIcon,
  AppearanceIcon,
  BackIcon,
  FolderIcon,
  GatewayIcon,
  SpendIcon,
  TeamIcon,
} from "./icons.tsx";
import { useNav } from "./nav.tsx";

export type SettingsPage =
  | "appearance"
  | "accounts"
  | "workspace"
  | "schedules"
  | "spend"
  | "projects"
  | "connections"
  | "gateways"
  | "jira"
  | "mail"
  | "github"
  | "remote"
  | "import"
  | "team";

/** A settings page: Ctrl+K lists every one this user may see. */
export interface SettingsPageInfo {
  page: SettingsPage;
  label: string;
  /** Only the owner may change it; the service refuses it to anyone else anyway. */
  ownerOnly?: true;
}

/** Every settings page, in the order of the sections that hold them. */
export const SETTINGS_PAGES: readonly SettingsPageInfo[] = [
  { page: "appearance", label: msg("Appearance") },
  { page: "accounts", label: msg("Accounts"), ownerOnly: true },
  { page: "workspace", label: msg("Agent behaviour") },
  { page: "schedules", label: msg("Schedules"), ownerOnly: true },
  { page: "spend", label: msg("Spend") },
  { page: "projects", label: msg("Projects"), ownerOnly: true },
  { page: "connections", label: msg("Connections") },
  { page: "gateways", label: msg("Telegram & WhatsApp"), ownerOnly: true },
  { page: "jira", label: msg("Jira"), ownerOnly: true },
  { page: "mail", label: msg("Mail accounts"), ownerOnly: true },
  { page: "github", label: msg("GitHub"), ownerOnly: true },
  { page: "remote", label: msg("Remote access"), ownerOnly: true },
  { page: "import", label: msg("Import") },
  { page: "team", label: msg("Team") },
];

export interface SettingsSection {
  id: string;
  label: string;
  /** What the section is for, in plain words: the item's tooltip in the list. */
  description: string;
  icon: ReactNode;
  /** Its pages; the first one this user may see is where the section opens. */
  pages: readonly SettingsPage[];
  /** How its other pages show above the open one: as tabs, or a way back to the first (a list of them). */
  subpages?: "tabs" | "back";
  /** The tab label of each page, where it differs from the page's own name. */
  tabLabels?: Partial<Record<SettingsPage, string>>;
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    id: "appearance",
    label: msg("Appearance"),
    description: msg("Language, theme, text size, shortcuts, layouts, the status bar and notifications"),
    icon: <AppearanceIcon />,
    pages: ["appearance"],
  },
  {
    id: "agent",
    label: msg("Agent"),
    description: msg("Model accounts, how agents plan and remember, and work that starts on a timer"),
    icon: <AgentIcon />,
    pages: ["accounts", "workspace", "schedules"],
    subpages: "tabs",
    tabLabels: { workspace: msg("Behaviour") },
  },
  {
    id: "spend",
    label: msg("Spend"),
    description: msg("What the models cost, and the budgets that warn you"),
    icon: <SpendIcon />,
    pages: ["spend"],
  },
  {
    id: "projects",
    label: msg("Projects"),
    description: msg("Folders you work in, kept under a name"),
    icon: <FolderIcon />,
    pages: ["projects"],
  },
  {
    id: "connections",
    label: msg("Connections"),
    description: msg("Telegram, WhatsApp, Jira, mail, GitHub, remote access and imports, on one page"),
    icon: <GatewayIcon />,
    pages: ["connections", "gateways", "jira", "mail", "github", "remote", "import"],
    subpages: "back",
  },
  {
    id: "team",
    label: msg("Team"),
    description: msg("People who use this Vidar, and the PCs that work for it"),
    icon: <TeamIcon />,
    pages: ["team"],
  },
];

const LAST_SECTION_KEY = "vidar.settingsSection";

/** The settings pages this user may see. */
export const settingsPages = (owner: boolean): SettingsPageInfo[] =>
  SETTINGS_PAGES.filter((info) => owner || !info.ownerOnly);

const visiblePages = (section: SettingsSection, owner: boolean): SettingsPage[] => {
  const mine = new Set(settingsPages(owner).map((info) => info.page));
  return section.pages.filter((page) => mine.has(page));
};

export const isSettingsPage = (page: PaneView["page"]): page is SettingsPage =>
  SETTINGS_PAGES.some((info) => info.page === page);

export const sectionOf = (page: SettingsPage): SettingsSection | undefined =>
  SETTINGS_SECTIONS.find((section) => section.pages.includes(page));

/** The page Settings opens on: the one used last, else the first this user may see. */
export function settingsView(owner: boolean): PaneView {
  const pages = settingsPages(owner);
  const last = localStorage.getItem(LAST_SECTION_KEY);
  const page = pages.find((info) => info.page === last)?.page ?? pages[0]?.page ?? "spend";
  return { page };
}

/** A settings page with the six sections beside it (above it, in a narrow pane). */
export function SettingsFrame({
  page,
  owner,
  children,
}: {
  page: SettingsPage;
  owner: boolean;
  children: ReactNode;
}) {
  const { open, go } = useNav();
  const current = sectionOf(page);
  const siblings = current ? visiblePages(current, owner) : [];

  const list = useRef<HTMLElement>(null);

  useEffect(() => localStorage.setItem(LAST_SECTION_KEY, page), [page]);
  // In a narrow pane the list is one sideways-scrolling row: bring the open section into it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: again whenever another page opens.
  useEffect(() => {
    list.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [page]);

  return (
    <div className="settings">
      <nav ref={list} className="settings-nav" aria-label={t("Settings sections")}>
        <h2 className="settings-heading">{t("Settings")}</h2>
        <ul className="settings-list">
          {SETTINGS_SECTIONS.map((section) => {
            const first = visiblePages(section, owner)[0];
            if (!first) return null;
            return (
              <li key={section.id}>
                <button
                  type="button"
                  className="settings-item"
                  title={t(section.description)}
                  aria-current={section === current ? "page" : undefined}
                  onClick={(event) => open({ page: first }, event)}
                >
                  {section.icon}
                  <span className="settings-item-label">{t(section.label)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="settings-page">
        {current?.subpages === "tabs" && siblings.length > 1 && (
          <nav className="place-tabs settings-tabs" aria-label={t(current.label)}>
            {siblings.map((sibling) => (
              <button
                key={sibling}
                type="button"
                className="place-tab"
                aria-current={sibling === page ? "page" : undefined}
                onClick={() => go({ page: sibling })}
              >
                {t(
                  current.tabLabels?.[sibling] ??
                    SETTINGS_PAGES.find((info) => info.page === sibling)?.label ??
                    sibling,
                )}
              </button>
            ))}
          </nav>
        )}
        {current?.subpages === "back" && siblings[0] && siblings[0] !== page && (
          <button
            type="button"
            className="link-button settings-back"
            onClick={() => go({ page: siblings[0] as SettingsPage })}
          >
            <BackIcon />
            {t(current.label)}
          </button>
        )}
        {children}
      </div>
    </div>
  );
}
