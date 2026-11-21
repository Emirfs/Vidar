# Runs belong to folders; projects are saved folders

A run used to need a project: the user had to register a folder before an agent could work in it.
Terminals and terminal multiplexers (herdr, Tern) never ask that. A pane opens in a folder, the home
folder by default, and grouping comes after: herdr's workspaces roll up from the agents inside them.

cockpit now does the same. A run stores the folder it works in (`runs.cwd`, canonical path) and nothing
else about where it lives. A run starts in the folder the user gives, else the project's folder, else the
home folder of the service's user. A **project** is a saved folder with a name: it groups every run whose
folder is the project's folder or inside it, and that link is computed when runs are listed, never stored.

## Consequences

- Starting an agent needs no setup: open cockpit, pick an engine, type. The last folder used is offered
  first, like a terminal reopening where you left it.
- Adding a project later groups the runs already made in its folder; removing a project removes only the
  grouping. Runs, their events and their usage are never deleted with it (before, `ON DELETE CASCADE` did).
- An agent can now run in the home folder. Tools that write or run commands still ask for approval
  (cockpit engine) or follow the engine's own approval settings (Claude Code, omp).
- Migration 5 rebuilds the `runs` table. Foreign keys are switched off while migrations run, and every
  migration must pass `PRAGMA foreign_key_check` before its version is written.
- The ledger (F3) attributes spend by folder first and by project through the same derivation, so
  grouping can change after the fact without rewriting usage.
