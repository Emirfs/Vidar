/**
 * Reads the claude.ai data export (ADR 0025): the zip from Settings › Privacy › Export data, with
 * `conversations.json` and `projects.json` at its root. Anthropic publishes no schema, so every field is
 * optional here and anything unknown is skipped, never guessed. `users.json` (name, e-mail, phone) is never
 * read. Pure: bytes in, cockpit-shaped conversations out; `chat-imports.ts` stores them.
 */
import { openArchive } from "@cockpit/harness";
import { ARTIFACT_CHARS, type ArtifactType, type RunEvent } from "@cockpit/protocol";

/** A message of an imported conversation, shaped like a stored chat row. */
export interface ImportedMessage {
  at: string;
  role: "user" | "assistant" | "event" | "note";
  text: string;
  event?: RunEvent;
}

export interface ImportedConversation {
  /** Claude's conversation uuid. */
  externalId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ImportedMessage[];
  artifacts: number;
  attachments: number;
  missingFiles: number;
}

export interface ImportedProject {
  externalId: string;
  name: string;
  description: string;
  /** The project's custom instructions. */
  instructions: string;
  docs: { name: string; content: string }[];
  updatedAt: string;
}

export interface ClaudeExport {
  conversations: ImportedConversation[];
  projects: ImportedProject[];
  /** Conversations without a message. */
  empty: number;
  problems: string[];
}

/** Tool results shown in a chat are cut to this, like an engine's own. */
const TOOL_OUTPUT_CHARS = 4_000;
const TITLE_CHARS = 120;
/** What newer exports put in `text` where a block (tool, artifact) was. */
const UNSUPPORTED = /```\s*\n?This block is not supported on your current device yet\.?\s*\n?```/g;
/** The root a branch's first message points at. */
const ROOT_PARENT = "00000000-0000-4000-8000-000000000000";
const PROBLEMS_KEPT = 20;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** An ISO time, or `fallback` when the value is missing or unreadable. */
function time(value: unknown, fallback: string): string {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? fallback : new Date(parsed).toISOString();
}

const utf8 = new TextDecoder();

/**
 * The export in `bytes`: the zip, or `conversations.json` itself. Throws with a sentence a person can act
 * on when it is neither.
 */
export function readClaudeExport(bytes: Uint8Array): ClaudeExport {
  const problems: string[] = [];
  let conversationsText: string;
  let projectsText: string | undefined;
  const first = bytes.find(
    (byte) =>
      byte !== 0x20 &&
      byte !== 0x0a &&
      byte !== 0x0d &&
      byte !== 0x09 &&
      byte !== 0xef &&
      byte !== 0xbb &&
      byte !== 0xbf,
  );
  if (first === 0x5b /* [ */) {
    conversationsText = utf8.decode(bytes);
  } else {
    let archive: ReturnType<typeof openArchive>;
    try {
      archive = openArchive(bytes);
    } catch (error) {
      throw new Error(
        `The file could not be opened as a zip: ${error instanceof Error ? error.message : error}`,
      );
    }
    if (!archive)
      throw new Error("This is not a Claude export: pick the .zip Claude sent, or its conversations.json.");
    // Exports keep their files at the root; one unpacked and packed again may have them in a folder.
    const member = (name: string) =>
      archive.entries.find(
        (entry) => !entry.isDirectory && (entry.name === name || entry.name.endsWith(`/${name}`)),
      )?.name;
    const conversations = member("conversations.json");
    if (!conversations)
      throw new Error("The zip has no conversations.json: is it the export from claude.ai?");
    conversationsText = utf8.decode(archive.read(conversations) ?? new Uint8Array());
    const projects = member("projects.json");
    if (projects) projectsText = utf8.decode(archive.read(projects) ?? new Uint8Array());
  }

  let raw: unknown;
  try {
    raw = JSON.parse(conversationsText);
  } catch {
    throw new Error("conversations.json is not valid JSON; the export may be cut short. Download it again.");
  }
  if (!Array.isArray(raw)) throw new Error("conversations.json does not hold a list of conversations.");

  const conversations: ImportedConversation[] = [];
  let empty = 0;
  raw.forEach((item, index) => {
    try {
      const conversation = readConversation(item);
      if (!conversation) problems.push(`Conversation ${index + 1} has no id; left out.`);
      else if (conversation.messages.some((m) => m.role === "user" || m.role === "assistant"))
        conversations.push(conversation);
      else empty++;
    } catch (error) {
      problems.push(`Conversation ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  let projects: ImportedProject[] = [];
  if (projectsText !== undefined) {
    try {
      projects = list(JSON.parse(projectsText)).flatMap((item) => readProject(item) ?? []);
    } catch {
      problems.push("projects.json could not be read; projects are left out.");
    }
  }
  return { conversations, projects, empty, problems: problems.slice(0, PROBLEMS_KEPT) };
}

function readProject(item: unknown): ImportedProject | undefined {
  if (!isObject(item)) return undefined;
  const externalId = str(item.uuid);
  if (!externalId || item.is_starter_project === true) return undefined;
  return {
    externalId,
    name: str(item.name).trim() || "Claude project",
    description: str(item.description).trim(),
    instructions: str(item.prompt_template).trim(),
    docs: list(item.docs).flatMap((doc) =>
      isObject(doc) && str(doc.content).trim()
        ? [{ name: str(doc.filename) || "document", content: str(doc.content) }]
        : [],
    ),
    updatedAt: time(item.updated_at, time(item.created_at, new Date(0).toISOString())),
  };
}

/** The messages on the conversation's current branch, oldest first. */
function mainBranch(messages: Json[]): Json[] {
  if (!messages.some((m) => typeof m.parent_message_uuid === "string")) return messages;
  const byId = new Map(messages.map((m) => [str(m.uuid), m]));
  const chain: Json[] = [];
  const seen = new Set<string>();
  // Claude shows the branch that ends at the newest message: walk back from it.
  let current: Json | undefined = messages.at(-1);
  while (current && !seen.has(str(current.uuid))) {
    seen.add(str(current.uuid));
    chain.push(current);
    const parent = str(current.parent_message_uuid);
    current = parent && parent !== ROOT_PARENT ? byId.get(parent) : undefined;
  }
  return chain.reverse();
}

function readConversation(item: unknown): ImportedConversation | undefined {
  if (!isObject(item)) return undefined;
  const externalId = str(item.uuid);
  if (!externalId) return undefined;
  const createdAt = time(item.created_at, new Date(0).toISOString());
  const result: ImportedConversation = {
    externalId,
    title: "",
    createdAt,
    updatedAt: time(item.updated_at, createdAt),
    messages: [],
    artifacts: 0,
    attachments: 0,
    missingFiles: 0,
  };
  const artifacts = new Map<string, Extract<RunEvent, { kind: "artifact" }>>();
  let at = createdAt;
  for (const message of mainBranch(list(item.chat_messages).filter(isObject))) {
    // Times only go forward, so the thread reads in the order Claude showed it.
    const own = time(message.created_at, at);
    if (own > at) at = own;
    if (str(message.sender) === "assistant") readAnswer(message, at, result, artifacts);
    else readPrompt(message, at, result);
  }
  const firstPrompt =
    result.messages
      .find((m) => m.role === "user")
      ?.text.trim()
      .split("\n")[0] ?? "";
  result.title = (
    str(item.name).trim() ||
    firstLine(str(item.summary)) ||
    firstPrompt ||
    "Claude conversation"
  ).slice(0, TITLE_CHARS);
  const last = result.messages.at(-1)?.at;
  if (last && last > result.updatedAt) result.updatedAt = last;
  return result;
}

const firstLine = (text: string): string => text.trim().split("\n")[0]?.trim() ?? "";

/** The text of a message's blocks, or its legacy `text` when it has none. */
function blocksOf(message: Json): Json[] {
  const content = list(message.content).filter(isObject);
  if (content.length) return content;
  const text = str(message.text);
  return text ? [{ type: "text", text }] : [];
}

function readPrompt(message: Json, at: string, out: ImportedConversation): void {
  const parts: string[] = [];
  for (const block of blocksOf(message)) {
    if (block.type === "text") parts.push(str(block.text).replace(UNSUPPORTED, "").trim());
  }
  // Pasted or uploaded documents: the export keeps their text, which the model needs to go on.
  for (const attachment of list(message.attachments).filter(isObject)) {
    const content = str(attachment.extracted_content);
    const name = str(attachment.file_name) || "attachment";
    if (!content.trim()) continue;
    out.attachments++;
    // Plain lines around it, not a code fence: prompts show as plain text, and the model reads either.
    parts.push(`--- Attached: ${name} ---\n${content.trim()}\n--- End of ${name} ---`);
  }
  const text = parts.filter(Boolean).join("\n\n");
  if (text) out.messages.push({ at, role: "user", text });
  const missing = list(message.files)
    .filter(isObject)
    .map((file) => str(file.file_name))
    .filter(Boolean);
  if (missing.length) {
    out.missingFiles += missing.length;
    out.messages.push({
      at,
      role: "note",
      text: `Not in the Claude export, so not here: ${missing.join(", ")}.`,
    });
  }
}

function readAnswer(
  message: Json,
  at: string,
  out: ImportedConversation,
  artifacts: Map<string, Extract<RunEvent, { kind: "artifact" }>>,
): void {
  const texts: string[] = [];
  const made: string[] = [];
  /** Claude's tool results carry no call id: each answers the latest call of its tool. */
  const lastCall = new Map<string, string>();
  let calls = 0;
  const event = (e: RunEvent) => out.messages.push({ at, role: "event", text: "", event: e });
  for (const block of blocksOf(message)) {
    switch (block.type) {
      case "text": {
        let text = str(block.text).replace(UNSUPPORTED, "");
        // Older exports keep artifacts inline.
        text = text.replace(
          /<antArtifact\b([^>]*)>([\s\S]*?)<\/antArtifact>/g,
          (_whole, attributes: string, content: string) => {
            const attr = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(attributes)?.[1] ?? "";
            const artifact = artifactEvent(
              {
                id: attr("identifier"),
                type: attr("type"),
                title: attr("title"),
                language: attr("language"),
                command: "create",
                content,
              },
              artifacts,
            );
            if (artifact) {
              event(artifact);
              out.artifacts++;
              made.push(artifact.title);
            }
            return "";
          },
        );
        if (text.trim()) texts.push(text.trim());
        break;
      }
      case "thinking": {
        const thinking = str(block.thinking).trim();
        if (thinking) event({ kind: "thinking", text: thinking });
        break;
      }
      case "tool_use": {
        const name = str(block.name) || "tool";
        const input = isObject(block.input) ? block.input : {};
        if (name === "artifacts") {
          const artifact = artifactEvent(input, artifacts);
          if (artifact) {
            event(artifact);
            out.artifacts++;
            made.push(artifact.title);
          }
          break;
        }
        const callId = str(block.id) || `claude-${out.messages.length}-${++calls}`;
        lastCall.set(name, callId);
        event({ kind: "tool_call", callId, name, input });
        break;
      }
      case "tool_result": {
        const name = str(block.name) || "tool";
        // The artifacts tool answers "OK"; its card already says what was made.
        if (name === "artifacts") break;
        const callId = lastCall.get(name);
        if (!callId) break;
        event({
          kind: "tool_result",
          callId,
          ok: block.is_error !== true,
          output: resultText(block.content),
        });
        break;
      }
    }
  }
  let text = texts.join("\n\n");
  // An answer that only made artifacts still needs words, for the thread and for the model later.
  if (!text && made.length) text = made.map((title) => `(Made “${title}”.)`).join("\n");
  if (text) out.messages.push({ at, role: "assistant", text });
}

function resultText(content: unknown): string {
  const text =
    typeof content === "string"
      ? content
      : list(content)
          .map((part) => {
            if (!isObject(part)) return "";
            if (part.type === "text") return str(part.text);
            if (part.type === "knowledge")
              return [str(part.title), str(part.url)].filter(Boolean).join(" — ");
            return "";
          })
          .filter(Boolean)
          .join("\n");
  return text.length > TOOL_OUTPUT_CHARS ? `${text.slice(0, TOOL_OUTPUT_CHARS)}…` : text;
}

/** Claude's artifact MIME types in cockpit's terms. */
function artifactType(type: string, language: string): { type: ArtifactType; language?: string } {
  switch (type) {
    case "text/html":
      return { type: "html" };
    case "image/svg+xml":
      return { type: "svg" };
    case "text/markdown":
      return { type: "markdown" };
    case "application/vnd.ant.mermaid":
      return { type: "mermaid" };
    case "application/vnd.ant.react":
      return { type: "code", language: language || "jsx" };
    default:
      return { type: "code", ...(language ? { language: language.slice(0, 40) } : {}) };
  }
}

/** An artifact id cockpit accepts, from Claude's identifier. */
function artifactId(id: string, taken: number): string {
  const slug = id
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+/, "")
    .slice(0, 64);
  return slug || `artifact-${taken + 1}`;
}

/**
 * The next version of an artifact from Claude's `artifacts` call: `create` and `rewrite` give the whole
 * content, `update` replaces `old_str` with `new_str` in the version before.
 */
function artifactEvent(
  input: Json,
  artifacts: Map<string, Extract<RunEvent, { kind: "artifact" }>>,
): Extract<RunEvent, { kind: "artifact" }> | undefined {
  const id = artifactId(str(input.id), artifacts.size);
  const before = artifacts.get(id);
  let content: string;
  if (str(input.command) === "update") {
    if (!before) return undefined;
    const old = str(input.old_str);
    content =
      old && before.content.includes(old) ? before.content.replace(old, str(input.new_str)) : before.content;
  } else {
    content = str(input.content);
  }
  if (!content && !before) return undefined;
  const { type, language } = input.type
    ? artifactType(str(input.type), str(input.language))
    : { type: before?.type ?? "code", language: before?.language };
  const artifact: Extract<RunEvent, { kind: "artifact" }> = {
    kind: "artifact",
    artifactId: id,
    title: (str(input.title).trim() || before?.title || id).slice(0, 200),
    type,
    ...(language ? { language } : {}),
    content: content.slice(0, ARTIFACT_CHARS),
  };
  artifacts.set(id, artifact);
  return artifact;
}
