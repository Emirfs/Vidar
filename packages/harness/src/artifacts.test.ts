import { expect, test } from "bun:test";
import type { RunEvent } from "@cockpit/protocol";
import { artifactTool } from "./artifacts.ts";
import { ToolError } from "./paths.ts";
import type { ToolContext } from "./tools.ts";

const context = {} as ToolContext;

test("an artifact is shown through an event, and a bad one is refused before anything is shown", async () => {
  const events: RunEvent[] = [];
  const tool = artifactTool((event) => events.push(event));
  expect(tool.tier).toBe("read");
  const call = await tool.prepare(
    { id: "chart", title: "Sales chart", type: "code", language: "python", content: "print(1)" },
    context,
  );
  expect(call.summary).toBe('Artifact "Sales chart" (code)');
  expect(events).toEqual([]);
  expect(await call.run()).toMatchObject({ ok: true });
  expect(events).toEqual([
    {
      kind: "artifact",
      artifactId: "chart",
      title: "Sales chart",
      type: "code",
      language: "python",
      content: "print(1)",
    },
  ]);
  for (const args of [
    { id: "no spaces", title: "t", type: "html", content: "x" },
    { id: "ok", title: "", type: "html", content: "x" },
    { id: "ok", title: "t", type: "pdf", content: "x" },
    { id: "ok", title: "t", type: "html", content: "  " },
  ])
    await expect(tool.prepare(args, context)).rejects.toThrow(ToolError);
});
