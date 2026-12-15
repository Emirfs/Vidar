/**
 * Settings › Connections: everything Vidar can connect to, on one page. Those in use come first with how
 * they are doing; the rest are one line each with a button that opens their page to add them. Every
 * connection stays optional (AGENTS.md): the page only lists them. Jira, Mail and GitHub are places of their
 * own: their rows open those pages, outside Settings.
 */
import type { PaneView, WorkspaceState } from "@vidar/protocol";
import type { ReactNode } from "react";
import { msg, plural, t } from "./i18n.tsx";
import { BranchIcon, GatewayIcon, JiraIcon, MailIcon, PullIcon, RemoteIcon } from "./icons.tsx";
import { useNav } from "./nav.tsx";
import { type SettingsPage, settingsPages } from "./Settings.tsx";
import { useStore } from "./store.tsx";

/** The owner's places that hold a connection: Jira's board (behind its Connection button), Mail, GitHub. */
type ConnectionPlace = Extract<PaneView["page"], "jira" | "mail" | "github">;

interface Connection {
  /** Its settings page, or the place that holds it. */
  page: SettingsPage | ConnectionPlace;
  label: string;
  /** What it is for, in plain words. */
  description: string;
  icon: ReactNode;
  /** The button of one not in use yet. */
  add: string;
  /** How it is doing, or undefined while it is not in use. */
  status: (workspace: WorkspaceState) => { text: string; problem?: true } | undefined;
}

const CONNECTIONS: readonly Connection[] = [
  {
    page: "gateways",
    label: msg("Telegram & WhatsApp"),
    description: msg("Answer approvals and chat with Vidar from your messaging apps"),
    icon: <GatewayIcon />,
    add: msg("Add"),
    status: (w) => {
      const on = [
        ["Telegram", w.telegram.state],
        ["WhatsApp", w.whatsapp.state],
      ].filter(([, state]) => state !== "not_configured");
      if (on.length === 0) return undefined;
      const problem = on.some(([, state]) => state === "error");
      const text = on.map(([name]) => name).join(" · ");
      return problem ? { text: t("{names}: needs a look", { names: text }), problem } : { text };
    },
  },
  {
    page: "jira",
    label: msg("Jira"),
    description: msg("Issues assigned to you, as tasks on the board"),
    icon: <JiraIcon />,
    add: msg("Add"),
    status: (w) =>
      w.jira.state === "off"
        ? undefined
        : w.jira.state === "error"
          ? { text: t("Needs a look"), problem: true }
          : { text: w.jira.site ?? t("Connected") },
  },
  {
    page: "mail",
    label: msg("Mail accounts"),
    description: msg("Gmail and other mailboxes your agents may read and organise"),
    icon: <MailIcon />,
    add: msg("Add"),
    status: (w) =>
      w.mail.accounts.length === 0
        ? undefined
        : { text: plural(w.mail.accounts.length, "{count} mailbox", "{count} mailboxes") },
  },
  {
    page: "github",
    label: msg("GitHub"),
    description: msg("Vidar's own app: reviews, triage and pull requests, never in your name"),
    icon: <BranchIcon />,
    add: msg("Add"),
    status: (w) =>
      w.github.app === undefined
        ? undefined
        : w.github.error
          ? { text: t("Needs a look"), problem: true }
          : { text: plural(w.github.installations.length, "{count} installation", "{count} installations") },
  },
  {
    page: "remote",
    label: msg("Remote access"),
    description: msg("Reach this computer's Vidar from your phone"),
    icon: <RemoteIcon />,
    add: msg("Add"),
    status: (w) =>
      !w.remote.enabled
        ? undefined
        : w.remote.error
          ? { text: t("Needs a look"), problem: true }
          : { text: t("On") },
  },
  {
    page: "import",
    label: msg("Import from Claude"),
    description: msg("Your conversations from Claude and Claude Code, brought into Vidar"),
    icon: <PullIcon />,
    add: msg("Import"),
    status: (w) => (w.claudeCodeSync?.on ? { text: t("Claude Code kept in sync") } : undefined),
  },
];

export function ConnectionsPage() {
  const { workspace } = useStore();
  const { go } = useNav();
  const owner = (workspace?.team.me.role ?? "owner") === "owner";
  const mine = new Set(settingsPages(owner).map((info) => info.page));
  const rows = CONNECTIONS.filter(({ page }) =>
    page === "jira" || page === "mail" || page === "github" ? owner : mine.has(page),
  ).map((c) => ({
    ...c,
    now: workspace ? c.status(workspace) : undefined,
  }));
  const inUse = rows.filter((row) => row.now);
  const notYet = rows.filter((row) => !row.now);

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Connections")}</h1>
        </div>
      </div>
      {inUse.length > 0 && (
        <section className="panel" aria-labelledby="connections-in-use">
          <h2 className="panel-title" id="connections-in-use">
            {t("In use")}
          </h2>
          <ul className="connection-list">
            {inUse.map((row) => (
              <li key={row.page}>
                <button type="button" className="connection-row" onClick={() => go({ page: row.page })}>
                  <span className="connection-icon">{row.icon}</span>
                  <span className="connection-text">
                    <span className="connection-label">{t(row.label)}</span>
                    <span className="connection-description muted">{t(row.description)}</span>
                  </span>
                  <span className="connection-status" data-problem={row.now?.problem}>
                    {row.now?.text}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {notYet.length > 0 && (
        <section className="panel" aria-labelledby="connections-not-yet">
          <h2 className="panel-title" id="connections-not-yet">
            {inUse.length > 0 ? t("Not set up") : t("None set up yet")}
          </h2>
          <ul className="connection-list">
            {notYet.map((row) => (
              <li key={row.page} className="connection-row connection-row-off">
                <span className="connection-icon">{row.icon}</span>
                <span className="connection-text">
                  <span className="connection-label">{t(row.label)}</span>
                  <span className="connection-description muted">{t(row.description)}</span>
                </span>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  aria-label={`${t(row.add)}: ${t(row.label)}`}
                  onClick={() => go({ page: row.page })}
                >
                  {t(row.add)}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
