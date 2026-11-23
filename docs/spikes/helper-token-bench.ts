/** Run with `bun docs/spikes/helper-token-bench.ts` with qwen3:4b installed in local Ollama. No account or project data. */
import { skillTool } from "../../packages/harness/src/context.ts";
import { helperPrompt } from "../../packages/harness/src/prompt.ts";
import { TOOLS } from "../../packages/harness/src/toolset.ts";

const model = "qwen3:4b";
const tools = [...TOOLS.filter((tool) => !tool.needsApproval), skillTool(() => [])].map(({ definition }) => ({
  type: "function",
  function: definition,
}));
const system = (scoped: boolean) =>
  helperPrompt(
    "/fixture",
    new Date("2026-01-01T12:00:00Z"),
    { rules: [], skills: [] },
    { name: "triage", access: scoped ? "none" : "read" },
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
    const response = await fetch("http://127.0.0.1:11434/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(420_000),
      body: JSON.stringify({
        model,
        stream: false,
        max_tokens: 2048,
        messages: [
          { role: "system", content: system(scoped) },
          {
            role: "user",
            content: `${task.prompt}\nAll evidence is in the snapshot; do not call tools. /no_think`,
          },
        ],
        ...(scoped ? {} : { tools }),
        seed: 11,
        temperature: 0,
      }),
    });
    if (!response.ok) throw new Error(`Ollama returned ${response.status}`);
    const data = await response.json();
    const choice = data.choices?.[0];
    const correct =
      choice?.finish_reason === "stop" &&
      !choice.message.tool_calls?.length &&
      choice.message.content?.trim() === task.expected;
    console.log(
      JSON.stringify({
        task: task.id,
        model: data.model,
        mode: scoped ? "no-tools" : "all-readonly",
        correct,
        finish: choice?.finish_reason,
        input: data.usage?.prompt_tokens,
        output: data.usage?.completion_tokens,
        cache: data.usage?.prompt_tokens_details?.cached_tokens ?? null,
        providerChargeUsd: 0,
      }),
    );
    failed ||= !correct;
  }
}
process.exitCode = failed ? 1 : 0;
