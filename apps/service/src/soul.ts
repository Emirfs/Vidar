/**
 * The tester's soul (ADR 0042 §2): `soul.md` in a bot's folder says who the bot stands in for: how the owner
 * works and talks, what they do in Vidar day to day, which devices they use, what bothers them and what
 * "done" means to them. A draft (`soul.draft.md`) is written by one model call from the owner's own history;
 * the owner edits it and approves it, which makes it `soul.md`. It never leaves the owner's computer.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Llm } from "@vidar/llm";
import { looksSecret } from "./memory.ts";

export const SOUL_FILE = "soul.md";
export const SOUL_DRAFT_FILE = "soul.draft.md";

/** The soul a bot's folder holds: approved, and a draft waiting for the owner. */
export function readSoul(folder: string): { text?: string; draft?: string } {
  const read = (name: string) => {
    const path = join(folder, name);
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  };
  const text = read(SOUL_FILE);
  const draft = read(SOUL_DRAFT_FILE);
  return { ...(text ? { text } : {}), ...(draft ? { draft } : {}) };
}

/** Saves the owner's version: approved it becomes `soul.md` and the draft goes; else it stays a draft. */
export function writeSoul(folder: string, text: string, approve: boolean): void {
  if (approve) {
    writeFileSync(join(folder, SOUL_FILE), text);
    rmSync(join(folder, SOUL_DRAFT_FILE), { force: true });
  } else writeFileSync(join(folder, SOUL_DRAFT_FILE), text);
}

/** What the draft is made from, newest first in each list. */
export interface SoulSources {
  /** The owner's prompts in Claude Code sessions imported into Vidar (ADR 0029). */
  claudeCode: string[];
  /** The owner's own messages in Vidar's chats (bots' chats left out). */
  chats: string[];
  /** Memory cards of the owner's preferences and lessons. */
  memories: string[];
  /** What the owner taught the bots. */
  lessons: string[];
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?:\+?\d[\d ()-]{8,}\d)/g;
const ITEM_CHARS = 600;
const SECTION_CHARS = { claudeCode: 24_000, chats: 12_000, memories: 6_000, lessons: 4_000 } as const;

/** One line of history as it may go to the model: secrets dropped, addresses and numbers blanked, clipped. */
export function cleanLine(text: string): string | undefined {
  const trimmed = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  if (!trimmed || looksSecret(trimmed)) return undefined;
  const blanked = trimmed.replace(EMAIL, "[email]").replace(PHONE, "[number]");
  return blanked.length <= ITEM_CHARS ? blanked : `${blanked.slice(0, ITEM_CHARS)}…`;
}

function section(title: string, items: readonly string[], budget: number): string {
  const lines: string[] = [];
  let used = 0;
  for (const item of items) {
    const line = cleanLine(item);
    if (line === undefined) continue;
    if (used + line.length > budget) break;
    lines.push(`- ${line.replace(/\s*\n\s*/g, " / ")}`);
    used += line.length;
  }
  return [`## ${title} (${lines.length})`, lines.length > 0 ? lines.join("\n") : "(none)"].join("\n");
}

/** The model's one user message. */
export function soulBrief(sources: SoulSources): string {
  return [
    section("The owner's prompts in Claude Code", sources.claudeCode, SECTION_CHARS.claudeCode),
    section("The owner's messages in Vidar's chats", sources.chats, SECTION_CHARS.chats),
    section(
      "What the owner's memory keeps about how they like things",
      sources.memories,
      SECTION_CHARS.memories,
    ),
    section("What the owner taught their bots", sources.lessons, SECTION_CHARS.lessons),
  ].join("\n\n");
}

export const SOUL_SYSTEM_PROMPT = `You write soul.md for a tester bot that will use the Vidar app the way its owner does and point out what should change in it. You read the owner's own words: their requests to coding agents, their chat messages, what their memory keeps about their preferences, and what they taught their bots. From them you describe the owner so the bot can stand in for them.

Write Markdown with exactly these sections, in this order:

# Who I stand in for
## How the owner works and talks
(language, tone, how long their messages are, how they give feedback, what they ask for most)
## What the owner does in Vidar day to day
(numbered journeys, each one line a bot can walk in the app: where it starts, what is done, what the owner expects to see; desktop and phone)
## Devices and widths
(which screens the owner uses: the desktop window, the phone, and how)
## What bothers the owner
(concrete things that annoyed them, each with a short example in their own words where there is one)
## What "done" means to the owner

Rules:
- Only what the words show. Write "not seen yet" rather than invent.
- Write in the language the owner writes in.
- No names of other people, no customers, addresses, phone numbers, e-mail addresses, keys or passwords.
- At most about 900 words.`;

/** One model call that writes the draft from the owner's history. Throws with the reason. */
export async function draftSoul(
  llm: Llm,
  model: string,
  accountId: string | undefined,
  sources: SoulSources,
): Promise<string> {
  const total =
    sources.claudeCode.length + sources.chats.length + sources.memories.length + sources.lessons.length;
  if (total === 0)
    throw new Error(
      "There is no history to draft from yet: import Claude Code sessions or chat in Vidar first.",
    );
  const message = await llm
    .call({
      model,
      ...(accountId ? { accountId } : {}),
      sessionId: "soul-draft",
      signal: AbortSignal.timeout(5 * 60_000),
      context: {
        // One draft: a cache entry would be written and never read.
        cacheLifetime: "none",
        systemPrompt: SOUL_SYSTEM_PROMPT,
        messages: [{ role: "user", content: soulBrief(sources), timestamp: Date.now() }],
      },
    })
    .result();
  if (message.stopReason === "error") throw new Error(message.errorMessage ?? "The model call failed.");
  const text = message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
  if (!text) throw new Error("The model wrote nothing.");
  // What the model writes is checked like what it read: no secret leaves through the draft.
  return text.replace(EMAIL, "[email]").replace(PHONE, "[number]");
}
