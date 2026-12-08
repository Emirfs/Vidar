# What is the tester's soul?

The tester bot should notice what bothers **you**, not what bothers some average user. So it works from a
file that describes you: `soul.md`, in the tester's folder under Vidar's data folder. It is never in a
repository, never exported and never sent to another computer (ADR 0042 §2).

## Where the draft comes from

On the tester's page, **Soul › Draft from my history** sends `soul_draft`. The service gathers your own
words (`soulSources` in `apps/service/src/server.ts`):

- your messages in imported Claude Code sessions;
- your messages in Vidar's own chats (not the bots' chats);
- memory cards of kind `preference` and `lesson`;
- what you taught the bots.

`cleanLine` in `apps/service/src/soul.ts` cleans every line before it goes anywhere:

- lines that look like a secret (`looksSecret`) are dropped;
- e-mail addresses and phone numbers are blanked;
- `<system-reminder>` blocks, which are the tool's words and not yours, are stripped.

`draftSoul` then makes one call to the tester's model with `SOUL_SYSTEM_PROMPT`, which asks for fixed
sections: who you are, how you work and talk, what you do in Vidar day to day (the **journeys**), which
devices and widths you use, what bothers you, and what "done" means to you.

## You approve it

The draft shows in the Soul tab. Edit it there, then **Save as draft** or **Approve** (`soul_save`). Until a
soul is approved, turning the tester on is refused: "Approve the tester's soul.md before turning it on."
You can edit it and approve again at any time.

## How the bot uses it

Every turn of the tester puts the approved soul in its prompt before its job (`context()` in `bots.ts`).
When you reject a finding as "not a problem", that becomes a lesson for the tester too, so its idea of you
keeps getting closer.
