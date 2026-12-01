/**
 * What files dragged onto the window become, by their kind and where they were dropped (`FileDrop.tsx`):
 * CAD files become designs wherever they land; on a conversation every other file goes into its message
 * box as a path the agent can read; elsewhere Markdown opens as a document, a Claude export opens the
 * Import page (ADR 0025) and the rest is skipped.
 */

/** What SolidCraft can bring in as a design (`cad_import`), by extension. */
export const CAD_EXTENSIONS = ["step", "stp", "iges", "igs", "stl", "kicad_pcb", "sc"] as const;
const MARKDOWN = ["md", "markdown"];

export interface DropPlan {
  /** Brought in as new designs. */
  designs: string[];
  /** Opened as document tabs. */
  docs: string[];
  /** Put into the message box under the drop. */
  message: string[];
  /** Nothing to do with them here. */
  skipped: string[];
}

const extension = (path: string): string => /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";

export function planDrop(paths: readonly string[], onConversation: boolean): DropPlan {
  const plan: DropPlan = { designs: [], docs: [], message: [], skipped: [] };
  for (const path of paths) {
    const ext = extension(path);
    if ((CAD_EXTENSIONS as readonly string[]).includes(ext)) plan.designs.push(path);
    else if (onConversation) plan.message.push(path);
    else if (MARKDOWN.includes(ext)) plan.docs.push(path);
    else plan.skipped.push(path);
  }
  return plan;
}

/** The message box's text for dropped files: one quoted path a line, so spaces in names stay whole. */
export const pathsText = (paths: readonly string[]): string => paths.map((path) => `"${path}"`).join("\n");

/** Whether a file looks like a Claude export (ADR 0025): the zip claude.ai sends, or its conversations.json. */
export const isClaudeExport = (name: string): boolean =>
  /\.zip$/i.test(name) || /(^|[\\/])conversations\.json$/i.test(name);

/** MIME types a dragged Claude export may carry while it is still over the window (names are not known yet). */
export const EXPORT_DRAG_TYPES = ["application/zip", "application/x-zip-compressed", "application/json"];
