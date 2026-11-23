# How do two computers' agents consult each other?

A chat's agent can ask the agent on another joined computer one question about one of that computer's project folders. The other agent reads that folder and answers. Machines (ADR 0016) already link a main computer and its workers over one WebSocket. Consultations use the same link in both directions.

## What crosses

The agent calls `consult_peer` with a peer, a folder and a question (`packages/harness/src/consult.ts`). The tool requires approval, so the user sees the exact question and the destination before anything is sent. Only the question is sent, never the chat. The tool description tells the model to include only the context the question needs. The service then sends one `consult` frame (`ConsultAsk` in `packages/protocol/src/machines.ts`) containing:

- a random `consultId`, which is the correlation id;
- the folder;
- the question, at most 2,000 characters;
- the asking chat's model;
- a deadline, at most five minutes (a 4B local model on a CPU needed almost four minutes for a one-file answer).

The answer returns in one `consult_reply` with the same id. It is at most 4,000 characters, and errors are at most 500.

## Who may consult what

- Only the owner's chats get the `peer_list` and `consult_peer` tools. Members' chats do not.
- The main computer's owner chooses which of the main computer's projects each worker may consult (`machine_consult_set`, Team → Machines). This can be done only on that computer. The worker learns the list from a `consultable` frame after every change and every reconnect. The answering side checks the folder again against the current projects for every question, so a removed project or cleared tick stops the next question even if the worker's list is stale.
- The main computer may consult any project the worker offers. It can already run work there, including writes, so read-only questions add no new reach.

## How an answer is made

`Consultations.receive` (`apps/service/src/consultations.ts`) starts `answerConsultation` (`packages/harness/src/consultation.ts`). This is the normal agent loop in `consult` mode:

- It has `read`, `glob`, `grep` and `ast_grep` only. It has no shell, web, edits, helpers or consult tools.
- File tools refuse paths outside the folder.
- It may make up to 12 model calls.
- Its system prompt tells it not to include secrets or personal data in the answer.

Because the answering session has no consult tool, a consultation cannot start another one, so cycles and fan-out are impossible by construction.

The calls run on the answering computer's accounts through its metered `Llm`, under the session id `consult:<id>`. Its ledger records them as `consult`, charged to the owner, and its budgets apply.

## Ending early

- **Deadline:** both ends run the deadline. When it expires, the asker sends `consult_cancel` and rejects the call. The answerer aborts its session and replies with an error, which the asker ignores.
- **Stopping the chat:** this aborts the tool's signal, and the same cancel follows.
- **Link drops:** if the link drops (offline, removed, replaced), `drop()` fails every question in flight on that link and stops every session answering for it.
- **Load limit:** one computer can have at most two of its questions answered at the same time; further questions are refused.
- **Wrong link:** a reply or cancel counts only on the link its question used. Another linked computer cannot answer a question it was not asked.

## Not covered

Runs started with the `cockpit` engine do not get the consult tools; only chats do. The other engines (Claude Code, omp) are separate programs and cannot use them.
