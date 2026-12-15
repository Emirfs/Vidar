# How does the agent remember things between chats?

A chat or a run starts with an empty conversation: the model knows nothing about you except what the
system prompt and your message say. To carry facts from one session to the next ("the user's projects use
Bun", "commit messages are in English"), Vidar keeps a **memory**: one set of **cards** per user, stored by
the service in `memory_items` and shared by every chat and run of that user (ADR 0028).

## 1. How cards get written

Three writers, one store (`Memories`, `apps/service/src/memory.ts`):

- **The agent**, with its `memory` tool's `retain` (`packages/harness/src/memory.ts`). A card has a title,
  one or two sentences, a kind (fact, decision, preference, lesson, project, task, log), tags, and may be
  `pinned` or `replaces` an older card.
- **Distillation** (`apps/service/src/distill.ts`). Ten minutes after a chat, a Vidar run or a Claude Code
  session goes quiet, one model call reads what was said since the last distillation (user and assistant
  text, in parts of 40 000 characters, oldest first), every card of the project it worked in and the 60
  newest other cards, and writes at most eight cards, one of them a short log of the session. A card belongs
  to that project unless the model marks it general (ADR 0047). A mark remembers where it stopped, so nothing
  is read twice.
- **You**, on the memory page, or by importing Claude Code's memory files.

Every writer goes through the same rules: a card nearly the same as one already kept (90 % of its words)
updates that one instead of adding a copy; a card that looks like a password, token or key is refused
(`looksSecret`); every change is logged (`memory_changes`), so it can be undone.

## 2. How cards are found

The agent searches in steps, each cheaper than reading everything:

1. `recall` lists matching cards by title (optionally only a kind, a tag, or cards changed since a date).
   Words are compared folded: lowercase, accents dropped, Turkish ı and İ like i (`fold`), so "IŞIK" finds
   "ışık". A word's first four letters also find its longer forms ("proje" finds "projeyi"). A card scores
   one point per query word in its title and text and two per word in its tags; ties go to the card used
   most, then the newest. Designs and imported Claude chats join an unfiltered recall.
2. `get` reads the chosen cards whole with their source, and counts a use.
3. The source (`chat:<id>`, `run:<id>`) can be read with the agent's other tools.

The memory page and `/recall` search the same way (`Memories.search`).

## 3. What every new conversation knows at once

The **fixed block**: pinned cards first, then preferences, within 2 000 characters (cards past that are
named by title). Only general cards and those of the conversation's own project count, so one repository's
rules stay out of another's chats. It goes into the first message of a new conversation, again after
**Clear context**, and again inside a compaction's summary message, so it is never summarised away.

## 4. Who gets which memory

`server.ts` gives each agent its owner's memory: `extras(row)` for chats, `runExtras` for Vidar runs.
Helpers and consultations have none. Memory is personal; the team sees a card only after it is offered to
the team pool and approved. The access asks for the session's owner on every call, so a chat handed to the
owner when its member leaves writes into the owner's memory.

## 5. Your side: the Memory page

Every card in use with its kind, where it came from (Claude Code, Vidar or by hand, also a filter), pinned
and distilled marks (the **List**; the **Graph** shows the replaced
ones too), and under the list a timeline of recent changes with **Undo** (`MemoryChanges.tsx`). Settings ›
Agent › Behaviour › Agent memory only counts the cards and links to both. Deleting or undoing a card that had replaced another brings the older one back. Clearing deletes
every card, the memory page's ones too, since it is one store.
