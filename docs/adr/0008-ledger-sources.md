# The ledger counts each call once, where it is known best

cockpit's own agent and chats call models through `packages/llm`; Claude Code and omp call them themselves.
Counting both from cockpit's run events would count Claude Code and omp runs that cockpit started twice:
once from the run's `usage` events, once from the engine's own session log, which those engines write either
way. Run events also lack what the ledger needs (the account, one record per call) and miss everything done
in those tools outside cockpit.

So each call has one source:

- **Calls cockpit makes** are recorded by the service's `Ledger` when the call finishes. Every engine and
  chat gets the `Llm` from `ledger.meter()`, which sees the account the rotation picked and the run or chat
  (through the call's session id). The same wrapper checks budgets before a call starts.
- **Claude Code and omp** are read from their session logs (`~/.claude/projects/**.jsonl`,
  `~/.omp/agent/sessions/**.jsonl`), from where the last read stopped, every minute. A record's id is the
  provider's message id (Claude Code) or the session and entry id (omp), so a log read twice, or rewritten,
  changes nothing. omp's own cost is kept; Claude Code's logs carry no cost, so the provider catalog prices
  them. Both count as estimates: the logs do not say whether a subscription or an API key paid.

## Consequences

- The numbers for Claude Code and omp are those engines' own; tokens match their logs call for call.
- The `usage` run events stay for the run view's totals but are no longer the ledger's input.
- Budgets can stop or redirect only calls cockpit makes. Claude Code and omp are counted, not limited.
- Spend is per local day, fixed when the call is recorded.
