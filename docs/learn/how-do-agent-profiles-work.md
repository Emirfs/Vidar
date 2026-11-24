# How do agent profiles work?

An **agent profile** is a saved way of working for cockpit's own agent: extra instructions plus a few
settings (model, approval mode, thinking, which tools, how many model calls a turn may make, an advisor
and a prewalk model). You pick one in the composer's **Profile** chip; the next messages of that chat, or
every turn of a cockpit run started with it, use it.

## 1. A profile is a Markdown file
Profiles live in two folders:

- `<folder>/.cockpit/agents/*.md`: the **project's**, offered only for chats and runs in that folder;
- `~/.cockpit/agents/*.md`: **yours**, offered everywhere.

A file looks like this:

```markdown
---
description: Reviews changes, never edits
model: anthropic/claude-sonnet-4-5
approvals: always-ask
thinking: high
tools: [read, glob, grep]
maxCalls: 40
---
Review the change the user names. Point out bugs first, then risks.
```

The part between the `---` lines is the **front matter**; everything in it is optional. The name is the
file name (`reviewer.md` → `reviewer`) unless `name:` says otherwise. The text below is added to the
agent's system prompt, under a heading with the profile's name, while the profile is in use. A file
without front matter is all instructions.

## 2. Reading the files: strict on purpose
`packages/harness/src/profiles.ts` reads both folders (`loadProfiles`). Its parser understands only a
small part of YAML: `key: value` lines, quoted values, `#` comments (a whole line, or after a space at the
end of one; put a value in quotes when it holds ` #`), and lists written either inline
(`tools: [read, grep]`) or as `- item` lines under an empty `tools:`. A value is a list only when it starts
with `[` and ends with `]`, so `description: [WIP] reviewer` is plain text. Anything else (an unknown key,
a key written twice, a list where one value belongs, a missing closing `---`) is not guessed at. Every
name in `tools` must be a tool the engine can offer (`TOOL_NAMES`, read from the tools' own definitions);
`Read` or a typo is reported instead of quietly leaving the agent without that tool. The values are
then checked with the same schema clients see (`AgentProfileView` in `packages/protocol/src/agents.ts`):
an approval mode must be `always-ask`, `write` or `yolo`, a model must look like `provider/model`,
`maxCalls` must be a positive whole number.

A file that fails becomes a **problem**, with the reason and its path, instead of breaking the list: the
other files still load. Only `.md` files count, at most 100 per folder, each at most 64 KB.

When both folders hold a profile with the same name, the **project's wins**: a repository can bring its own
`reviewer` that hides yours. In your home folder both folders are the same one, read once as yours.

## 3. Listing them in the app
The composer asks `agent_profiles_list { cwd }` whenever the chosen folder changes (after a short pause
while you type). The service (`apps/service/src/profiles.ts`, `listProfiles`) makes the folder canonical
like chats do, reads the profiles and answers `agent_profiles` to that window only. Members and the owner
may ask (viewers cannot start chats or runs, so they have no use for it). Only the settings go over the
wire: the instructions stay on the service. The store keeps the latest answer per folder; Settings ›
Workspace › Agent profiles shows yours and the files with problems.

Picking a profile also sets the composer's approval mode and thinking from it, so you see what the turn
will do and can still change them. "None" goes back to what this device prefers.

## 4. Using one
**In a chat**, the message carries `controls.profile` (a name). `ChatManager` (`apps/service/src/chats.ts`)
looks the name up again in the chat's folder with `findProfile`, before anything else happens: an unknown
name refuses the message with "No agent profile named … in this folder.", and a new chat is then not
created at all. A known one becomes `TurnControls { approvals, thinking, profile }`
(`packages/harness/src/turn.ts`); approvals and thinking come from the message, the profile brings the
rest. Nothing stores the choice: like approvals, it rides on each message.

**In a run** (`run_start { profile }`, cockpit's engine only), `RunProfiles.pin` reads the profile once
when the run starts and stores it, instructions included, in `ui_state` under `run_profile:<runId>`. When
the engine starts, and again whenever a released or restarted run resumes, it asks the service for the
run's extras; `RunProfiles.controls` hands back `approvals` (the profile's, or always-ask), `thinking` and
the profile. So a run keeps the profile it started with even if the file changes later.

## 5. What the loop does with it
`engine.ts` applies the turn's profile when the turn starts: its instructions join the system prompt, its
`model` replaces the session's model for that turn, `tools` narrows the tool list (`ask` always stays),
`maxCalls` caps the turn, and `advisor`/`prewalk` switch those features on (see "What does the advisor
do?").
