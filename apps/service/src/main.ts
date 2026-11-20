import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SERVICE_PORT } from "@cockpit/protocol";
import packageJson from "../package.json" with { type: "json" };
import { openDatabase } from "./db.ts";
import { startService } from "./server.ts";

const dataDir =
  process.env.COCKPIT_DATA_DIR ??
  (process.platform === "win32" && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, "cockpit")
    : join(homedir(), ".local", "share", "cockpit"));
mkdirSync(dataDir, { recursive: true });

const port = Number(process.env.COCKPIT_PORT ?? DEFAULT_SERVICE_PORT);
const db = openDatabase(join(dataDir, "cockpit.db"));
const service = startService({ port, db, version: packageJson.version });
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
