# cockpit

A personal workspace where one person directs AI agents, automations and chats from a single place.

## Work

**Workspace**:
The top-level container that owns projects, tasks and members. There is one per user in v1.
_Avoid_: org, team, account

**Project**:
A working directory, usually a git repository, that runs execute in.
_Avoid_: repo, folder

**Task**:
A unit of work the user wants done. It has zero or more runs.
_Avoid_: issue, ticket, card, job

**Autopilot**:
A task that starts by itself, on a schedule or when a trigger fires.
_Avoid_: cron job, automation, scheduled job

**Inbox**:
The list of things waiting for the user: approvals, finished runs, budget alerts.
_Avoid_: notifications, feed

## Agents

**Engine**:
A pluggable agent implementation that executes runs: Claude Code, omp, or the project's own harness.
_Avoid_: runtime, backend, agent (when the implementation is meant)

**Run**:
One execution of an engine on a prompt in a project, from start to finish. Its events and usage belong to it.
_Avoid_: session, job, execution

**Approval**:
A run's request for the user to allow an action before the run continues.
_Avoid_: permission prompt, confirmation

**Raw drawer**:
The opt-in panel that shows a run's raw process or terminal output.
_Avoid_: terminal, console

## Spend

**Provider**:
The company or service that serves a model: Anthropic, OpenAI, a local server.
_Avoid_: vendor

**Ledger**:
The append-only record of token usage, by model, engine, project, task and day.
_Avoid_: usage log, stats

**Budget**:
A spending limit with a scope (day, project or engine) and an action to take when the limit is reached: alert, wait or fall back.
_Avoid_: quota, limit, cap

**Fallback chain**:
The ordered list of models a run switches to when a budget or a provider limit stops its current model.
_Avoid_: backup model, failover

## Channels

**Gateway**:
A connection between the service and a messaging platform, such as Telegram or WhatsApp.
_Avoid_: bot, bridge, integration
