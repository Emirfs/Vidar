import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ENGINES } from "@cockpit/engines";
import { createCockpitEngine } from "@cockpit/harness";
import { createLlm, osSecretStore } from "@cockpit/llm";
import { DEFAULT_SERVICE_PORT } from "@cockpit/protocol";
import packageJson from "../package.json" with { type: "json" };
import { openDatabase } from "./db.ts";
import { defaultLogRoots, Ledger } from "./ledger.ts";
import { dataDir as resolveDataDir } from "./paths.ts";
import { projectRoots } from "./projects.ts";
import { startService } from "./server.ts";

const dataDir = resolveDataDir();
mkdirSync(dataDir, { recursive: true });

const port = Number(process.env.COCKPIT_PORT ?? DEFAULT_SERVICE_PORT);
const db = openDatabase(join(dataDir, "cockpit.db"));
// Account secrets and the gateways' secrets (Telegram, WhatsApp Cloud API), in the OS credential store under service "cockpit".
const secrets = osSecretStore();
const accounts = createLlm({ meta: db.accounts, secrets });
const ledger = new Ledger(db, accounts, defaultLogRoots(homedir()));
// Every model call goes through the ledger: counted when it finishes, held back by a full budget.
const llm = ledger.meter(accounts);
const service = startService({
  port,
  db,
  version: packageJson.version,
  engines: [createCockpitEngine(llm), ...ENGINES],
  projectRoots: projectRoots(),
  llm,
  homeDir: homedir(),
  dataDir,
  ledger,
  secrets,
});
console.log(
  `cockpit service v${packageJson.version} listening on ws://127.0.0.1:${service.port} (data: ${dataDir})`,
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await service.stop();
    db.close();
    process.exit(0);
  });
}
