# How does an agent hand a task to another computer?

A chat's agent can hand a piece of work to another joined computer and follow it there. Consultations (`how-do-two-computers-consult.md`) only ask a question and read; a handed-over task changes files, so it is a separate permission and a separate set of tools. It uses the same machine link (ADR 0016) in both directions.

## The tools

The owner's chats get these in the `peers` group (`packages/harness/src/consult.ts`):

- `peer_list` shows each computer twice over: the folders it lets this one **consult**, and whether it takes **tasks** (where, with which engines and which models). An empty consult list says nothing about tasks.
- `peer_task_start` takes a computer (by name or id), a folder, an engine, a model, a title and a prompt, and optionally an approval mode and a thinking level. It needs approval in every mode but yolo. The approval shows the target, folder, engine, model and approval mode.
- `peer_task_status`, `peer_task_send` and `peer_task_stop` take the task id that `peer_task_start` returned.

## Checked before anything starts

`checkPeerTask` checks the request against what the **target** computer offers, not this one. Workers send their engines and models (`MachineInfo.models`) with every heartbeat. The main computer sends its own models in the `taskable` frame.

- `vidar` (Vidar's own agent) needs a model. A short name like `claude-opus-5-5` is resolved only when exactly one of the target's models has it (`anthropic/claude-opus-5-5`). An ambiguous or unknown name is refused with the target's list.
- `claude` is Claude Code, the CLI. It takes its own model names (`opus`, `sonnet`) or none. A `provider/model` reference is refused with a hint to use `vidar`, so "Claude Code" and "a Claude model on Vidar's engine" are never confused.
- A thinking level only works with `vidar`, and only when the model has that level.
- The approval mode is capped at the asking turn's (`cappedApprovals`): an always-ask chat cannot start a yolo task. The default is always-ask, so the run's approvals and questions wait for the user.

The executing side runs the same check again (`PeerTaskService`), so a stale list on the asking side cannot start a run with a wrong model.

## Both directions

Every handed-over task is a normal task on the main computer's board, with `Task.origin` (asking computer, worker id when a worker asked, asking agent):

- **Main → worker:** `startOnWorker` saves a task with the worker's `machineId` and starts it. The run is forwarded like any run on that machine. Its approval mode and thinking go along in `run_start.controls`, and the worker stores them under the run's id (`RunControls.pin` with a given id). A joined worker already runs this computer's work in any of its folders, so no extra permission is needed.
- **Worker → main:** the worker's agent sends a `peer_task` frame (start, status, send or stop). The main computer accepts a start only in a project the owner ticked under "Projects it may start tasks in" (`machine_task_set`, stored in `workers.task_projects`). It answers with `peer_task_result`. Each time the run's status changes it sends `peer_task_update`, so the worker's Team page lists the tasks it handed over.

A task id is followed only by the side that asked: the main computer's agents reach tasks whose origin is local, and a worker reaches only tasks that it asked for itself. Any other id is refused.

## Never twice

Calling start again for the same task while its run is still working (same asking agent, target, folder and prompt) returns the running task, marked as existing. It does not start a second run. The board's own rule (no second run next to a busy one) still applies.

## Where people see it

- Board cards and the task page show "From A (agent) → B" next to the engine, model and folder.
- Team → Machines has a separate tick list for tasks, apart from consultation, and shows how many models each worker offers.
- On a worker, Team → This computer as a second PC lists the tasks it handed to the main computer, with their status, engine, model, approval mode and what they wait for.
- New run and the task dialog list a worker's own models and refuse a Claude Code `provider/model`.

The phone shows the same pages.

## Not covered

Bots' chats and runs with the `vidar` engine do not get the peer tools; only the owner's chats do. A worker cannot open tasks on another worker: only the main computer links them.
