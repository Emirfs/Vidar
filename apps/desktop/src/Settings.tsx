/**
 * Settings: one place for everything set up once and changed rarely, its sections under a few headings
 * (`SETTINGS_GROUPS`). Each section is still its own page
 * kind in the layout (`accounts`, `gateways`, …), so a stored layout and every link to a page keep working;
 * this frame only puts the list of sections beside whichever one a pane shows.
 */
import type { PaneView } from "@vidar/protocol";
import { type ReactNode, useEffect, useRef } from "react";
import { msg, t } from "./i18n.tsx";
import {
  AppearanceIcon,
  AutopilotIcon,
  BranchIcon,
  FolderIcon,
  GatewayIcon,
  JiraIcon,
  KeyIcon,
  MailIcon,
  PullIcon,
  RemoteIcon,
  SpendIcon,
  SplitRightIcon,
  TeamIcon,
} from "./icons.tsx";
import { useNav } from "./nav.tsx";

export type SettingsPage =
  | "accounts"
  | "gateways"
  | "jira"
  | "mail"
  | "github"
  | "schedules"
  | "projects"
  | "spend"
  | "remote"
  | "team"
  | "workspace"
  | "appearance"
  | "import";

/** The headings the sections sit under, in the order the list shows them. */
export const SETTINGS_GROUPS = [
  { id: "you", label: msg("For you") },
  { id: "models", label: msg("Models and cost") },
  { id: "work", label: msg("Work") },
  { id: "connections", label: msg("Connections") },
  { id: "people", label: msg("People") },
] as const;

export interface SettingsSection {
  page: SettingsPage;
  group: (typeof SETTINGS_GROUPS)[number]["id"];
  label: string;
  /** What the section is for, in plain words: the item's tooltip in the list. */
  description: string;
  icon: ReactNode;
  /** Only the owner may change it; the service refuses it to anyone else anyway. */
  ownerOnly?: true;
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    page: "appearance",
    group: "you",
    label: msg("Appearance"),
    description: msg("Theme, text size, reading width, fonts and shortcuts, for you only"),
    icon: <AppearanceIcon />,
  },
  {
    page: "workspace",
    group: "you",
    label: msg("Workspace"),
    description: msg("Quick actions, saved layouts, plan reminders, notifications and the status bar"),
    icon: <SplitRightIcon />,
  },
  {
    page: "accounts",
    group: "models",
    label: msg("Accounts"),
    description: msg("Model providers Vidar's own agent and chats use"),
    icon: <KeyIcon />,
    ownerOnly: true,
  },
  {
    page: "spend",
    group: "models",
    label: msg("Spend"),
    description: msg("What the models cost, and the budgets that warn you"),
    icon: <SpendIcon />,
  },
  {
    page: "projects",
    group: "work",
    label: msg("Projects"),
    description: msg("Folders you work in, kept under a name"),
    icon: <FolderIcon />,
    ownerOnly: true,
  },
  {
    page: "schedules",
    group: "work",
    label: msg("Schedules"),
    description: msg("Runs and chats that start by themselves at set times"),
    icon: <AutopilotIcon />,
    ownerOnly: true,
  },
  {
    page: "gateways",
    group: "connections",
    label: msg("Telegram & WhatsApp"),
    description: msg("Answer approvals and chat with Vidar from your messaging apps"),
    icon: <GatewayIcon />,
    ownerOnly: true,
  },
  {
    page: "jira",
    group: "connections",
    label: msg("Jira"),
    description: msg("Issues assigned to you, as tasks on the board"),
    icon: <JiraIcon />,
    ownerOnly: true,
  },
  {
    page: "mail",
    group: "connections",
    label: msg("Mail accounts"),
    description: msg("Gmail and other mailboxes your agents may read and organise"),
    icon: <MailIcon />,
    ownerOnly: true,
  },
  {
    page: "github",
    group: "connections",
    label: msg("GitHub"),
    description: msg("Vidar's own app: reviews, triage and pull requests, never in your name"),
    icon: <BranchIcon />,
    ownerOnly: true,
  },
  {
    page: "remote",
    group: "connections",
    label: msg("Remote access"),
    description: msg("Reach this computer's Vidar from your phone"),
    icon: <RemoteIcon />,
    ownerOnly: true,
  },
  {
    page: "import",
    group: "connections",
    label: msg("Import"),
    description: msg("Your conversations from Claude, brought into Vidar"),
    icon: <PullIcon />,
  },
  {
    page: "team",
    group: "people",
    label: msg("Team"),
    description: msg("People who use this Vidar, and the PCs that work for it"),
    icon: <TeamIcon />,
  },
];

const LAST_SECTION_KEY = "vidar.settingsSection";

export const settingsSections = (owner: boolean): SettingsSection[] =>
  SETTINGS_SECTIONS.filter((section) => owner || !section.ownerOnly);

export const isSettingsPage = (page: PaneView["page"]): page is SettingsPage =>
  SETTINGS_SECTIONS.some((section) => section.page === page);

/** The section Settings opens on: the one used last, else the first this user may see. */
export function settingsView(owner: boolean): PaneView {
  const sections = settingsSections(owner);
  const last = localStorage.getItem(LAST_SECTION_KEY);
  const page = sections.find((s) => s.page === last)?.page ?? sections[0]?.page ?? "spend";
  return { page };
}

/** A settings page with the list of sections beside it (above it, in a narrow pane). */
export function SettingsFrame({
  page,
  owner,
  children,
}: {
  page: SettingsPage;
  owner: boolean;
  children: ReactNode;
}) {
  const { open } = useNav();
  const list = useRef<HTMLElement>(null);

  useEffect(() => localStorage.setItem(LAST_SECTION_KEY, page), [page]);
  // In a narrow pane the list is one sideways-scrolling row: bring the open section into it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: again whenever another section opens.
  useEffect(() => {
    list.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [page]);

  return (
    <div className="settings">
      <nav ref={list} className="settings-nav" aria-label={t("Settings sections")}>
        <h2 className="settings-heading">{t("Settings")}</h2>
        {SETTINGS_GROUPS.map((group) => {
          const sections = settingsSections(owner).filter((section) => section.group === group.id);
          if (sections.length === 0) return null;
          return (
            <section key={group.id} className="settings-group" aria-label={t(group.label)}>
              <h3 className="settings-group-label">{t(group.label)}</h3>
              <ul className="settings-list">
                {sections.map((section) => (
                  <li key={section.page}>
                    <button
                      type="button"
                      className="settings-item"
                      title={t(section.description)}
                      aria-current={section.page === page ? "page" : undefined}
                      onClick={(event) => open({ page: section.page }, event)}
                    >
                      {section.icon}
                      <span className="settings-item-label">{t(section.label)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </nav>
      <div className="settings-page">{children}</div>
    </div>
  );
}
