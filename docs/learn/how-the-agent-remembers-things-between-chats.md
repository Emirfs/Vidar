# How does the agent remember things between chats?

A chat or a run starts with an empty conversation: the model knows nothing about you except what the
system prompt and your message say. To carry facts from one session to the next ("the user's projects use
Bun", "commit messages are in English"), cockpit's agent has a **memory**: a short list of facts it chose
to keep, stored by the service, one list per user.

## 1. The agent's side: one `memory` tool

`memoryTool` (`packages/harness/src/memory.ts`) gives the model one tool with four actions:

| Action | What it does | Tier |
| --- | --- | --- |
| `recall` | finds the facts that match a query (or the newest when the query is empty) | read |
| `retain` | stores one fact with a few tags | write |
| `forget` | deletes one fact by its id | write |
| `reflect` | lists everything, with ids, and asks the model to merge duplicates | read |

The tier is set per call (`PreparedCall.tier`), so the approval mode treats it like any other tool: in
"Always ask" the agent may look things up freely but asks before it stores or deletes a fact. The tool
refuses a doomed call before anyone is asked: an empty or too long text (over 2,000 characters), more
than 8 tags, or an id that does not exist. Its description tells the model what belongs in memory:
durable facts about you, your projects, preferences and decisions, not the state of the current task, and
never passwords, tokens or other secrets.

The tool talks to a `MemoryAccess` (`packages/harness/src/turn.ts`), not to a database. The harness does
not know where memories live; the service decides that and hands each agent its owner's access.

## 2. The service's side: a list per user

`Memories` (`apps/service/src/memory.ts`) keeps each user's list in the `ui_state` table under
`memories:<userId>`, newest change first, and in memory after the first read. Three rules keep it useful:

- **No duplicates.** A fact is compared to the ones kept by its words: lowercased, split on anything that
  is not a letter or digit, with a light plural fold ("projects" = "project"). If at least 90% of the words
  of both facts are shared (Jaccard similarity), the new text replaces the old one, the tags are merged,
  and the fact keeps its id. Rewording a fact therefore updates it instead of adding a second copy.
- **Ranked recall.** For a query, every fact scores one point per query word in its text and two per
  query word that is one of its tags. Facts with no points are left out; equal scores go newest first.
- **A cap.** At most 500 facts per user. Past that, the fact changed longest ago is dropped. Recalling a
  fact does not refresh it; retaining it again does.

Every change saves the list and publishes the workspace state, which carries the caller's newest 200
memories (`WorkspaceState.memories`): all 500 at up to 2,000 characters each would make every state frame
about a megabyte. The tool's recall still searches the full list.

## 3. Who gets which memory

`server.ts` gives each agent its owner's memory through the same extras that give the owner's agent the
Jira and device tools: `extras(row)` for chats, `runExtras` for cockpit runs. Ana's chats get Ana's
memory; the owner's runs get the owner's. Memory is personal: nobody's agent reads anyone else's list.

The access does not hold a user id. `Memories.accessFor` takes a function that asks for the session's
owner on every call (`chats.ownerOf(chatId)`, `runs.ownerOf(runId)`). When Ana leaves the team, her live
chats and runs are handed over to the owner and her list is deleted; an agent still running in one of
them then remembers into the owner's list instead of writing Ana's deleted one back.

## 4. Your side: Settings › Workspace › Agent memory

`MemorySettings.tsx` lists your memories with their tags and when they were stored or last updated. You
can delete one (`memory_delete`) or clear them all after a confirm (`memory_clear`). Both requests act on
the caller's own list only, so a member cannot touch another user's facts even with their id; a viewer can
read the list but not change it (`team.ts`). Removing someone from the team deletes their memories.
