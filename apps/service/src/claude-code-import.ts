/**
 * Reads what Claude Code keeps on this computer (ADR 0029): its sessions (`~/.claude/projects/<folder>/
 * <session>.jsonl`) and the memory files its agent wrote (`~/.claude/projects/<folder>/memory/*.md`).
 * Nothing is uploaded: the service reads its own user's folder. Claude Code publishes no schema for these
 * files, so every field is optional and anything unknown is skipped. Read-only: `chat-imports.ts` stores
 * what this returns.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { MemoryKind, RunEvent } from "@vidar/protocol";
import type { ImportedConversation, ImportedMessage } from "./claude-export.ts";

/** A Claude Code session as a conversation, with the folder it worked in. */
export interface ImportedSession extends ImportedConversation {
  /** The folder Claude Code worked in, when the transcript names it. */
  cwd?: string;
  /** Its folder under `projects`, named after the path it worked in. */
  folder?: string;
  toolCalls: number;
}

/** One memory file of Claude Code's agent, as a memory card. */
export interface ImportedMemory {
  /** `<folder>/<file>` under `projects`, stable across reads. */
  externalId: string;
  title: string;
  text: string;
  kind?: MemoryKind;
  tags: string[];
  /** The file's last change. */
  updatedAt: string;
  /** Its project's folder under `projects`, and the path that project works in when a session names it. */
  folder: string;
  cwd?: string;
}

export interface ClaudeCodeData {
  sessions: ImportedSession[];
  memories: ImportedMemory[];
  /** Sessions without a message, left out. */
  empty: number;
  problems: string[];
}

const TOOL_OUTPUT_CHARS = 4_000;
/** A long string in a tool call's input (a whole file written, say) is cut to this. */
const TOOL_INPUT_CHARS = 2_000;
const TITLE_CHARS = 120;
const PROBLEMS_KEPT = 20;
/** Claude Code's own index of the memory folder: the cards are the other files. */
const MEMORY_INDEX = "MEMORY.md";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function time(value: unknown): string | undefined {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

/** What Claude Code adds to a prompt for the model, not what the person typed. */
const INJECTED =
  /<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|user-prompt-submit-hook)>[\s\S]*?<\/\1>/g;

/** A prompt as the person typed it: injected blocks out, a slash command as `/name args`. */
export function promptText(raw: string): string {
  const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(raw)?.[1]?.trim();
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(raw)?.[1]?.trim() ?? "";
    return `${command.startsWith("/") ? command : `/${command}`}${args ? ` ${args}` : ""}`;
  }
  return raw
    .replace(INJECTED, "")
    .replace(/<command-message>[\s\S]*?<\/command-message>/g, "")
    .trim();
}

/** A tool call's input with long strings cut, so a written file does not fill the chat. */
function clipped(value: unknown, depth = 0): unknown {
  if (typeof value === "string")
    return value.length > TOOL_INPUT_CHARS ? `${value.slice(0, TOOL_INPUT_CHARS)}…` : value;
  if (depth > 4) return value;
  if (Array.isArray(value)) return value.map((item) => clipped(item, depth + 1));
  if (isObject(value))
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clipped(item, depth + 1)]));
  return value;
}

function resultText(content: unknown): string {
  const text =
    typeof content === "string"
      ? content
      : list(content)
          .map((part) =>
            isObject(part) ? (part.type === "text" ? str(part.text) : `[${str(part.type) || "part"}]`) : "",
          )
          .filter(Boolean)
          .join("\n");
  return text.length > TOOL_OUTPUT_CHARS ? `${text.slice(0, TOOL_OUTPUT_CHARS)}…` : text;
}

const titleOf = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1)}…` : line;
};

/**
 * The entries of the branch Claude Code shows: from the newest user or assistant entry back along
 * `parentUuid` (or `logicalParentUuid` across a compaction, so the turns before it stay). Transcripts
 * without uuids keep their file order.
 */
function shownBranch(entries: Json[]): Json[] {
  const byUuid = new Map<string, Json>();
  for (const entry of entries) if (str(entry.uuid)) byUuid.set(str(entry.uuid), entry);
  const leaf = entries.findLast(
    (entry) => (entry.type === "user" || entry.type === "assistant") && entry.isSidechain !== true,
  );
  if (!leaf || !str(leaf.uuid)) return entries;
  const chain: Json[] = [];
  const seen = new Set<string>();
  let at: Json | undefined = leaf;
  while (at && !seen.has(str(at.uuid))) {
    seen.add(str(at.uuid));
    chain.push(at);
    const parent: string = str(at.parentUuid) || str(at.logicalParentUuid);
    at = parent ? byUuid.get(parent) : undefined;
  }
  return chain.reverse();
}

/**
 * Throwaway work, kept out of the imports and of memory (ADR 0047): a session in the temp folder (Claude
 * Code's scratchpads, smoke tests), in a scratch, smoke or spike folder, in Vidar's talk test, or in a
 * worktree (`.claude-worktrees`, `.claude/worktrees`), whose repository's own sessions say what lasts.
 * `folder` is its folder under `projects`; `tempDir` the temp folder, undefined when nothing counts as temp
 * (a home inside it, as in a throwaway setup).
 */
export function isScratch(folder: string, cwd: string | undefined, tempDir: string | undefined): boolean {
  const flat = (path: string) => path.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();
  const names = [folder.toLowerCase(), ...(cwd ? [flat(cwd)] : [])];
  const throwaway = /(?:^|-)(?:scratch|smoke|spike|vidar-talk-test)|-claude-worktrees(?:-|$)/;
  if (names.some((name) => throwaway.test(name))) return true;
  if (tempDir === undefined) return false;
  const temp = flat(tempDir).replace(/-+$/, "");
  return names.some((name) => name === temp || name.startsWith(`${temp}-`));
}

/** One session file as a conversation; undefined when it holds no message. */
export function readSession(externalId: string, text: string, folder?: string): ImportedSession | undefined {
  const entries: Json[] = [];
  let title = "";
  let cwd: string | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(entry)) continue;
    // The newest name wins: a title the person gave, else Claude Code's own.
    if (entry.type === "custom-title" && str(entry.customTitle).trim()) title = str(entry.customTitle);
    else if (entry.type === "summary" && str(entry.summary).trim() && !title) title = str(entry.summary);
    if (str(entry.cwd)) cwd = str(entry.cwd);
    if (entry.type === "relocated" && str(entry.relocatedCwd)) cwd = str(entry.relocatedCwd);
    entries.push(entry);
  }

  const session: ImportedSession = {
    externalId,
    title: "",
    createdAt: "",
    updatedAt: "",
    messages: [],
    artifacts: 0,
    attachments: 0,
    missingFiles: 0,
    toolCalls: 0,
    ...(cwd ? { cwd } : {}),
    ...(folder ? { folder } : {}),
  };
  const push = (message: ImportedMessage) => session.messages.push(message);
  const event = (at: string, e: RunEvent) => push({ at, role: "event", text: "", event: e });
  let firstPrompt = "";

  for (const entry of shownBranch(entries)) {
    if (entry.isSidechain === true || entry.isMeta === true || entry.isCompactSummary === true) continue;
    const at = time(entry.timestamp);
    const message = entry.message;
    if (!at || !isObject(message)) continue;
    if (entry.type === "user") {
      const content = message.content;
      if (typeof content === "string") {
        const said = promptText(content);
        if (said) {
          push({ at, role: "user", text: said });
          if (!said.startsWith("/")) firstPrompt ||= said;
        }
        continue;
      }
      const texts: string[] = [];
      let images = 0;
      for (const block of list(content)) {
        if (!isObject(block)) continue;
        if (block.type === "text") {
          const said = promptText(str(block.text));
          if (said) texts.push(said);
        } else if (block.type === "image") {
          images++;
        } else if (block.type === "tool_result" && str(block.tool_use_id)) {
          event(at, {
            kind: "tool_result",
            callId: str(block.tool_use_id),
            ok: block.is_error !== true,
            output: resultText(block.content),
          });
        }
      }
      if (texts.length) {
        const said = texts.join("\n\n");
        push({ at, role: "user", text: said });
        firstPrompt ||= said;
      }
      if (images) {
        session.missingFiles += images;
        push({
          at,
          role: "note",
          text: `${images === 1 ? "An image" : `${images} images`} pasted in Claude Code, not brought in.`,
        });
      }
    } else if (entry.type === "assistant") {
      for (const block of list(message.content)) {
        if (!isObject(block)) continue;
        if (block.type === "text" && str(block.text).trim()) {
          // One message per block, as Claude Code writes them: rows never change once written, so a session
          // followed live only ever gains rows at its end.
          push({ at, role: "assistant", text: str(block.text).trim() });
        } else if (block.type === "thinking" && str(block.thinking).trim()) {
          event(at, { kind: "thinking", text: str(block.thinking).trim() });
        } else if (block.type === "tool_use" && str(block.id)) {
          session.toolCalls++;
          const input = clipped(isObject(block.input) ? block.input : {});
          event(at, { kind: "tool_call", callId: str(block.id), name: str(block.name) || "tool", input });
        }
      }
    }
  }

  const said = session.messages.filter((m) => m.role === "user" || m.role === "assistant");
  if (said.length === 0) return undefined;
  // A name of a character or two ("1") says less than the first prompt.
  session.title =
    (title.trim().length > 2 ? titleOf(title) : "") ||
    titleOf(firstPrompt) ||
    titleOf(title) ||
    "Claude Code session";
  session.createdAt = session.messages[0]?.at ?? "";
  session.updatedAt = session.messages.at(-1)?.at ?? session.createdAt;
  return session;
}

/** A YAML scalar as text: a double-quoted one with its escapes read, a single-quoted one with '' as '. */
function unquote(value: string): string {
  if (/^".*"$/.test(value)) return value.slice(1, -1).replace(/\\(["\\])/g, "$1");
  if (/^'.*'$/.test(value)) return value.slice(1, -1).replace(/''/g, "'");
  return value;
}

/** A memory file's YAML front matter (flat keys and one level of `metadata:`) and its body. */
export function frontMatter(text: string): { fields: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return { fields: {}, body: text.trim() };
  const fields: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const field = /^\s*([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (field?.[1] && field[2] !== undefined && field[2] !== "") fields[field[1]] = unquote(field[2].trim());
  }
  return { fields, body: (match[2] ?? "").trim() };
}

/** Claude Code's memory types in Vidar's kinds: guidance on how to work is a preference, kept in view. */
const KINDS: Record<string, MemoryKind> = {
  user: "fact",
  feedback: "preference",
  project: "project",
  reference: "fact",
};

/** A tag for a project from its folder: its last part, lower case. */
export const folderTag = (folder: string): string =>
  basename(folder.replace(/[\\/]+$/, ""))
    .toLocaleLowerCase("en")
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/^-+|-+$/g, "");

/** One memory file as a card; undefined when it holds nothing. */
export function readMemory(
  externalId: string,
  text: string,
  updatedAt: string,
  project: string | undefined,
): ImportedMemory | undefined {
  const { fields, body } = frontMatter(text);
  const description = fields.description ?? "";
  const content = body || description;
  if (!content.trim()) return undefined;
  const kind = KINDS[fields.type ?? ""];
  const tag = project ? folderTag(project) : "";
  return {
    externalId,
    title: titleOf(description || fields.name?.replace(/[-_]+/g, " ") || content),
    text: content,
    ...(kind ? { kind } : {}),
    tags: ["claude-code", ...(tag ? [tag] : [])],
    updatedAt,
    folder: externalId.split("/", 1)[0] ?? "",
    ...(project ? { cwd: project } : {}),
  };
}

/**
 * Everything under `root` (Claude Code's folder, `~/.claude`): top-level sessions of every project folder
 * (subagents' sessions in their subfolders are left out, their parent's calls cover them) and the memory
 * files beside them. A missing folder reads as empty.
 */
export function readClaudeCode(root: string): ClaudeCodeData {
  const data: ClaudeCodeData = { sessions: [], memories: [], empty: 0, problems: [] };
  const problem = (text: string) => {
    if (data.problems.length < PROBLEMS_KEPT) data.problems.push(text);
  };
  const projects = join(root, "projects");
  if (!existsSync(projects)) return data;
  for (const folder of readdirSync(projects)) {
    const dir = join(projects, folder);
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    const cwds: string[] = [];
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".jsonl")) continue;
      try {
        const session = readSession(
          file.slice(0, -".jsonl".length),
          readFileSync(join(dir, file), "utf8"),
          folder,
        );
        if (!session) data.empty++;
        else {
          data.sessions.push(session);
          if (session.cwd) cwds.push(session.cwd);
        }
      } catch (error) {
        problem(`${folder}/${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // Claude Code names the folder after the project's path; a session in a worktree below it says less.
    const cwd = cwds.find((path) => path.replace(/[^A-Za-z0-9]/g, "-") === folder) ?? cwds[0];
    const memoryDir = join(dir, "memory");
    if (!statSync(memoryDir, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const file of readdirSync(memoryDir)) {
      if (!file.endsWith(".md") || file === MEMORY_INDEX) continue;
      try {
        const path = join(memoryDir, file);
        const memory = readMemory(
          `${folder}/${file}`,
          readFileSync(path, "utf8"),
          statSync(path).mtime.toISOString(),
          cwd,
        );
        if (memory) data.memories.push(memory);
      } catch (error) {
        problem(`${folder}/memory/${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  data.sessions.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return data;
}
