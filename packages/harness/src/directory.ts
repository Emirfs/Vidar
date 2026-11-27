/**
 * The `cd` tool: the main agent moves its own working directory, so it can work in any folder on the
 * computer, not only the one the chat or run started in. Relative paths, glob, grep and shell commands start
 * there afterwards; the next turn also reads that folder's rules and skills. The loop reports each move as
 * a `directory` conversation change, so a chat keeps its new folder and a resumed run starts in it.
 */
import { realpath, stat } from "node:fs/promises";
import { absolutePath, ToolError } from "./paths.ts";
import { type HarnessTool, stringArg } from "./tools.ts";

/** How the tool moves the session; the loop owns the directory. */
export interface WorkingDirectory {
  get(): string;
  set(path: string): void;
}

export function cdTool(directory: WorkingDirectory): HarnessTool {
  return {
    definition: {
      name: "cd",
      description:
        "Change your working directory to another folder anywhere on this computer (absolute, relative to " +
        "the current one, or starting with ~ for the home folder). Afterwards relative paths, glob, grep and " +
        "shell commands start there, and the next turn reads that folder's rules. Use it when the work is in " +
        "another project instead of writing long absolute paths everywhere.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "The folder to work in." } },
        required: ["path"],
        additionalProperties: false,
      },
    },
    // Only where the session's relative paths start changes; nothing on disk.
    tier: "read",
    async prepare(args) {
      const input = stringArg(args, "path").trim();
      if (input === "") throw new ToolError("path is empty.");
      const wanted = absolutePath(directory.get(), input);
      const info = await stat(wanted).catch(() => undefined);
      if (info === undefined) throw new ToolError(`"${input}" does not exist.`);
      if (!info.isDirectory()) throw new ToolError(`"${input}" is a file, not a folder.`);
      const folder = await realpath(wanted);
      return {
        summary: `cd ${folder}`,
        async run() {
          const before = directory.get();
          if (folder === before) return { ok: true, output: `Already working in ${folder}.` };
          directory.set(folder);
          return {
            ok: true,
            output:
              `Working directory is now ${folder} (was ${before}). Relative paths, glob, grep and shell ` +
              "commands start here; the next turn reads this folder's rules.",
          };
        },
      };
    },
  };
}
