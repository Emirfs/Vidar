/**
 * The owner's switch for the loop's shadow decisions (`packages/harness/src/decisions.ts`). Off unless
 * `VIDAR_DECISIONS` names backends: `jev` (a decision model through OpenRouter's Decisions API, model
 * `VIDAR_DECISIONS_JEV_MODEL`, default `typesafe/jev-1.14`; needs an OpenRouter account) and/or `chat` (a
 * cheap chat model, `VIDAR_DECISIONS_CHAT_MODEL` as provider/model). The loop's own rules always go first.
 * With it on, the state of each decision (the task's words, the agent's last words, a command, part of a
 * tool output) goes to that provider. Records go to `decisions.jsonl` in the data folder, one per line;
 * `bun run decisions` reads them.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { type DecisionLayer, type ShadowRecord, setDecisionLayer } from "@vidar/harness";
import { chatBackend, type DecisionBackend, decisionsBackend, type Llm } from "@vidar/llm";
import { setting } from "./paths.ts";

export const DEFAULT_JEV_MODEL = "typesafe/jev-1.14";
export const RECORDS_FILE = "decisions.jsonl";

/** The layer `VIDAR_DECISIONS` asks for, or undefined when it is off or names nothing usable. */
export function decisionLayerFrom(
  llm: Llm,
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
): DecisionLayer | undefined {
  const names = (setting("DECISIONS", env) ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== "" && name !== "off");
  const backends: DecisionBackend[] = [];
  for (const name of names) {
    if (name === "jev")
      backends.push(decisionsBackend(llm, setting("DECISIONS_JEV_MODEL", env) ?? DEFAULT_JEV_MODEL));
    else if (name === "chat") {
      const model = setting("DECISIONS_CHAT_MODEL", env);
      if (model) backends.push(chatBackend(llm, model));
      else
        console.log(
          "VIDAR_DECISIONS names chat, but VIDAR_DECISIONS_CHAT_MODEL is not set: chat is left out.",
        );
    } else if (name !== "rules") console.log(`VIDAR_DECISIONS: unknown backend "${name}" left out.`);
  }
  if (names.length === 0) return undefined;
  const file = join(dataDir, RECORDS_FILE);
  return {
    backends: () => backends,
    record(entry: ShadowRecord) {
      appendFileSync(file, `${JSON.stringify(entry)}\n`);
    },
  };
}

/** Switches the layer on for every session when the owner asked for it; says so in the log. */
export function startDecisions(llm: Llm, dataDir: string): void {
  const layer = decisionLayerFrom(llm, dataDir);
  setDecisionLayer(layer === undefined ? undefined : () => layer);
  if (layer !== undefined)
    console.log(`Shadow decisions on (${setting("DECISIONS")}); records in ${RECORDS_FILE}.`);
}
