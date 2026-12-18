# The owner's rules run in the loop

The gates (ADR 0041) made Vidar's agent pass fixed checks inside the loop instead of reading them as advice.
The owner also has rules of his own ("never force-push", "ask before publishing", "UI files keep the Turkish
catalog in step"), and today they can only go into `AGENTS.md`, where they are advice the model may skip, and
where a rule about one folder costs prompt on every call.

## Decision

- **Files the owner writes**, one rule per Markdown file in `.vidar/rules/` (a folder's, and the home folder's
  for everywhere; the folder's wins by name), with strict front matter: `when` (before, after, stream, path),
  `tools`, `match`, `paths`, `action` (deny, ask, note). The body is the text the model reads.
- **Enforced where the gates are** (`runTool` in `engine.ts`): a deny is a tool error, an ask is an approval
  card in every mode, notes join the result. A `stream` rule aborts the model call it matches while it is
  written and asks again with its text, once per rule and turn.
- **Never in the system prompt or the tool list**, so a rule costs nothing until it applies and the prompt
  cache is never rewritten (ADR 0028). A `path` rule's text joins the result that first touches its files and
  is carried through a summary.
- **Declarative only for now.** A rule matches and acts; it does not run a program. Running the owner's
  commands on every tool call is a larger surface (latency, a command that hangs, what it may see) to decide
  separately.

## Consequences

- The format is the owner's to keep; a change to it must read the old files or say clearly which it leaves out.
- A rule that is not valid is left out with an error on the timeline, never guessed at.
- A `stream` stop discards an answer the owner may have seen in the live draft.
