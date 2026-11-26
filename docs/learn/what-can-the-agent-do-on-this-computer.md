# What can the agent do on this computer?

Short answer: whatever your Windows user can do, unless an approval stops it. cockpit is not a sandbox.
This note says where the limits are and where they are not.

## 1. Whose rights
The service (`apps/service/src/main.ts`) runs as the user who started it, usually from the Startup
folder. Every engine and every tool runs inside that process or as its child: cockpit's own agent
(`packages/harness`), Claude Code and omp. They can read and change what that user can, reach the
network and start programs. Nothing runs as an administrator unless the user started the service as one.

## 2. What the folder limits, and what it does not
The file tools (`read`, `write`, `edit`, `move`, `delete`, `grep`, `glob`) resolve every path with
`resolveInProject` (`packages/harness/src/paths.ts`): a path outside the chat's or run's folder, or a link
that leads out of it, is refused. A chat with no chosen folder works in your home folder, so the whole
home folder is in reach.

`shell` is different: it runs a PowerShell command whose working directory is the folder, but the command
itself can touch anything the user can. The same holds for Claude Code's and omp's own tools.

## 3. What the approval mode decides
Every tool has a tier (`ToolTier` in `packages/harness/src/tools.ts`): `read` changes nothing, `write`
changes files in the folder, `exec` runs code or acts outside the folder (shell, device commands, the
device display, Jira comments). The turn's approval mode, omp's modes, picks which tiers wait for you:

| Mode | Runs unasked | Waits for you |
| --- | --- | --- |
| Always ask | read | write, exec |
| Write | read, write | exec |
| YOLO (the composer's default) | everything else | a Jira comment |

So in YOLO a chat's agent can delete files in its folder, run any shell command, switch a relay on an
ESP board and update that board's firmware without asking. The boards are left to it on purpose: the
agent is meant to solve a problem there by itself, new firmware included. One call waits in every mode:
`jira_comment` (`alwaysAsk` in `packages/harness/src/tools.ts`), because it is written in your name to
other people. An approval card shows the whole command, line breaks included, so a harmless first line
cannot hide what follows it; only a command over 8,000 characters loses its middle, and the card says so. Turns that start from Telegram, WhatsApp, a call or a
schedule carry no mode and run as Always ask. Claude Code and omp runs use their own settings (omp's
`tools.approvalMode`, Claude Code's permission prompts), not cockpit's composer.

## 4. What still protects you
- **Undo:** file changes of a turn become a checkpoint; *Undo changes of this turn* puts them back. Shell
  commands, device commands and Jira comments cannot be undone.
- **Who may ask at all:** every request is checked on the service by the caller's role
  (`apps/service/src/team.ts`). A member can start chats and runs that work on this computer, with the
  same tools; a viewer changes nothing. Remote access, the team and the status bar command are changed
  only from the computer's own app (`LOCAL_ONLY`), so a stolen phone token cannot add users or devices.
  A member who picks YOLO gets nothing they could not already allow with a click, but invite only people
  you would let use your user account.
- **Secrets:** API keys and tokens live in the Windows credential store, not in the database or the repo.
  A shell command running as you can still read whatever your user can read.

## 5. If you want a harder boundary
Run the service as a separate Windows user that owns only the project folders, or inside a virtual
machine, and give it its own accounts. Use Always ask or Write for work in folders that hold anything you
cannot restore, and keep backups: an approval card is a pause for judgement, not a security boundary.
