/**
 * Artifacts: what cockpit's agent makes for the user to look at beside the conversation (its `artifact`
 * tool), as Claude's artifacts. Each one is an `artifact` run event; a later event with the same id is its
 * next version. Previews of pages run in an isolated document the service hosts (`artifact_preview`).
 */
import { z } from "zod";

/** html: a page (inline CSS and JS) · svg: an image · markdown: a document · mermaid: a diagram · code: a file. */
export const ArtifactType = z.enum(["html", "svg", "markdown", "mermaid", "code"]);
export type ArtifactType = z.infer<typeof ArtifactType>;

/** The most one artifact version may hold. */
export const ARTIFACT_CHARS = 500_000;

/** An artifact's id as the agent names it: a short slug, unique within its conversation. */
export const ArtifactId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/i, "letters, digits, - and _ only");

/** The latest version of one artifact, for the Artifacts page; its content stays in the conversation. */
export const ArtifactSummary = z.object({
  artifactId: z.string(),
  title: z.string(),
  type: ArtifactType,
  language: z.string().optional(),
  versions: z.number().int().positive(),
  /** Where it was made: open it there to see it. */
  conversation: z.object({ kind: z.enum(["chat", "run"]), id: z.string(), title: z.string() }),
  updatedAt: z.iso.datetime(),
  /** The start of the latest version, for a card's preview text. */
  excerpt: z.string(),
});
export type ArtifactSummary = z.infer<typeof ArtifactSummary>;
