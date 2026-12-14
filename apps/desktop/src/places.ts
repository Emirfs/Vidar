/**
 * What each place in the app is for, in words a newcomer understands: its name in the sidebar, one line
 * for the sidebar's tooltip, and a few sentences the page's intro shows on arrival (`PageIntro` in
 * `Workspace.tsx`). Texts are English source for `t` (`i18n.tsx`); `msg` only marks them for the catalog
 * check. Conversations, a task, a design, a document and Git show their own content and have no intro.
 */
import type { PaneView } from "@vidar/protocol";
import { msg } from "./i18n.tsx";

export interface Place {
  /** The name in the sidebar and the pane's title. */
  label: string;
  /** One line: what you find there. */
  hint: string;
  /** What the page is for and how to use it, two or three sentences. */
  about: string;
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
    about: msg(
      "Everything that waits for you lands here: results of tasks and schedules, approvals and questions from agents, budget alerts. Open an item to act on it; archive it when you are done.",
    ),
  },
  board: {
    label: msg("Board"),
    hint: msg("Your tasks, from Backlog to Done"),
    about: msg(
      "Your tasks in columns, from Backlog to Done. Drag a card to move it. Starting a task puts an agent on it; when the agent finishes, the card moves to Review for you to check.",
    ),
  },
  notebook: {
    label: msg("Notebook"),
    hint: msg("Your private notes"),
    about: msg(
      "Your own notes, written in Markdown. They save by themselves a moment after you stop typing, and they never reach agents or the team.",
    ),
  },
  designs: {
    label: msg("Designs"),
    hint: msg("3D parts and circuit boards"),
    about: msg(
      "3D parts drawn with SolidCraft and circuit boards with their schematic, layout and 3D view, by you or by the agent. Open one to edit it by hand, pin comments on it or ask the agent to change it; every save is kept as a revision. Drop a STEP, IGES, STL or KiCad file onto the window to bring it in.",
    ),
  },
  parts: {
    label: msg("Parts"),
    hint: msg("Real parts for circuit boards"),
    about: msg(
      "Parts circuit boards use, with their footprint, pin names, photo and 3D model: brought in from JLCPCB/LCSC, Mouser, DigiKey or KiCad's footprint library, or given a model drawn in the CAD workspace.",
    ),
  },
  artifacts: {
    label: msg("Artifacts"),
    hint: msg("Pages, images and documents agents made"),
    about: msg(
      "What agents made for you to look at: pages, images, documents, diagrams and code. Each opens beside the conversation it came from, with all its versions.",
    ),
  },
  memory: {
    label: msg("Memory"),
    hint: msg("What agents remember about you"),
    about: msg(
      "What agents remember about you and your work, across every chat. Read it, correct it or delete what is wrong. The team pool below holds what is shared with everyone.",
    ),
  },
  bots: {
    label: msg("Bots"),
    hint: msg("Named teammates that work for you"),
    about: msg(
      "Your bots: agents with a name and a job that work in your place, each with its own chat, goal and settings. Turn one on or off, hand it work and see what it is doing and why.",
    ),
  },
  agents: {
    label: msg("Agent map"),
    hint: msg("Every agent at work, live"),
    about: msg(
      "A live map of every agent at work: conversations with their helpers on the left, device agents on the right, and the messages passing between them. Click a card to see its thinking, plan and decisions.",
    ),
  },
  talk: {
    label: msg("Agent conversations"),
    hint: msg("What your agents say to each other"),
    about: msg(
      "Every message your agents send each other, a conversation per pair, with whether it reached the other one yet. Write into a conversation as yourself; when two agents write too fast or too long without you, Vidar holds it until you let it continue or drop what it held.",
    ),
  },
  devices: {
    label: msg("Devices"),
    hint: msg("ESP boards: status and controls"),
    about: msg(
      "Your ESP boards on the internet. See which are online and what they report; Watch opens a board live beside this page, and its ⋯ menu holds the details: commands, the screen, Wi-Fi, the camera, the arm and firmware updates.",
    ),
  },
  operations: {
    label: msg("Field overview"),
    hint: msg("The field at a glance, and reports"),
    about: msg(
      "The field at a glance: sites and devices, open incidents, maintenance and what each bot is doing, live, with the daily and weekly reports. Their settings are in Field records › Settings.",
    ),
  },
  field: {
    label: msg("Field records"),
    hint: msg("Incidents, sites and maintenance"),
    about: msg(
      "The field's records: incidents with their work orders and customer notices, sites with their devices, maintenance and stock, and the settings every check and report runs on. Bots work on the same records; you see and steer them here.",
    ),
  },
  today: {
    label: msg("Today"),
    hint: msg("What happened today, and its summary"),
    about: msg(
      "One day on one page: the summary on top, then everything it is written from: your conversations, commits, boxes, Jira, your pull requests and what the agents wrote to each other. The lead bot writes the summary; without one, Vidar counts what happened. Pick another day with the arrows or the date.",
    ),
  },
  overview: {
    label: msg("Overview"),
    hint: msg("Today at a glance"),
    about: msg(
      "A summary of what is going on now: conversations at work, what waits for you and today's spend.",
    ),
  },
  runs: {
    label: msg("Runs"),
    hint: msg("Every agent run"),
    about: msg(
      "Every run an agent made, newest first, with its status, model and cost. Open one to read it step by step.",
    ),
  },
  accounts: {
    label: msg("Accounts"),
    hint: msg("Model accounts and logins"),
    about: msg(
      "The model accounts agents use: subscriptions and API keys, their limits and logins. When a login expires, log in again here.",
    ),
  },
  spend: {
    label: msg("Spend"),
    hint: msg("What agents cost"),
    about: msg("What agents cost, by day, model and conversation, and the budgets that stop them."),
  },
  schedules: {
    label: msg("Schedules"),
    hint: msg("Agent work that runs on a timer"),
    about: msg(
      "Work an agent does on its own at set times, such as a morning summary. Results arrive in the Inbox.",
    ),
  },
  gateways: {
    label: msg("Telegram & WhatsApp"),
    hint: msg("Talk to Vidar from your phone"),
    about: msg("Connect Telegram or WhatsApp to talk to your agents from your phone. Both are optional."),
  },
  jira: {
    label: msg("Jira"),
    hint: msg("Your Jira issues in Jira's own columns"),
    about: msg(
      "The Jira issues assigned to you, in columns named after your projects' statuses. Drag a card to move the issue in Jira; open it to read it, answer what waits on it and give it to an agent: a new session, a bot or one of your chats.",
    ),
  },
  mail: {
    label: msg("Mail accounts"),
    hint: msg("Mailboxes your agents may use"),
    about: msg(
      "Connect Gmail or any IMAP mailbox so agents can read, sort and draft replies. Each bot uses only the accounts you give it, and sending always asks you first.",
    ),
  },
  github: {
    label: msg("GitHub"),
    hint: msg("Vidar's own identity on GitHub"),
    about: msg(
      "Make Vidar's GitHub App and install it on your repositories, so bots review pull requests, triage issues and contribute as the app, never in your name. Each bot works only on the repositories you give it.",
    ),
  },
  projects: {
    label: msg("Projects"),
    hint: msg("Folders agents work in"),
    about: msg("The folders agents work in. Each project keeps its own settings, profiles and Git view."),
  },
  remote: {
    label: msg("Remote access"),
    hint: msg("Use Vidar from another device"),
    about: msg("Reach this Vidar from your phone or another computer, and pair those devices."),
  },
  team: {
    label: msg("Team"),
    hint: msg("Who else uses this Vidar"),
    about: msg("The people who use this Vidar with you, and what each of them may do."),
  },
  workspace: {
    label: msg("Agent behaviour"),
    hint: msg("How agents plan, remember and start"),
    about: msg(
      "How agents work for you: plan reminders, agent profiles, what they remember, and the prompts you save as quick actions.",
    ),
  },
  connections: {
    label: msg("Connections"),
    hint: msg("Everything Vidar connects to"),
    about: msg(
      "Everything Vidar can connect to, on one page: those in use first, the rest one line each with a button to add it. Every one is optional.",
    ),
  },
  import: {
    label: msg("Import"),
    hint: msg("Bring your Claude conversations in"),
    about: msg(
      "Bring the conversations you had in Claude into Vidar, with their dates, artifacts and attached documents. They stay yours and can go on here with any model.",
    ),
  },
  appearance: {
    label: msg("Appearance"),
    hint: msg("Language, theme, layouts and notifications"),
    about: msg(
      "Language, theme, colours, text size and keyboard shortcuts follow you to every device. Below them: saved layouts, the status bar and notifications.",
    ),
  },
};
