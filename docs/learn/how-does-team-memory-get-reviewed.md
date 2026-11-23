# How does a memory become team memory?

Only when its author offers one exact revision and the owner approves it. Nothing moves from private memory to the team pool automatically.

## Proposing

On the Memory page, **Offer to team…** sends `pool_propose` with the memory's id and revision. `apps/service/src/pool.ts` reads that row from `memory_items`. The row must belong to the sender, still be at that revision and not be expired. The pool stores a copy of the title, text and source, together with the author's id and name and the origin `(memoryId, revision)`. Editing or forgetting the private memory later changes nothing in the pool. A newer revision has to be offered again. `UNIQUE (origin_id, origin_revision)` stops the same revision being offered twice. A project-scoped item can be offered only to a project room the author belongs to (`room_members`). Viewers cannot propose.

## Review and visibility

A new item is `pending`. Only its author and the owner see it. `pool_review` is owner-only (`apps/service/src/team.ts`). It can change only a pending item, to `approved` or `rejected`, recording the reviewer, the time and an optional note.

The `list` query shows the owner every item. Others see:

- approved team-wide items;
- approved items of project rooms they belong to;
- their own proposals.

`/recall` (`apps/service/src/memory-recall.ts`) adds approved items only, after the asker's own memories, and labels each one `Team pool, by <author>, approved: <source>`. Like private recall, it works only in your own chat with forwarding off.

## Deletion and audit

The author or the owner can delete an item. `pool_audit` records every proposal, approval, rejection and deletion with the actor and time. The proposal entry also stores the chosen scope, and review entries store the reviewer's note. The audit keeps no item text, so deleting an item removes its content. Removing a project writes a `deleted · project removed` entry for each of its items before the foreign key cascade removes them. Only the owner sees the audit trail.

Clients refresh when `team.poolRevision` changes. It is a counter that carries no content; the items themselves come back only through `pool_list`, filtered for whoever asks.
