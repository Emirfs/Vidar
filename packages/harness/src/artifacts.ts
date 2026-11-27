/**
 * The `artifact` tool: the agent shows the user something it made (a page, an image, a document, a
 * diagram, a file) beside the conversation, as Claude's artifacts. It changes nothing on disk: the content
 * travels in an `artifact` run event, stored with the conversation, and calling the tool again with the same
 * id makes the next version. Files that belong in the project are still written with `write`.
 */
import { ARTIFACT_CHARS, ArtifactId, ArtifactType, type RunEvent } from "@cockpit/protocol";
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalString, stringArg } from "./tools.ts";

export function artifactTool(emit: (event: RunEvent) => void): HarnessTool {
  return {
    definition: {
      name: "artifact",
      description: [
        "Show the user something you made, in a panel beside the conversation: a web page or small app (html: one file, inline CSS and JS; scripts may load only from cdnjs.cloudflare.com, cdn.jsdelivr.net or unpkg.com; no network requests), an image (svg), a document (markdown), a diagram (mermaid) or a file to read or copy (code, with its language).",
        "Use it for self-contained work the user will look at, run or reuse; not for short snippets, which belong in your answer, and not for project files, which you write with write.",
        "To change an artifact, call this again with the same id and the whole new content: it becomes the next version. Then say in one or two sentences what it is or what changed; do not repeat the content in your answer.",
      ].join("\n"),
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "A short slug, e.g. budget-chart. The same id updates that artifact.",
          },
          title: { type: "string", description: "A few words the user reads above it." },
          type: { type: "string", enum: [...ArtifactType.options] },
          language: { type: "string", description: "For type code: the language, e.g. ts, python, sql." },
          content: { type: "string", description: "The whole artifact." },
        },
        required: ["id", "title", "type", "content"],
        additionalProperties: false,
      },
    },
    // It shows the user something and changes nothing outside the conversation.
    tier: "read",
    async prepare(args) {
      const id = ArtifactId.safeParse(stringArg(args, "id").trim());
      if (!id.success) throw new ToolError("id must be a short slug: letters, digits, - and _ only.");
      const title = stringArg(args, "title").trim();
      if (title === "" || title.length > 200) throw new ToolError("title must be 1-200 characters.");
      const type = ArtifactType.safeParse(stringArg(args, "type"));
      if (!type.success) throw new ToolError(`type is one of ${ArtifactType.options.join(", ")}.`);
      const content = stringArg(args, "content");
      if (content.trim() === "") throw new ToolError("content is empty.");
      if (content.length > ARTIFACT_CHARS)
        throw new ToolError(
          `content is ${content.length} characters; an artifact holds at most ${ARTIFACT_CHARS}.`,
        );
      const language = optionalString(args, "language")?.trim().slice(0, 40);
      return {
        summary: `Artifact "${title}" (${type.data})`,
        async run() {
          emit({
            kind: "artifact",
            artifactId: id.data,
            title,
            type: type.data,
            ...(language ? { language } : {}),
            content,
          });
          return {
            ok: true,
            output: `The user now sees "${title}" (${id.data}) beside the conversation. Call artifact with the same id to change it.`,
          };
        },
      };
    },
  };
}
