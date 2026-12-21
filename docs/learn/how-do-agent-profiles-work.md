# How do agent profiles work?

An **agent profile** is a saved way of working for Vidar's own agent: extra instructions plus a few
settings (model, approval mode, thinking, which tools, an advisor, a prewalk model and the models of the
work beside the agent: helpers, summaries and the completion review).
You make one in Settings › Agent › Behaviour › Agent profiles (or write its file by hand) and
pick it in the composer's **Profile** chip; the next messages of that chat, or every turn of a Vidar run
started with it, use it.

## 1. A profile is a Markdown file
Profiles live in two folders:

- `<folder>/.vidar/agents/*.md`: the **project's**, offered only for chats and runs in that folder;
- `~/.vidar/agents/*.md`: **yours**, offered everywhere.

A file looks like this:

```markdown
---
description: Reviews changes, never edits
model: anthropic/claude-sonnet-4-5
approvals: always-ask
thinking: high
tools: [read, glob, grep]
---
Review the change the user names. Point out bugs first, then risks.
```

The part between the `---` lines is the **front matter**; everything in it is optional. The name is the
file name (`reviewer.md` → `reviewer`) unless `name:` says otherwise. The text below reaches the agent
under a heading with the profile's name, in the context reminder in front of the message that starts using
the profile (ADR 0062). A file without front matter is all instructions.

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
an approval mode must be `always-ask`, `write` or `yolo`, and a model must look like `provider/model`.

A file that fails becomes a **problem**, with the reason and its path, instead of breaking the list: the
other files still load. Only `.md` files count, each at most 64 KB.

When both folders hold a profile with the same name, the **project's wins**: a repository can bring its own
`reviewer` that hides yours. In your home folder both folders are the same one, read once as yours.

## 3. Listing them in the app
The composer asks `agent_profiles_list { cwd }` whenever the chosen folder changes (after a short pause
while you type). The service (`apps/service/src/profiles.ts`, `listProfiles`) makes the folder canonical
like chats do, reads the profiles and answers `agent_profiles` to that window only: every profile with its
instructions, the files with problems, and `tools`, the names a profile may list. Members and the owner
may ask (viewers cannot start chats or runs, so they have no use for it). The store keeps the latest answer
per folder.

Picking a profile also sets the composer's approval mode and thinking from it, so you see what the turn
will do and can still change them. "None" goes back to what this device prefers. The owner's picker ends
with "Manage profiles…", which opens Settings › Agent › Behaviour.

## 4. Making and changing them in the app
Settings › Agent › Behaviour › Agent profiles (`apps/desktop/src/ProfileSettings.tsx`) shows either **yours** or
**a folder's own** profiles, and for the owner an editor: name, description, model, advisor, prewalk, and
the helpers, summaries and completion review models (any model of your accounts, or a typed
`provider/model`), approvals, thinking, tool checkboxes (none
checked means every tool), max calls, and the instructions.

Saving sends `agent_profile_save { scope, cwd?, originalName?, profile }`; deleting sends
`agent_profile_delete { scope, cwd?, name }`. Both are owner-only, because they write files on the
service's computer. The service never takes a path from the app:

1. The scope picks the folder: home for yours, the given folder (made canonical) for a folder's. Home
   itself is refused as "a folder", because its agents folder is already yours.
2. It reads that one folder (`loadScope`) and finds the profile being edited by its name. A new name that
   another profile there already has is refused.
3. `formatProfile` writes the file text, quoting values the parser would otherwise misread, then reads the
   text back with the same parser and checks every field came back unchanged. So anything that would show
   up as a problem (an unknown tool, `gpt-5` as a model, a value with both kinds of quote marks and a
   ` #`) is refused with that reason instead of being saved.
4. The file name comes from the name (`profileFileName`): lowercase letters, digits, `-` and `_`, so
   `Code Reviewer` becomes `code-reviewer.md` and `../x` becomes `x.md` inside the agents folder. A
   different profile's file with the same name is refused rather than overwritten.
5. A rename writes the new file first and removes the old one only after that worked.

The answer is a fresh `agent_profiles` for that folder, so the list on screen changes at once.

## 5. Using one
**In a chat**, the message carries `controls.profile` (a name). `ChatManager` (`apps/service/src/chats.ts`)
looks the name up again in the chat's folder with `findProfile`, before anything else happens: an unknown
name refuses the message with "No agent profile named … in this folder.", and a new chat is then not
created at all. A known one becomes `TurnControls { approvals, thinking, profile }`
(`packages/harness/src/turn.ts`); approvals and thinking come from the message, the profile brings the
rest. Nothing stores the choice: like approvals, it rides on each message.

**In a run** (`run_start { controls: { approvals, thinking, profile } }`, Vidar's engine on this computer
only), `RunControls.pin` (`apps/service/src/profiles.ts`) reads the profile once when the run starts and
stores the whole controls, instructions included, in `ui_state` under `run_controls:<runId>`. A later
`run_send` with controls replaces approvals and thinking and keeps the profile unless it names another
(`RunControls.update`). Every message `RunManager` gives the engine carries the stored controls, and when a
released or restarted run resumes, the engine gets them again through the run's extras. So a run keeps the
profile it started with even if the file changes later. Runs from before keep their profile alone under
`run_profile:<runId>`, still read.

## 6. What the loop does with it
`engine.ts` applies the turn's profile when the turn starts: its instructions go in the context reminder, its
`model` replaces the session's model for that turn, `tools` narrows the tool list (`ask` and `context_get`
always stay), and `advisor`/`prewalk` switch those features on (see "What does the advisor do?").

## 7. Model slots: the work beside the agent
Three settings name the model for work the loop does beside the agent's own calls. Left empty, that work
runs on the turn's model, as before:

| Setting | Its calls | Why another model can pay off |
| --- | --- | --- |
| `helpers` | every helper the `task` tool starts | a helper starts with an empty conversation, so a cheaper or faster model loses no prompt cache |
| `summarizer` | the summary that replaces older messages (`compact`, also the one prepared in the background) | the summary is one call on a long conversation; it does not share the agent's cache, so it pays off only when its model's input price is below the agent model's cache-read price, or for speed |
| `reviewer` | the completion review (ADR 0041 §5) | the review is one fresh call with its own short prompt; before, it went to the advisor, then the turn's model, which is still the order when `reviewer` is empty |

In code a slot is `Agent.model` in `engine.ts`: a helper's agent carries the `helpers` model, and a
summary is written on a copy of the conversation carrying the `summarizer` model (`summarizing`). Such
calls show their model on their `usage` events but send no `model` event, which stays the conversation's
own. The agent itself never changes model in the middle of a session for a slot, so its prompt cache stays
warm. The eval set (`bun run eval -- --a … --a-profile … --b-profile …`) compares a profile with and
without a slot on the same tasks.
