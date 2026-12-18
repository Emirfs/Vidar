# 0053. Checkpoints live in shadow repositories

Status: accepted (2026-12-18)

## Context

A checkpoint (one turn's file changes, for Undo) saw only Vidar's own file tools and lived in the engine's
memory. A shell command's changes could not be undone, and a restart or a released run lost every
checkpoint. The current phase (roadmap, Current, step 4) takes other agents' ideas in Vidar's own way:

| Source | How it snapshots | What Vidar takes | What it leaves |
| ------ | ---------------- | ---------------- | -------------- |
| opencode | `git add` + `write-tree` into a separate git dir per project, a tree per step, `diff` between trees | trees in a separate git dir, a picture at both ends of a turn | a snapshot per step (a turn is Vidar's unit of undo) |
| Hermes | shadow git repositories per working directory | the idea of a repository the user never sees | — |
| Claude Code | file-tool edits only, kept per session | the tool-only path as the fallback | missing shell changes |
| pi | `/tree` and `/fork` of the conversation, no file snapshots | — (forking is a separate change) | — |
| Vidar today | `beforeWrite` in memory, `checkpoint` events, Undo under a turn, `run_undo` / `chat_undo` | the events, the protocol and the Undo button unchanged | memory as the only store |

## Decision

1. A shadow repository per folder under `<data>/snapshots/repos`, used only through `GIT_DIR`,
   `GIT_WORK_TREE` and `GIT_INDEX_FILE`, with the user's and the system's git configuration off. The
   folder's own repository is never touched; a folder without git works the same.
2. The engine pictures the working folder at each turn's start and end; the difference is the checkpoint.
   `beforeWrite` stays for what the picture leaves out, its contents stored as blobs.
3. Checkpoints are written per session (`<data>/snapshots/sessions/<id>.json`) and named by refs, so Undo
   works after a restart; the service reads which are undoable without starting the agent.
4. The first picture of a folder runs in the background; the home folder, a drive's root and very large
   folders are not pictured. Failure of any kind falls back to the tool-only checkpoint of before.
5. No protocol change: `checkpoint` and `checkpoint_undone` events and the undo requests stay as they are.

## Consequences

- The shell's changes in the working folder can be undone; a turn's checkpoint may also hold the owner's
  own edits made during it.
- The data folder grows with the snapshots (12 MB for this repository); `git gc --auto` and the 200-checkpoint
  cap per session bound it. The size limits (8 MB per file, 30 000 files and 512 MB per first picture) and the
  cap are provisional: measure the largest changed files and the turns per conversation over a month.
- git is needed for the new behaviour; without it everything works as before.
