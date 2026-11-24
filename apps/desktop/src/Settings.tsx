/**
 * Settings: one place for everything set up once and changed rarely. Each section is still its own page
 * kind in the layout (`accounts`, `gateways`, …), so a stored layout and every link to a page keep working;
 * this frame only puts the list of sections beside whichever one a pane shows.
 */
import type { PaneView } from "@cockpit/protocol";
import { type ReactNode, useEffect } from "react";
import {
  AppearanceIcon,
  AutopilotIcon,
  FolderIcon,
  GatewayIcon,
  JiraIcon,
  KeyIcon,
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
  | "schedules"
  | "projects"
  | "spend"
  | "remote"
  | "team"
  | "workspace"
  | "appearance";

export interface SettingsSection {
  page: SettingsPage;
  label: string;
  /** What the section is for, in plain words: shown under its name in the list. */
  description: string;
  icon: ReactNode;
  /** Only the owner may change it; the service refuses it to anyone else anyway. */
  ownerOnly?: true;
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    page: "accounts",
    label: "Accounts",
    description: "Model providers cockpit's own agent and chats use",
    icon: <KeyIcon />,
    ownerOnly: true,
  },
  {
    page: "gateways",
    label: "Telegram & WhatsApp",
    description: "Answer approvals and chat with cockpit from your messaging apps",
    icon: <GatewayIcon />,
    ownerOnly: true,
  },
  {
    page: "jira",
    label: "Jira",
    description: "Issues assigned to you, as tasks on the board",
    icon: <JiraIcon />,
    ownerOnly: true,
  },
  {
    page: "schedules",
    label: "Schedules",
    description: "Runs and chats that start by themselves at set times",
    icon: <AutopilotIcon />,
    ownerOnly: true,
  },
  {
    page: "projects",
    label: "Projects",
    description: "Folders you work in, kept under a name",
    icon: <FolderIcon />,
    ownerOnly: true,
  },
  {
    page: "workspace",
    label: "Workspace",
    description: "Quick actions, saved layouts, notifications and the status bar",
    icon: <SplitRightIcon />,
  },
  {
    page: "spend",
    label: "Spend",
    description: "What the models cost, and the budgets that warn you",
    icon: <SpendIcon />,
  },
  {
    page: "remote",
    label: "Remote access",
    description: "Reach this computer's cockpit from your phone",
    icon: <RemoteIcon />,
    ownerOnly: true,
  },
  {
    page: "team",
    label: "Team",
    description: "People who use this cockpit, and the PCs that work for it",
    icon: <TeamIcon />,
  },
  {
    page: "appearance",
    label: "Appearance",
    description: "Theme, text size, reading width, fonts and shortcuts, for you only",
    icon: <AppearanceIcon />,
  },
];

const LAST_SECTION_KEY = "cockpit.settingsSection";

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

  useEffect(() => localStorage.setItem(LAST_SECTION_KEY, page), [page]);

  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Settings sections">
        <h2 className="settings-heading">Settings</h2>
        <ul className="settings-list">
          {settingsSections(owner).map((section) => (
            <li key={section.page}>
              <button
                type="button"
                className="settings-item"
                aria-current={section.page === page ? "page" : undefined}
                onClick={(event) => open({ page: section.page }, event)}
              >
                {section.icon}
                <span className="settings-item-text">
                  <span className="settings-item-label">{section.label}</span>
                  <span className="settings-item-description">{section.description}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="settings-page">{children}</div>
    </div>
  );
}
