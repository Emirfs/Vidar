import { describe, expect, test } from "bun:test";
import { taskTool } from "./subagents.ts";
import type { ToolContext } from "./tools.ts";

const context: ToolContext = { root: ".", signal: new AbortController().signal, async beforeWrite() {} };

describe("helper dependencies", () => {
  test("a dependent gets its prerequisite's answer but not unrelated findings", async () => {
    const tool = taskTool(async ({ name, prompt }) => {
      if (name === "review") return prompt;
      return name === "locate" ? "Found in src/auth.ts:4" : "Unrelated private finding";
    });
    const batch = await tool.prepare(
      {
        tasks: [
          { name: "locate", prompt: "Locate the caller" },
          { name: "other", prompt: "Inspect the build" },
          { name: "review", prompt: "Review that caller", dependsOn: ["locate"] },
        ],
      },
      context,
    );
    const result = await batch.run();
    const review = result.output.split("## review\n")[1];
    expect(review).toContain("Found in src/auth.ts:4");
    expect(review).not.toContain("Unrelated private finding");
  });

  test("a failed branch blocks its descendants but not an independent sibling", async () => {
    const started: string[] = [];
    const tool = taskTool(async ({ name }) => {
      started.push(name);
      if (name === "build") throw new Error("compiler missing");
      return "done";
    });
    const batch = await tool.prepare(
      {
        tasks: [
          { name: "build", prompt: "Build" },
          { name: "test", prompt: "Test", dependsOn: ["build"] },
          { name: "report", prompt: "Report", dependsOn: ["test"] },
          { name: "docs", prompt: "Read" },
        ],
      },
      context,
    );
    const result = await batch.run();
    expect(started).toEqual(["build", "docs"]);
    expect(result.ok).toBe(false);
    expect(result.output).toContain("compiler missing");
  });

  test("invalid dependencies fail before any helper starts", async () => {
    const tool = taskTool(async () => "unexpected");
    await expect(
      tool.prepare({ tasks: [{ name: "x", prompt: "Inspect", dependsOn: ["x"] }] }, context),
    ).rejects.toThrow("earlier helper");
  });
});
