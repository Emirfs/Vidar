import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Llm } from "@vidar/llm";
import { DEFAULT_JEV_MODEL, decisionLayerFrom, RECORDS_FILE } from "./decisions.ts";

const llm = {} as Llm;

test("shadow decisions are off unless the owner names backends, and records go to decisions.jsonl", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vidar-decisions-"));
  try {
    expect(decisionLayerFrom(llm, dir, {})).toBeUndefined();
    expect(decisionLayerFrom(llm, dir, { VIDAR_DECISIONS: "off" })).toBeUndefined();
    const rulesOnly = decisionLayerFrom(llm, dir, { VIDAR_DECISIONS: "rules,chat" });
    // chat without a model is left out: the loop's rules alone answer.
    expect(rulesOnly?.backends("command")).toEqual([]);
    const both = decisionLayerFrom(llm, dir, {
      VIDAR_DECISIONS: "jev, chat",
      VIDAR_DECISIONS_CHAT_MODEL: "anthropic/claude-haiku-4-5",
    });
    expect(both?.backends("output").map((backend) => backend.name)).toEqual([
      `decisions:${DEFAULT_JEV_MODEL}`,
      "chat:anthropic/claude-haiku-4-5",
    ]);
    both?.record({ kind: "retrieved", at: "2026-12-18T00:00:00.000Z", sessionId: "s", archiveId: "a1" });
    expect(await readFile(join(dir, RECORDS_FILE), "utf8")).toBe(
      '{"kind":"retrieved","at":"2026-12-18T00:00:00.000Z","sessionId":"s","archiveId":"a1"}\n',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
