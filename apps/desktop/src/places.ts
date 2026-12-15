/**
 * The places in the app: each one's name in the sidebar and, where the name alone does not say it, one
 * line for the sidebar's tooltip. Pages carry no explanatory text of their own. Texts are English source
 * for `t` (`i18n.tsx`); `msg` only marks them for the catalog check.
 */
import type { PaneView } from "@vidar/protocol";
import { msg } from "./i18n.tsx";

export interface Place {
  /** The name in the sidebar and the pane's title. */
  label: string;
  /** One line for the tooltip: what you find there, when the name does not say it. */
  hint?: string;
}

/**
 * Pages that are one place in the sidebar: the sidebar opens the first, and each page of the family shows
 * the others as tabs above it (`PlaceTabs`), so related views do not each need a sidebar item of their own.
 */
export const PLACE_FAMILIES: readonly (readonly PaneView["page"][])[] = [
  ["inbox", "board", "jira"],
  ["devices", "bots", "agents"],
  ["memory", "notebook", "artifacts"],
  ["designs", "parts"],
  ["operations", "field"],
];

/** The family a page belongs to, if any. */
export const familyOf = (page: PaneView["page"]): readonly PaneView["page"][] | undefined =>
  PLACE_FAMILIES.find((family) => family.includes(page));

export const PLACES: Partial<Record<PaneView["page"], Place>> = {
  inbox: {
    label: msg("Inbox"),
    hint: msg("What waits for you: results, approvals, questions"),
  },
  board: {
    label: msg("Board"),
    hint: msg("Your tasks, from Backlog to Done"),
  },
  notebook: {
    label: msg("Notebook"),
    hint: msg("Your private notes"),
  },
  designs: {
    label: msg("Designs"),
    hint: msg("3D parts and circuit boards"),
  },
  parts: {
    label: msg("Parts"),
    hint: msg("Real parts for circuit boards"),
  },
  artifacts: {
    label: msg("Artifacts"),
    hint: msg("Pages, images and documents agents made"),
  },
  memory: {
    label: msg("Memory"),
    hint: msg("What agents remember about you"),
  },
  bots: {
    label: msg("Bots"),
    hint: msg("Named teammates that work for you"),
  },
  agents: {
    label: msg("Agent map"),
    hint: msg("Every agent at work, live"),
  },
  talk: {
    label: msg("Agent conversations"),
  },
  devices: {
    label: msg("Boxes"),
    hint: msg("ESP boards: status and controls"),
  },
  operations: {
    label: msg("Field overview"),
    hint: msg("The field at a glance, and reports"),
  },
  field: {
    label: msg("Field records"),
    hint: msg("Incidents, sites and maintenance"),
  },
  today: {
    label: msg("Today"),
    hint: msg("What happened today, and its summary"),
  },
  overview: {
    label: msg("Overview"),
    hint: msg("Today at a glance"),
  },
  runs: {
    label: msg("Runs"),
  },
  accounts: {
    label: msg("Accounts"),
    hint: msg("Model accounts and logins"),
  },
  spend: {
    label: msg("Spend"),
    hint: msg("What agents cost"),
  },
  schedules: {
    label: msg("Schedules"),
    hint: msg("Agent work that runs on a timer"),
  },
  gateways: {
    label: msg("Telegram & WhatsApp"),
    hint: msg("Talk to Vidar from your phone"),
  },
  jira: {
    label: msg("Jira"),
    hint: msg("Your Jira issues in Jira's own columns"),
  },
  mail: {
    label: msg("Mail accounts"),
    hint: msg("Mailboxes your agents may use"),
  },
  github: {
    label: msg("GitHub"),
    hint: msg("Vidar's own identity on GitHub"),
  },
  projects: {
    label: msg("Projects"),
    hint: msg("Folders agents work in"),
  },
  remote: {
    label: msg("Remote access"),
    hint: msg("Use Vidar from another device"),
  },
  team: {
    label: msg("Team"),
    hint: msg("Who else uses this Vidar"),
  },
  workspace: {
    label: msg("Agent behaviour"),
    hint: msg("How agents plan, remember and start"),
  },
  connections: {
    label: msg("Connections"),
  },
  import: {
    label: msg("Import"),
    hint: msg("Bring your Claude conversations in"),
  },
  appearance: {
    label: msg("Appearance"),
    hint: msg("Language, theme, layouts and notifications"),
  },
};
