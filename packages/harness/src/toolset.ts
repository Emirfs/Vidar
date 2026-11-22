/**
 * Every tool the cockpit engine offers the model, in the order the model sees them. Tool families live
 * in their own files and add themselves here.
 */
import { FILE_TOOLS } from "./files/index.ts";
import { lspTool } from "./lsp.ts";
import { type HarnessTool, shellTool } from "./tools.ts";
import { webTools } from "./web.ts";

export const TOOLS: readonly HarnessTool[] = [...FILE_TOOLS, shellTool, ...webTools(), lspTool];
