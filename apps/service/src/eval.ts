/**
 * `bun run eval -- --a <provider/model> [--b <provider/model>] …`: runs the eval set (packages/harness
 * `eval/`) on real models with this computer's accounts and prints the table. It spends money: start it with
 * `--estimate` first, which prices the run without calling a model.
 *
 * The service's database is opened read-only: an eval never changes accounts, and a checkout newer than the
 * installed service never migrates its database. Only API keys and local models are used unless `--logins`
 * is given: refreshing a subscription login's token here could race the running service's own refresh.
 * The calls do not reach the ledger; the table shows what they cost.
 */
import { Database } from "bun:sqlite";
import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  EVAL_TASKS,
  type EvalVariant,
  estimateCost,
  evalTable,
  findProfile,
  firstRequestTokens,
  runEval,
} from "@vidar/harness";
import { type Account, type AccountMetaStore, createLlm, osSecretStore } from "@vidar/llm";
import { dataDir } from "./paths.ts";

const USAGE = `Usage: bun run eval -- --a <provider/model> [--b <provider/model>] [options]

  --a, --b <model>        the variants' models (--b defaults to --a, to compare two profiles)
  --a-profile, --b-profile <name>
                          an agent profile for the variant (from .vidar/agents)
  --a-session, --b-session <json>
                          loop settings for the variant, e.g. '{"prepareSummary":false}' or
                          '{"contextWindow":40000}' to make short tasks compact
  --tasks <id,id>         only these tasks (default: all ${EVAL_TASKS.length})
  --repeat <n>            attempts per task and variant (default 1)
  --timeout <minutes>     a turn still working after this is stopped (default 15)
  --out <file.json>       also write every result as JSON
  --keep                  keep each task's folder
  --logins                use subscription logins too, not only API keys and local models
  --estimate              price the run and stop, without calling a model`;

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    a: { type: "string" },
    b: { type: "string" },
    "a-profile": { type: "string" },
    "b-profile": { type: "string" },
    "a-session": { type: "string" },
    "b-session": { type: "string" },
    tasks: { type: "string" },
    repeat: { type: "string" },
    timeout: { type: "string" },
    out: { type: "string" },
    keep: { type: "boolean" },
    logins: { type: "boolean" },
    estimate: { type: "boolean" },
    help: { type: "boolean" },
  },
});

const modelA = values.a;
if (values.help || modelA === undefined) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 1);
}

interface AccountRow {
  id: string;
  provider: string;
  label: string;
  kind: Account["kind"];
  position: number;
  base_url: string | null;
  created_at: string;
}

/** The service's accounts as they are now; changes (a limit, a refreshed quota) stay in this process. */
function readOnlyAccounts(logins: boolean): AccountMetaStore {
  const db = new Database(join(dataDir(), "vidar.db"), { readonly: true });
  const rows = db
    .query<AccountRow, []>(
      "SELECT id, provider, label, kind, position, base_url, created_at FROM accounts ORDER BY provider, position",
    )
    .all();
  db.close();
  const accounts = new Map<string, Account>();
  for (const row of rows) {
    if (!logins && row.kind === "oauth") continue;
    accounts.set(row.id, {
      id: row.id,
      provider: row.provider,
      label: row.label,
      kind: row.kind,
      order: row.position,
      createdAt: row.created_at,
      ...(row.base_url === null ? {} : { baseUrl: row.base_url }),
    });
  }
  return {
    list: () => [...accounts.values()],
    upsert: (account) => {
      accounts.set(account.id, account);
    },
    remove: (id) => {
      accounts.delete(id);
    },
    rotation: () => "failover",
    setRotation: () => {},
    // No fallback model: an eval measures the model it was given, or fails.
    fallbackModel: () => undefined,
    setFallbackModel: () => {},
  };
}

async function variant(
  name: string,
  model: string,
  profileName: string | undefined,
  sessionJson: string | undefined,
): Promise<EvalVariant> {
  const session = sessionJson === undefined ? undefined : (JSON.parse(sessionJson) as EvalVariant["session"]);
  const label = [profileName, sessionJson].filter(Boolean).join(" ");
  const profile =
    profileName === undefined ? undefined : await findProfile(process.cwd(), homedir(), profileName);
  if (profileName !== undefined && profile === undefined)
    throw new Error(`No agent profile called "${profileName}".`);
  return {
    name: label === "" ? name : `${name} (${label})`,
    model,
    ...(profile === undefined ? {} : { profile }),
    ...(session === undefined ? {} : { session }),
  };
}

const variants = [await variant("A", modelA, values["a-profile"], values["a-session"])];
if (values.b || values["b-profile"] || values["b-session"])
  variants.push(await variant("B", values.b ?? modelA, values["b-profile"], values["b-session"]));

const wanted = values.tasks?.split(",").map((id) => id.trim());
const unknown = wanted?.filter((id) => !EVAL_TASKS.some((task) => task.id === id)) ?? [];
if (unknown.length > 0) {
  console.error(
    `Unknown tasks: ${unknown.join(", ")}. Known: ${EVAL_TASKS.map((task) => task.id).join(", ")}`,
  );
  process.exit(1);
}
const tasks = wanted ? EVAL_TASKS.filter((task) => wanted.includes(task.id)) : EVAL_TASKS;
const repeat = Math.max(1, Number(values.repeat ?? 1) || 1);

const llm = createLlm({ meta: readOnlyAccounts(values.logins ?? false), secrets: osSecretStore() });

if (values.estimate) {
  let total = 0;
  const [sample] = tasks;
  for (const each of variants) {
    if (sample === undefined) break;
    const first = await firstRequestTokens(llm, sample, each);
    const cost = estimateCost(llm, each.model, first, tasks.length * repeat);
    if (cost === undefined) {
      console.log(`${each.name} ${each.model}: no price in the catalog.`);
      continue;
    }
    total += cost.total;
    console.log(
      `${each.name} ${each.model}: first request ~${first} tokens, ~$${cost.perRun.toFixed(3)} per task, ~$${cost.total.toFixed(2)} for ${tasks.length * repeat} runs`,
    );
  }
  console.log(
    `Estimated total: ~$${total.toFixed(2)} (a rough guess: see ESTIMATE in packages/harness/src/eval/runner.ts).`,
  );
  process.exit(0);
}

const results = await runEval(llm, tasks, variants, {
  repeat,
  ...(values.keep ? { keep: true } : {}),
  ...(values.timeout ? { timeoutMs: Number(values.timeout) * 60_000 } : {}),
  onResult: (result) =>
    console.log(
      `${result.pass ? "pass" : "FAIL"}  ${result.task}  ${result.variant} #${result.attempt}  ${result.modelCalls} calls  $${result.costUsd.toFixed(3)}  ${(result.wallMs / 1000).toFixed(1)}s`,
    ),
});
console.log(`\n${evalTable(results)}`);
if (values.out) await writeFile(values.out, JSON.stringify(results, null, 2));
