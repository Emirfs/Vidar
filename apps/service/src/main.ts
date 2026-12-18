import { homedir } from "node:os";
import { join } from "node:path";
import { ENGINES } from "@vidar/engines";
import { createVidarEngine } from "@vidar/harness";
import { createLlm, memorySecretStore, osSecretStore } from "@vidar/llm";
import { DEFAULT_SERVICE_PORT } from "@vidar/protocol";
import packageJson from "../package.json" with { type: "json" };
import { openDatabase } from "./db.ts";
import { startDecisions } from "./decisions.ts";
import { defaultLogRoots, Ledger } from "./ledger.ts";
import { installTimestamps } from "./log.ts";
import { cacheDir, prepareDataDir, setting } from "./paths.ts";
import { configuredProjectRoots } from "./projects.ts";
import { seedIfEmpty } from "./seed.ts";
import { SERVICE_CHECKOUT, spawnSuccessor, updateCheckout, waitForPredecessor } from "./self-update.ts";
import { type RunningService, startService } from "./server.ts";
import { fakeLlm, loadFakeScript } from "./testing.ts";
import { refreshWebApp } from "./web-app.ts";

// Every line in `service.log` starts with its local time.
installTimestamps();

// A service restarted after an update (ADR 0044) waits for the one it replaces to let go of the port.
await waitForPredecessor(Number(setting("RESTART_AFTER")) || undefined);

const { dir: dataDir, db: dbPath, moved } = prepareDataDir();
for (const move of moved) console.log(`moved from the cockpit days: ${move}`);

const port = Number(setting("PORT") ?? DEFAULT_SERVICE_PORT);
const db = openDatabase(dbPath);
const fake = setting("FAKE_MODEL") === "1";
// Account secrets and the gateways' secrets (Telegram, WhatsApp Cloud API), in the OS credential store under service "vidar".
// A test Vidar (ADR 0042) keeps them in memory: the OS store is the real Vidar's, which a test must never touch.
const secrets = fake ? memorySecretStore() : osSecretStore();
// A test Vidar the tester bot runs (ADR 0042 §3A) answers from the tests' scripted fake model, with no account.
const accounts = fake
  ? fakeLlm({
      calls: [],
      script: loadFakeScript(setting("FAKE_SCRIPT")),
      offered: [{ ref: "fake/echo-1", provider: "fake", id: "echo-1", name: "Fake echo (test Vidar)" }],
    })
  : createLlm({
      meta: db.accounts,
      secrets,
      // Models the providers listed that the catalog lacks, offered again after a restart.
      modelCache: {
        read: () => db.getUiValue("discovered_models"),
        write: (value) => db.setUiValue("discovered_models", value),
      },
    });
const ledger = new Ledger(db, accounts, defaultLogRoots(homedir()));
// Every model call goes through the ledger: counted when it finishes, held back by a full budget.
const llm = ledger.meter(accounts);
// The loop's shadow decisions, only when the owner switched them on (VIDAR_DECISIONS); never in a test Vidar.
if (!fake) startDecisions(llm, dataDir);
// The service decides what each Vidar run gets beyond its folder (the Jira tools). The engine exists
// before the service, so it asks late; a run started while the service is still starting gets nothing extra.
let started: RunningService | undefined;
const service = startService({
  port,
  db,
  version: packageJson.version,
  engines: [createVidarEngine(llm, (run) => started?.runExtras(run) ?? {}), ...ENGINES],
  projectRoots: configuredProjectRoots(),
  llm,
  homeDir: homedir(),
  dataDir,
  cacheDir: cacheDir(),
  // Each ESP device's home folder (ADR 0035), outside the app's data so the owner can open it.
  deviceHomes: setting("DEVICE_HOMES") ?? join(homedir(), "Documents", "Vidar", "Devices"),
  ledger,
  secrets,
  // A test Vidar's web app runs on a port of its own; its data is sample data.
  loopbackOrigins: setting("ALLOW_ORIGINS") === "loopback",
  // Only the owner's service merges the retro's fixes on Vidar's repository (ADR 0050).
  retroWatch: !fake,
  // Vidar's own calls where tokscale reads Pi's sessions; it has no source of its own for Vidar.
  ...(fake ? {} : { piSessions: join(homedir(), ".pi", "agent", "sessions", "vidar") }),
  // Uncommitted work an update set aside in this checkout shows on Home until it is brought back.
  ...(fake ? {} : { checkout: SERVICE_CHECKOUT }),
  // A test Vidar runs from a worktree the tester bot keeps up to date; only the owner's service updates itself.
  selfUpdate: fake
    ? undefined
    : async (version) => {
        if ((await updateCheckout(version, { running: packageJson.version })) !== "restart") return;
        // Answer first, then hand over to a service on the new code.
        setTimeout(async () => {
          spawnSuccessor(Bun.main, dataDir);
          await service.stop();
          db.close();
          process.exit(0);
        }, 300);
      },
});
started = service;
// A test Vidar starts with sample data in a fresh data folder (ADR 0042 §3A).
if (setting("SEED") === "1") await seedIfEmpty(service.port, dataDir);
console.log(
  `Vidar service v${packageJson.version} listening on ws://127.0.0.1:${service.port} (data: ${dataDir})`,
);
// Phones get the web app built from this code, not the one built before an update (`web-app.ts`).
// A test Vidar's web app is served by its own dev server.
if (!fake) {
  const startedAt = Date.now();
  void refreshWebApp().then(
    (result) => {
      if (result === "built")
        console.log(`Built the web app for phones in ${Math.round((Date.now() - startedAt) / 1000)} s`);
    },
    (error: unknown) => console.warn("Building the web app for phones failed:", error),
  );
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await service.stop();
    db.close();
    process.exit(0);
  });
}
