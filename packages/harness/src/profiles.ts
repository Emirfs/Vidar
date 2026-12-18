/**
 * Agent profiles (F10): Markdown files in `<folder>/.vidar/agents/` (project) and `~/.vidar/agents/`
 * (user). The front matter between two `---` lines holds the settings, the body the extra instructions.
 * The front matter is a small, strict subset of YAML: `key: value` lines, a list either inline
 * (`tools: [read, grep]`) or as `- item` lines under an empty `key:`, and `#` comments (whole lines, or
 * after a space at the end of a line; a quoted value may hold ` #`).
 */
import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { type AgentProfileSettings, AgentProfileView } from "@vidar/protocol";
import { codeTool } from "./code-mode.ts";
import { skillTool } from "./context.ts";
import { type DeviceAccess, deviceTools } from "./devices.ts";
import { type JiraAccess, jiraTools } from "./jira.ts";
import { memoryTool } from "./memory.ts";
import { type Notebook, notesTool } from "./notes.ts";
import { askTool } from "./questions.ts";
import { rewindTool } from "./rewind.ts";
import { taskTool } from "./subagents.ts";
import { createTodo } from "./todo.ts";
import { TOOLS } from "./toolset.ts";
import type { AgentProfile, MemoryAccess } from "./turn.ts";

/** Larger files are reported as problems, not read. */
export const PROFILE_MAX_BYTES = 64 * 1024;

export interface ProfileProblem {
  path: string;
  error: string;
}

export interface LoadedProfiles {
  /** By name; a project profile hides a user profile of the same name. */
  profiles: AgentProfile[];
  problems: ProfileProblem[];
}

type Source = AgentProfile["source"];

const unused = (): never => {
  throw new Error("Only the tool's name is read.");
};
/**
 * Every tool name the engine can offer (`engine.ts` builds the same list per session), read from the
 * tools' own definitions so a profile's `tools` cannot drift from them. Nothing here is ever called.
 */
export const TOOL_NAMES: readonly string[] = [
  ...TOOLS,
  ...deviceTools({} as DeviceAccess),
  ...jiraTools({} as JiraAccess),
  createTodo(() => {}).tool,
  askTool(unused),
  taskTool(unused),
  codeTool({ call: unused }),
  skillTool(() => []),
  notesTool({} as Notebook),
  rewindTool(() => {}),
  memoryTool({} as MemoryAccess),
]
  .map((tool) => tool.definition.name)
  .sort();

/** Settings the front matter may hold and their shape; anything else is a mistake worth reporting. */
const KEYS: Record<string, "list" | "scalar"> = {
  name: "scalar",
  description: "scalar",
  model: "scalar",
  approvals: "scalar",
  thinking: "scalar",
  tools: "list",
  advisor: "scalar",
  prewalk: "scalar",
  helpers: "scalar",
  summarizer: "scalar",
  reviewer: "scalar",
};

/** The folder a profile source lives in. */
export const profileFolder = (root: string) => join(root, ".vidar", "agents");
/** Where profiles lived while the product was called `cockpit` (ADR 0030); still read, never written. */
export const legacyProfileFolder = (root: string) => join(root, ".cockpit", "agents");

/** A scope's profiles from its folder and its legacy folder; a profile in the current folder wins by name. */
async function readScope(root: string, source: Source, problems: ProfileProblem[]): Promise<AgentProfile[]> {
  const legacy = await readFolder(legacyProfileFolder(root), source, problems);
  const current = await readFolder(profileFolder(root), source, problems);
  const names = new Set(current.map((profile) => profile.name));
  return [...current, ...legacy.filter((profile) => !names.has(profile.name))];
}

function unquote(value: string): string {
  const first = value[0];
  if (value.length >= 2 && (first === '"' || first === "'") && value.at(-1) === first)
    return value.slice(1, -1);
  return value;
}

/** `raw` trimmed and without an end-of-line comment: a `#` at the start or after a space, outside quotes. */
function stripComment(raw: string): string {
  const value = raw.trim();
  const first = value[0];
  // A quoted value ends at its closing quote; a comment can only follow that.
  const from = first === '"' || first === "'" ? Math.max(value.indexOf(first, 1), 0) : 0;
  const hash = value.slice(from).search(/(^|\s)#/);
  return hash === -1 ? value : value.slice(0, from + hash).trim();
}

/** The front matter's fields and the body; throws a readable message for anything it does not accept. */
export function parseProfileFile(text: string): { fields: Record<string, string | string[]>; body: string } {
  const content = text.replace(/^\uFEFF/, "");
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { fields: {}, body: content.trim() };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end === -1) throw new Error("The front matter has no closing --- line.");

  const fields: Record<string, string | string[]> = {};
  /** The list key whose `- item` lines follow. */
  let listKey: string | undefined;
  for (let index = 1; index < end; index++) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    const at = `Line ${index + 1}`;
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("- ") || trimmed === "-") {
      const list = listKey === undefined ? undefined : fields[listKey];
      if (!Array.isArray(list))
        throw new Error(`${at}: a list item needs a list key such as "tools:" above it.`);
      const item = unquote(stripComment(trimmed.slice(1)));
      if (item === "") throw new Error(`${at}: the list item is empty.`);
      list.push(item);
      continue;
    }
    const match = /^([A-Za-z][\w-]*)\s*:(.*)$/.exec(trimmed);
    if (!match) throw new Error(`${at}: expected "key: value".`);
    const key = match[1] as string;
    const value = stripComment(match[2] as string);
    const shape = Object.hasOwn(KEYS, key) ? KEYS[key] : undefined;
    if (shape === undefined) throw new Error(`${at}: unknown setting "${key}".`);
    if (Object.hasOwn(fields, key)) throw new Error(`${at}: "${key}" is set twice.`);
    listKey = undefined;
    if (shape === "list") {
      if (value === "") {
        fields[key] = [];
        listKey = key;
      } else if (value.startsWith("[") && value.endsWith("]")) {
        const inner = value.slice(1, -1).trim();
        fields[key] = inner === "" ? [] : inner.split(",").map((item) => unquote(item.trim()));
        if ((fields[key] as string[]).some((item) => item === ""))
          throw new Error(`${at}: "${key}" has an empty item.`);
      } else {
        throw new Error(`${at}: "${key}" is a list: write [a, b] or one "- item" line each below it.`);
      }
      continue;
    }
    if (value.startsWith("[") && value.endsWith("]"))
      throw new Error(`${at}: "${key}" takes one value, not a list.`);
    fields[key] = unquote(value);
  }
  return {
    fields,
    body: lines
      .slice(end + 1)
      .join("\n")
      .trim(),
  };
}

/** One file as a profile; throws a readable message when it is not one. */
export function profileFrom(text: string, path: string, source: Source): AgentProfile {
  const { fields, body } = parseProfileFile(text);
  const { name, tools, ...rest } = fields;
  const unknown = Array.isArray(tools) ? tools.filter((tool) => !TOOL_NAMES.includes(tool)) : [];
  if (unknown.length > 0) {
    throw new Error(
      `tools: no tool named ${unknown.map((tool) => `"${tool}"`).join(", ")}. Tools: ${TOOL_NAMES.join(", ")}.`,
    );
  }
  const candidate: Record<string, unknown> = {
    ...rest,
    ...(tools === undefined ? {} : { tools }),
    name: name ?? basename(path).replace(/\.md$/i, ""),
    source,
    path,
  };
  const parsed = AgentProfileView.safeParse(candidate);
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "profile"}: ${issue.message}`).join("; "),
    );
  }
  return { ...parsed.data, instructions: body };
}

/** A scalar as `formatProfile` writes it: plain when the parser reads it back unchanged, else quoted. */
function formatValue(key: string, value: string): string {
  if (/[\r\n]/.test(value)) throw new Error(`${key}: one line only.`);
  const plain =
    value !== "" &&
    value === value.trim() &&
    !/^["'#]/.test(value) &&
    !/\s#/.test(value) &&
    !(value.startsWith("[") && value.endsWith("]"));
  if (plain) return value;
  // The parser has no escapes: the quote mark must not occur inside the value.
  const quote = !value.includes('"') ? '"' : !value.includes("'") ? "'" : undefined;
  if (quote === undefined)
    throw new Error(`${key}: a value with both kinds of quote marks cannot be written.`);
  return `${quote}${value}${quote}`;
}

/**
 * A profile's file text: the inverse of `profileFrom`. The text is read back before it is returned, so
 * anything a saved file would show as a problem (an unknown tool, a bad model reference, a value the
 * front matter cannot hold) throws here with the same reason instead.
 */
export function formatProfile(settings: AgentProfileSettings): string {
  const instructions = settings.instructions.replace(/\r\n?/g, "\n").trim();
  const lines = ["---"];
  for (const key of Object.keys(KEYS) as (keyof typeof KEYS & keyof AgentProfileSettings)[]) {
    const value = settings[key];
    if (value === undefined) continue;
    if (Array.isArray(value)) lines.push(`${key}: [${value.join(", ")}]`);
    else lines.push(`${key}: ${formatValue(key, String(value))}`);
  }
  lines.push("---");
  const text = `${lines.join("\n")}\n${instructions === "" ? "" : `\n${instructions}\n`}`;
  const read: Record<string, unknown> = { ...profileFrom(text, profileFileName(settings.name), "user") };
  const wanted: Record<string, unknown> = { ...settings, instructions };
  for (const key of [...Object.keys(KEYS), "instructions"]) {
    if (JSON.stringify(read[key]) !== JSON.stringify(wanted[key]))
      throw new Error(`${key}: this value cannot be written as it is.`);
  }
  return text;
}

/** Names Windows keeps for devices; a file called `con.md` cannot be created there. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;

/**
 * The file a profile called `name` is saved in: lowercase letters, digits, `-` and `_` only, so no name
 * can reach outside the agents folder. Different names may share a file name; the caller checks.
 */
export function profileFileName(name: string): string {
  const slug = name
    .normalize("NFKD")
    // Accents split off by NFKD go, so "Çevirmen" keeps its letters as "cevirmen".
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug === "" ? "profile" : RESERVED.test(slug) ? `${slug}-profile` : slug}.md`;
}

/** Every profile in one folder, by file name; a missing folder has none. */
async function readFolder(
  folder: string,
  source: Source,
  problems: ProfileProblem[],
): Promise<AgentProfile[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      problems.push({ path: folder, error: `The folder could not be read: ${(error as Error).message}` });
    return [];
  }
  const files = entries
    .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
  const profiles: AgentProfile[] = [];
  const names = new Set<string>();
  for (const file of files) {
    const path = join(folder, file);
    try {
      if ((await stat(path)).size > PROFILE_MAX_BYTES)
        throw new Error(`The file is larger than ${PROFILE_MAX_BYTES / 1024} KB.`);
      const profile = profileFrom(await readFile(path, "utf8"), path, source);
      if (names.has(profile.name))
        throw new Error(`Another file in this folder is already named "${profile.name}".`);
      names.add(profile.name);
      profiles.push(profile);
    } catch (error) {
      problems.push({ path, error: (error as Error).message });
    }
  }
  return profiles;
}

/** One scope's own profiles, in `<root>/.vidar/agents`, with none hidden by the other scope. */
export async function loadScope(root: string, source: Source): Promise<LoadedProfiles> {
  const problems: ProfileProblem[] = [];
  const profiles = await readScope(resolve(root), source, problems);
  return { profiles, problems };
}

/**
 * The profiles a chat or run in `cwd` can use: the project's (`<cwd>/.vidar/agents`) and the user's
 * (`<homeDir>/.vidar/agents`), a project profile hiding a user profile of the same name. In the home
 * folder both are one folder, read once as the user's.
 */
export async function loadProfiles(cwd: string, homeDir: string): Promise<LoadedProfiles> {
  const problems: ProfileProblem[] = [];
  const userFolder = profileFolder(resolve(homeDir));
  const projectFolder = profileFolder(resolve(cwd));
  const user = await readScope(resolve(homeDir), "user", problems);
  const sameFolder =
    process.platform === "win32"
      ? projectFolder.toLowerCase() === userFolder.toLowerCase()
      : projectFolder === userFolder;
  const project = sameFolder ? [] : await readScope(resolve(cwd), "project", problems);
  const byName = new Map<string, AgentProfile>();
  for (const profile of [...user, ...project]) byName.set(profile.name, profile);
  return {
    profiles: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
    problems,
  };
}

/** The profile called `name` for `cwd`, as `loadProfiles` resolves it; undefined when there is none. */
export async function findProfile(
  cwd: string,
  homeDir: string,
  name: string,
): Promise<AgentProfile | undefined> {
  return (await loadProfiles(cwd, homeDir)).profiles.find((profile) => profile.name === name);
}
