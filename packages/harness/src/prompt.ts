import { readFile } from "node:fs/promises";
import { release } from "node:os";
import { join } from "node:path";
import { SHELL_NAME } from "./shell.ts";

/** Project instruction files, read from the project root in this order. */
const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];
const INSTRUCTIONS_CHARS = 20_000;

async function projectInstructions(root: string): Promise<string[]> {
  const sections: string[] = [];
  let room = INSTRUCTIONS_CHARS;
  for (const name of INSTRUCTION_FILES) {
    const text = await readFile(join(root, name), "utf8").catch(() => undefined);
    if (text === undefined || text.trim() === "" || room <= 0) continue;
    const kept = text.length <= room ? text : `${text.slice(0, room)}\n… [${name} cut at ${room} characters]`;
    room -= text.length;
    sections.push(`<${name}>\n${kept.trim()}\n</${name}>`);
  }
  return sections;
}

/** The system prompt of one run; built once when the run starts. */
export async function systemPrompt(root: string, now: Date): Promise<string> {
  const lines = [
    "You are cockpit's coding agent. You work in one project directory on the user's computer and change it with tools.",
    "",
    `Project directory: ${root}`,
    `Operating system: ${process.platform} ${release()}`,
    `Shell used by the shell tool: ${SHELL_NAME}`,
    `Today's date: ${now.toISOString().slice(0, 10)}`,
    "",
    "Rules for tools:",
    "- Paths are relative to the project directory. Paths outside it are refused.",
    "- Read a file before you edit it, and copy old_text from what read returned, without the line numbers.",
    "- Prefer edit for changes to existing files; use write only for new files or full rewrites.",
    "- Keep changes minimal: change only what the task needs, keep the existing style.",
    "- write, edit and shell wait for the user's approval. A denied call comes back with the user's reason: adapt to it, do not repeat the same call.",
    "- A tool error explains what went wrong; fix the call instead of retrying it unchanged.",
    "- Finish with a short answer for the user: what you did and anything they must check.",
  ];
  const instructions = await projectInstructions(root);
  if (instructions.length > 0) {
    lines.push("", "The project's own instructions for agents:", "", ...instructions);
  }
  return lines.join("\n");
}
