/**
 * What the agent learns about a folder before its first call: the rules people wrote for agents
 * (AGENTS.md, CLAUDE.md in the folder and every folder above it) and the skills installed for the
 * folder or the user. Skills are listed by name and description only; the `skill` tool loads one.
 */
import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ToolError } from "./paths.ts";
import type { HarnessTool } from "./tools.ts";

/** Rule files looked for in each folder, in this order. */
export const RULE_FILES = ["AGENTS.md", "CLAUDE.md"];
/** All rule files together; the nearest ones get the room first. */
const RULES_CHARS = 30_000;
const SKILLS_LISTED = 100;
const SKILL_DESCRIPTION_CHARS = 400;
const SKILL_FILE_CHARS = 50_000;

export interface RuleFile {
  /** Absolute path. */
  path: string;
  /** The file's text, cut when the size limit is reached. */
  text: string;
}

/**
 * Rule files from `folder` up to the filesystem root, nearest first: rules closer to the work are more
 * specific. A file with the same text as one already taken (CLAUDE.md that repeats AGENTS.md) is skipped.
 */
export async function findRules(folder: string, limit = RULES_CHARS): Promise<RuleFile[]> {
  const found: RuleFile[] = [];
  const seen = new Set<string>();
  let room = limit;
  for (let dir = resolve(folder); ; dir = dirname(dir)) {
    for (const name of RULE_FILES) {
      const path = join(dir, name);
      const text = (await readFile(path, "utf8").catch(() => ""))?.trim();
      if (text === "" || seen.has(text)) continue;
      seen.add(text);
      if (room <= 0) {
        found.push({ path, text: `[Not included: the ${limit}-character limit for rules is used up.]` });
        continue;
      }
      const kept = text.length <= room ? text : `${text.slice(0, room)}\n… [cut at ${room} characters]`;
      room -= text.length;
      found.push({ path, text: kept });
    }
    if (dirname(dir) === dir) return found;
  }
}

export interface Skill {
  name: string;
  description: string;
  /** Loaded only when the user explicitly invokes /name, never advertised to the model. */
  manual?: true;
  /** Absolute path of the skill's folder; its SKILL.md is inside. */
  dir: string;
}

/** Project overrides user overrides bundled skills; the first name wins. `.cockpit` is the folder's old name (ADR 0030). */
export function skillRoots(folder: string, home = homedir()): string[] {
  return [
    join(folder, ".vidar", "skills"),
    join(folder, ".cockpit", "skills"),
    join(folder, ".claude", "skills"),
    join(home, ".vidar", "skills"),
    join(home, ".cockpit", "skills"),
    join(home, ".claude", "skills"),
    fileURLToPath(new URL("../skills/", import.meta.url)),
  ];
}

function unquote(value: string): string {
  const trimmed = value.trim();
  const quoted = /^(["'])(.*)\1$/.exec(trimmed);
  return quoted ? (quoted[2] ?? "") : trimmed;
}

/**
 * The `key: value` fields of a Markdown file's front matter (between `---` lines). Handles quoted values
 * and values folded onto indented lines (`description: >`), which is all SKILL.md files use.
 */
export function frontMatter(text: string): Record<string, string> {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  const fields: Record<string, string> = {};
  if (block === undefined) return fields;
  let key: string | undefined;
  for (const line of block.split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):(.*)$/.exec(line);
    if (pair?.[1] !== undefined) {
      key = pair[1];
      const value = unquote(pair[2] ?? "");
      fields[key] = /^[>|][+-]?$/.test(value) ? "" : value;
    } else if (key !== undefined && /^\s+\S/.test(line)) {
      fields[key] = `${fields[key] ?? ""} ${line.trim()}`.trim();
    }
  }
  return fields;
}

async function isDirectory(entry: Dirent, path: string): Promise<boolean> {
  if (entry.isDirectory()) return true;
  // Skill folders are often linked in from elsewhere.
  if (!entry.isSymbolicLink()) return false;
  return (await stat(path).catch(() => undefined))?.isDirectory() ?? false;
}

/** Every skill (a folder with a SKILL.md) under `roots`, sorted by name within each root. */
export async function findSkills(roots: readonly string[]): Promise<Skill[]> {
  const skills: Skill[] = [];
  const names = new Set<string>();
  for (const root of roots) {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const dir = join(root, entry.name);
      if (!(await isDirectory(entry, dir))) continue;
      const text = await readFile(join(dir, "SKILL.md"), "utf8").catch(() => undefined);
      if (text === undefined) continue;
      const fields = frontMatter(text);
      const name = fields.name || entry.name;
      if (names.has(name)) continue;
      names.add(name);
      const description = fields.description ?? "";
      skills.push({
        name,
        ...(fields["disable-model-invocation"] === "true" ? { manual: true as const } : {}),
        description:
          description.length <= SKILL_DESCRIPTION_CHARS
            ? description
            : `${description.slice(0, SKILL_DESCRIPTION_CHARS)}…`,
        dir,
      });
      if (skills.length >= SKILLS_LISTED) return skills;
    }
  }
  return skills;
}

/**
 * Loads a skill's SKILL.md, or another file inside the skill's folder. Skills live outside the project, so
 * `read` cannot reach them; this tool reads only inside a listed skill's folder.
 */
export function skillTool(skills: () => readonly Skill[]): HarnessTool {
  return {
    definition: {
      name: "skill",
      description:
        "Load a skill listed in the system prompt: returns its SKILL.md. With file, returns another file " +
        "of that skill (a path relative to the skill's folder, as SKILL.md names it).",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, description: "The skill's name from the list." },
          file: { type: "string", description: "Optional: a file inside the skill's folder." },
        },
        required: ["name"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const name = String(args.name);
      const skill = skills().find((candidate) => candidate.name === name);
      if (skill === undefined) {
        const known = skills().map((candidate) => candidate.name);
        throw new ToolError(
          known.length === 0
            ? "No skills are installed."
            : `There is no skill named "${name}". Installed: ${known.join(", ")}.`,
        );
      }
      const file = typeof args.file === "string" && args.file.trim() !== "" ? args.file : "SKILL.md";
      const path = resolve(skill.dir, file);
      const rel = relative(skill.dir, path);
      if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new ToolError(`"${file}" is not a file inside the skill's folder.`);
      }
      return {
        summary: file === "SKILL.md" ? `skill ${name}` : `skill ${name}: ${file}`,
        async run() {
          const text = await readFile(path, "utf8").catch(() => undefined);
          if (text === undefined) return { ok: false, output: `The skill ${name} has no file "${file}".` };
          const shown =
            text.length <= SKILL_FILE_CHARS
              ? text
              : `${text.slice(0, SKILL_FILE_CHARS)}\n… [cut at ${SKILL_FILE_CHARS} characters]`;
          return { ok: true, output: `Skill folder: ${skill.dir}\n\n${shown}` };
        },
      };
    },
  };
}
