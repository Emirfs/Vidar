/** Run with `bun docs/spikes/helper-token-bench.ts` with qwen3:4b installed in local Ollama. No account or project data. */
import { skillTool } from "../../packages/harness/src/context.ts";
import { helperPrompt } from "../../packages/harness/src/prompt.ts";
import { TOOLS } from "../../packages/harness/src/toolset.ts";

const model = "qwen3:4b";
const tools = [...TOOLS.filter((tool) => !tool.needsApproval), skillTool(() => [])].map(({ definition }) => ({
  type: "function",
  function: definition,
}));
const system = helperPrompt(
  "/fixture",
  new Date("2026-01-01T12:00:00Z"),
  { rules: [], skills: [] },
  { name: "triage", write: false },
);
const cases = [
  {
    id: "failed-job",
    prompt:
      "The CI snapshot is complete: lint=pass, protocol=fail, docs=pass. Which job must be rerun? Reply with the job name only.",
    expected: "protocol",
  },
  {
    id: "ready-issue",
    prompt:
      "Issue snapshot: WK-12 waits for WK-16. WK-15 is closed. WK-16 has no dependencies and is open. Which issue is ready to start? Reply with its issue ID only.",
    expected: "WK-16",
  },
];
let failed = false;
for (const [i, task] of cases.entries()) {
  for (const scoped of i === 0 ? [false, true] : [true, false]) {
    const response = await fetch("http://127.0.0.1:11434/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(180_000),
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content: `${task.prompt}\nAll evidence is in the snapshot; do not call tools. /no_think`,
          },
        ],
        tools: scoped ? [] : tools,
        options: { seed: 11, temperature: 0, num_ctx: 8192, num_predict: 1024 },
      }),
    });
    if (!response.ok) throw new Error(`Ollama returned ${response.status}`);
    const data = await response.json();
    const correct =
      data.done_reason === "stop" &&
      !data.message.tool_calls?.length &&
      data.message.content.trim() === task.expected;
    console.log(
      JSON.stringify({
        task: task.id,
        model: data.model,
        mode: scoped ? "no-tools" : "all-readonly",
        correct,
        input: data.prompt_eval_count,
        output: data.eval_count,
        cache: null,
        providerChargeUsd: 0,
      }),
    );
    failed ||= !correct;
  }
}
process.exitCode = failed ? 1 : 0;
