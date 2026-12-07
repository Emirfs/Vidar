# How are the settings grouped?

Settings has six sections (`SETTINGS_SECTIONS` in `apps/desktop/src/Settings.tsx`):

| Section | What it holds |
| --- | --- |
| Appearance | Language, theme, text size and shortcuts, then saved layouts, the status bar command and notifications (`AppearanceSettings` in `WorkspaceSettings.tsx`). |
| Agent | Three tabs: Accounts, Behaviour (plan reminders, agent profiles, agent memory, quick actions) and Schedules. |
| Spend | What the models cost, and the budgets. |
| Projects | The folders agents work in. |
| Connections | One page listing everything Vidar can connect to (`ConnectionsPage.tsx`). |
| Team | The people and PCs of this Vidar. |

## Pages stay pages
Each settings page is still its own page kind in the layout: `accounts`, `workspace`, `gateways` and so on
(`PaneView` in `packages/protocol/src/layout.ts`). A stored layout, a link from another page and Ctrl+K
(`SETTINGS_PAGES`) keep working. A section only names its pages. `SettingsFrame` puts the six sections
beside whichever page a pane shows. It marks the section that holds that page and puts the section's other
pages above it:

- tabs for Agent;
- a "← Connections" link on a connection's own page.

A section opens on the first page this user may see: the owner's Agent opens on Accounts, while a team
member's opens on Behaviour, since accounts and schedules are the owner's.

## Connections on one page
`connections` is the one page kind added for this (protocol 79). Its rows come from `CONNECTIONS`, each
with a `status` read from the state the service already sends:

- Telegram and WhatsApp: their `state`.
- Jira: its `state`.
- Mail: the number of accounts.
- GitHub: whether the app exists, and its installations.
- Remote access: `enabled`.
- Import: whether Claude Code is kept in sync.

A connection with a status is "in use" and shows on top with that status, in amber when it needs a look. The
rest sit below, one line each with Add, which opens its page. Nothing is set up from the list itself, so
every connection stays optional.

## Nothing takes the keyboard
A pane that becomes focused puts the cursor in its message box (`Pane` in `Workspace.tsx`), and only
there (`textarea[data-composer]`). Before, it took the first text box of any page, and Settings opened with the
cursor in the Quick actions form. That form now waits behind an "Add quick action" button.
