# Agent workspace implementation checklist

Branch: `feat/agent-workspace`. Build from the active application's `feat/continuable-runs` snapshot in an isolated worktree. Do not migrate or restart the user's live installation. A checked box means the stated behavior was exercised, not merely designed. Commit each verified slice locally. Nothing in this checklist authorizes publishing, sending a message, sharing credentials, or running tests on live devices.

## Agent work (current)

- [x] Delegate independent slices together and express real prerequisites. Batch validation precedes helper calls; failed prerequisites block descendants, not siblings. Verified with `subagents.test.ts` and the existing parallel helper engine scenario.
- [x] Reduced tokens for two matched evidence-only helper assignments using the same local `qwen3:4b` model. Both modes returned both exact answers. Total prompt + completion tokens: 5,221 with all read-only tools versus 785 with none (85.0% fewer). This is a helper-call result, not a full-run or monetary savings estimate.
  - [x] Restrict schemas per helper, omit unusable skill catalogs and refuse permission expansion before calling the model.
  - [x] Local Ollama comparison: `qwen3:4b`, identical temporary-file lookup, temperature 0, seed 11, 256 output tokens per call. All read-only schemas: 2,199 input / 256 output. Only `read`: 840 input / 256 output. Neither condition completed the lookup. Ollama did not separate cache usage; there was no provider charge. This is not a successful-task savings claim.
  - [x] Reproducible single-call triage benchmark: `bun docs/spikes/helper-token-bench.ts`. With the full read-only catalog vs. no tools, failed-job identification used 2,208/390 vs. 365/252 input/output tokens; ready-issue identification used 2,222/401 vs. 379/445. Neither mode met the exact-answer acceptance criterion on either task. Cache usage unreported; no provider charge, local compute cost not measured. Do not use this evidence to forecast successful-task savings.
  - [x] A helper stopped by the model output limit is a failed prerequisite, even if it emitted partial text. An engine regression test verified that no model call is made for its dependent.
  - [x] Evidence-only assignments retain project rules but no longer receive irrelevant tool instructions or host details. The comparison script now uses the local server's OpenAI-compatible endpoint, like the product; it checks exact final text and reports total input, cached input when supplied and output including reasoning. Prior native-API results above are reproducible at `823736247e`.
  - `bun docs/spikes/helper-token-bench.ts`, OpenAI-compatible local endpoint: failed-job all/scoped input 2,208/103 (cached 0/10), output 390/205; ready-issue input 2,222/117 (cached 2,153/48), output 401/360. Cached inputs are included in prompt counts, not added. Both arms used the same seed, output limit and acceptance test. Provider charges were zero; electricity, parent coordination and full-task latency were not measured.
- [x] Show the helper dependency diagram, execution state and reported token totals in the shared chat/run event card. Verified the protocol and harness, then rendered scheduler events in a 390 px browser and operated the disclosure with Enter.

## Source control

- [x] Inspect a saved GitHub.com project's issues and PRs, changed files, reviews, check runs and legacy commit statuses; show live API quota and reset, and distinguish network, authorization and rate-limit errors. Links open on GitHub; the inspector performs no external writes.
  - In the desktop web client, inspected a real 30-file PR page, empty review/check/status views and 15 API quota resources. A separate `cli/cli` PR returned a review and seven checks, including successful and skipped checks. GitHub API quota is not an AI account allowance.
- [ ] Inventory Fork's views and actions by platform and publish a parity matrix. Implement history graph, refs/remotes, working tree/index, file and hunk diffs, blame, search, stashes, worktrees, conflicts, submodules and operation history; verify state against Git in disposable repos. Do not call a partial browser Fork parity.
  - [x] Read-only working tree/index status, refs and paginated commit history with parent IDs. Verified local output and history pagination through the browser.
  - [x] Read-only worktrees (including detached/locked/prunable), stash list and reference updates. Verified a named stash and detached worktree in a disposable repository and worktrees, paged reflog and empty stashes in the desktop web client.
  - [x] Published the [Mac/Windows Fork comparison](fork-parity.md) against the vendor's platform-specific inventories. This documents outstanding behavior, not tested equivalence with an installed Fork edition.
  - [x] Browse any listed commit's file tree, descend into a folder and return to the original history page without checkout. Verified against `git ls-tree` and WebKit. Object names and mode are shown; blob contents and blame remain open.

## Workspace

- [ ] Modernize the workspace using existing design tokens; verify narrow splits, light/dark themes and actual keyboard navigation.
- [ ] Improve reading: scalable type, readable line lengths, contrast, selectable output and an accessible text alternative to diagrams.
- [ ] Persist user-specific layout, density, fonts, colors and shortcuts with export/import and reset; no arbitrary privileged scripts.
- [x] Private Markdown notebook with literal find, editing, save status, tab-scoped draft recovery and export. Verified recovery on reload, selected match, conflicting saves in separate WebKit windows, explicit merge and downloaded file contents. Saved data survives a service restart. Closing a tab can discard an unsaved draft; it never becomes team memory.

## Accounts and scheduling

- [x] Account quota visibility: read explicit short/weekly plan windows from ordinary provider responses, persist the observation on its account, show source, reset, age, and unsupported/unknown states. No estimates or background quota probes. Validated parser units, real SQLite reopen, and the browser using provider-header fixtures; no live paid account was exercised.
- [ ] Plan real queued work across opted-in working hours, time zones, five-hour windows and week resets. Preserve chat context locally between windows, without artificial paid keep-alives.
  - [x] Opt-in `workdays 09:00-18:00 Europe/Istanbul` timing for a real run, task or existing chat. Verified named-zone DST, no fire at closing, skip after sleep/restart, and save through the UI. No dummy calls. Starts remain wall-clock slots, not provider-reset-aligned dispatch.
- [x] Linear weekly pacing estimate from reported utilization and reset, optional pinned-account reserve, and a visible held reason without a model call. Forecast/guard edge tests, scheduler no-dispatch/resume test and UI unknown-window hold passed. Parallel in-flight work is not reserved; at-most-once dispatch may lose an occurrence on a crash.
- [ ] Enable opt-in organization-funded usage only where provider terms and delegated credentials permit it. Enforce per-member budgets and revocation; do not transfer personal session tokens, cookies or unsupported subscription allowances.
  - [x] Cockpit Agent excludes OAuth subscriptions even if an old database marked them shared. Verified owner consent, member use and revocation for local capacity; team API keys require owner authorization. Provider contracts are not independently verified; other CLI engines and strict in-flight reservations remain separate.

## Memory and team

- [x] Cockpit-native personal/project memory: source, revision-checked update/forget, expiry and indexed retrieval scoped to the authenticated author and chat folder. Verified isolation, retention and recall boundaries with tests; WebKit exercised save, reload, search, edit and forget. Explicit `/recall` adds bounded references to chat history; it does not erase prior transcripts or train a model.
- [x] Opt-in memory selection and extractive summaries on a pinned loopback local or authorized API model. WebKit selected a sourced passage with real `qwen3:4b`; the memory ledger recorded 85 input and 284 output tokens, zero billed USD. The route survived a service restart and switched back to index-only. Tests verified user accounting, revoked access, stale entries, invalid model choices, budget fallback refusal and no redirect of private payloads. No paid account was exercised.
- [x] Project rooms deliver team messages, notes, results and links to a project's board tasks only to the recipients the sender chose. Service tests with the owner and three members verified sender and recipient rules, non-member refusal, delivery isolation for a member who was not a recipient, task-to-project validation, sender-only withdrawal, and that revoking a recipient's membership removes their deliveries without restoring them on rejoin. They also verified that revoking a sender removes their posts for everyone. In WebKit, the owner added two teammates, sent one message to both and withdrew it with a two-step confirmation. Shared tasks are links to the existing board; posts do not copy chats or private memory.
- [x] Consultations: an owner's chat agent asks a linked machine's agent one approved question, of at most 2,000 characters, about one project folder. Only the question crosses. The answer is at most 4,000 characters and comes from a read-only session (`read`/`glob`/`grep`/`ast_grep`, no consult tool, so it cannot start a cycle). Each consultation has a correlation id, a deadline on both ends, cancellation on stop or link loss, and at most two answers in flight per peer. A worker may consult only main-computer projects its owner ticked, and the answering side re-checks this on every question. Two real services with a fake model verified both directions, the open/close revocation, no transfer of the asking chat, and `consult` ledger rows on the answering computer. Unit tests verified the deadline, stop, forged replies from another link, the concurrency cap and link drops. Live WebKit and two sandbox services: real `qwen3:4b` issued `consult_peer`, the approval card showed the exact question, a misconfigured worker account returned its error to the chat, and unticking reached the worker at once. A direct real `qwen3:4b` answering session answered correctly from LAB.md in 231 s, which raised the deadline to five minutes. No full real-model round trip through both services finished: the chat's own CPU-bound model needed over 7 minutes per call. Not covered: consult tools in `cockpit` engine runs.
- [ ] Add a company memory pool with reviewed contributions, provenance, project/organization permissions, audit and deletion. A personal fact is never silently promoted.

## Test surfaces

- [ ] Open a mobile application in an isolated emulator/device pane and let an agent execute a bounded test with visible actions and evidence; detect unavailable Android/iOS hosts, do not simulate a pass.
- [ ] Open a desktop application in an isolated test session, scope input to its window, collect assertion and screenshot evidence, and let the user stop immediately. Never take over the user's active desktop.

## Inherited product commitments

- [ ] Versioned Cockpit artifacts, safe HTML preview and export; optional Grill Me skill; affordable file navigation, history compaction, and approval-based promotion of repeated work to skills. See each capability through the same real-task comparison before claiming superiority over omp.
  - [x] `/grill-me` manual workflow and project overrides. Engine tests verified explicit activation without a discovery call or inclusion in the ordinary catalog. The real `qwen3:4b` interview did not deliver a question within 160 seconds; model quality/latency acceptance remains open.

## Resume

Completed slices include native helper scheduling, graph and scoped tools; read-only Git/GitHub inspection; a private notebook and scoped memory; manual workflows; quota visibility; named-zone work slots and weekly pacing guards. The two matched evidence-only helper tasks show a token reduction, not full-project savings. Fork parity, reset-aligned dispatch and the other unchecked items remain open. The running installation has not been switched to this branch.
