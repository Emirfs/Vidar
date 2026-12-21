/**
 * Every tool the Vidar engine offers the model, in the order the model sees them. Tool families live
 * in their own files and add themselves here.
 */
import { currentShell } from "./command-check.ts";
import { withCommandRules } from "./command-rules.ts";
import { FILE_TOOLS } from "./files/index.ts";
import { lspTool } from "./lsp.ts";
import { type HarnessTool, shellTool } from "./tools.ts";
import { webTools } from "./web.ts";

export const TOOLS: readonly HarnessTool[] = [
  ...FILE_TOOLS,
  withCommandRules(shellTool, currentShell()),
  ...webTools(),
  lspTool,
];

/**
 * The main agent's core tools it seldom calls, each as `load_tools` names it, with a hint where the name does
 * not say what it is for (ADR 0064). They make its `more` tool group, mounted like any other: their schemas
 * stay out of every request. Chosen by the owner's calls over 30 days; the tools most conversations call stay
 * in the tool list. The loop's own nudges say how to call `handover` and `chat_topic`.
 */
export const MORE_TOOLS: Readonly<Record<string, string>> = {
  ast_grep: "ast_grep",
  move: "move",
  delete: "delete",
  lsp: "lsp",
  artifact: "artifact (show a page, chart, diagram or document beside the chat)",
  handover: "handover",
  rewind: "rewind (fold an exploration into a report)",
  chat_topic: "chat_topic",
};
