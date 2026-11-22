import { stat } from "node:fs/promises";
import { displayPath, resolveInProject, ToolError } from "../paths.ts";
import { type HarnessTool, optionalPositiveInt, optionalString, stringArg } from "../tools.ts";
import { globFilter, walkFiles } from "./walk.ts";

const DEFAULT_PATHS = 200;
const MAX_PATHS = 1000;
/** Matches beyond this are counted but not dated; nobody sorts 10 000 paths by eye. */
const DATED_PATHS = 10_000;
const STAT_BATCH = 64;

export const globTool: HarnessTool = {
  definition: {
    name: "glob",
    description: [
      "Find files by name pattern, newest first. Honours .gitignore; skips .git and node_modules.",
      'A pattern without "/" matches file names at any depth ("*.test.ts", "README*"); with "/" it matches the path below path ("src/**/*.tsx", "docs/*.md").',
      "Supports *, **, ?, [abc] and {a,b}. Use grep to search inside files.",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", minLength: 1, description: 'Glob pattern, e.g. "**/*.ts" or "*.json".' },
        path: { type: "string", description: "Directory to search in. Default: the project root." },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: MAX_PATHS,
          description: `Most paths to return (default ${DEFAULT_PATHS}).`,
        },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  async prepare(args, { root, signal }) {
    const pattern = stringArg(args, "pattern");
    const start = await resolveInProject(root, optionalString(args, "path") ?? ".");
    const limit = Math.min(MAX_PATHS, optionalPositiveInt(args, "limit") ?? DEFAULT_PATHS);
    const shown = displayPath(root, start);
    return {
      summary: `${pattern} in ${shown}`,
      async run() {
        const info = await stat(start).catch(() => undefined);
        if (info === undefined) throw new ToolError(`${shown} does not exist.`);
        if (!info.isDirectory()) throw new ToolError(`${shown} is a file; path must be a directory.`);
        const accepts = globFilter(pattern);
        const found: string[] = [];
        let total = 0;
        for await (const file of walkFiles(root, start, signal)) {
          if (!accepts(file.rel)) continue;
          total++;
          if (found.length < DATED_PATHS) found.push(file.path);
        }
        if (signal.aborted) throw new ToolError("The search was interrupted.");
        if (total === 0) return { ok: true, output: "No files match." };
        const dated: { path: string; time: number }[] = [];
        for (let index = 0; index < found.length; index += STAT_BATCH) {
          const batch = found.slice(index, index + STAT_BATCH);
          const times = await Promise.all(
            batch.map((path) =>
              stat(path).then(
                (s) => s.mtimeMs,
                () => 0,
              ),
            ),
          );
          for (const [at, path] of batch.entries()) dated.push({ path, time: times[at] ?? 0 });
        }
        dated.sort((a, b) => b.time - a.time);
        const rows = [`[${total} files match, newest first]`];
        rows.push(...dated.slice(0, limit).map((entry) => displayPath(root, entry.path)));
        if (total > limit) rows.push(`[${total - limit} more; narrow the pattern or path, or raise limit.]`);
        return { ok: true, output: rows.join("\n") };
      },
    };
  },
};
