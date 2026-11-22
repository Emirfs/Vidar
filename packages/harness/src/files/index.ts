/** The file tools, in the order the model sees them: look, search, then change. */
import type { HarnessTool } from "../tools.ts";
import { astGrepTool } from "./ast.ts";
import { editTool } from "./edit.ts";
import { globTool } from "./glob.ts";
import { grepTool } from "./grep.ts";
import { readTool } from "./read.ts";
import { deleteTool, moveTool, writeTool } from "./write.ts";

export const FILE_TOOLS: readonly HarnessTool[] = [
  readTool,
  grepTool,
  globTool,
  astGrepTool,
  editTool,
  writeTool,
  moveTool,
  deleteTool,
];
