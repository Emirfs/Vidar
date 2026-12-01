/**
 * Starts the service when the user signs in to Windows, with no window: a small VBScript in the
 * user's Startup folder launches Bun hidden and appends its output to `service.log` in the data folder.
 *
 *   bun run service:autostart install | uninstall | status
 *
 * Per-user and reversible: no admin rights, no registry, no scheduled task.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { dataDir } from "./paths.ts";

if (process.platform !== "win32") {
  console.error("Autostart is only implemented for Windows.");
  process.exit(1);
}

const appData = process.env.APPDATA;
if (!appData) {
  console.error("APPDATA is not set; cannot find the Startup folder.");
  process.exit(1);
}

const startup = join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
const launcher = join(startup, "vidar-service.vbs");
/** The launcher written while the product was called `cockpit` (ADR 0030); replaced on install. */
const legacyLauncher = join(startup, "cockpit-service.vbs");
const entry = resolve(import.meta.dir, "main.ts");
const log = join(dataDir(), "service.log");

// VBScript strings escape a quote by doubling it.
const q = (path: string) => `""${path}""`;
// cmd /s strips the outer quote pair after /c; the quotes around each path must survive.
const script = `' Starts the Vidar service at sign-in. Remove with: bun run service:autostart uninstall
CreateObject("WScript.Shell").Run "cmd /d /s /c ""${q(process.execPath)} ${q(entry)} >> ${q(log)} 2>&1""", 0, False
`;

switch (process.argv[2]) {
  case "install":
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(launcher, script);
    rmSync(legacyLauncher, { force: true });
    console.log(`Installed: ${launcher}\nThe service starts at your next sign-in; logs go to ${log}.`);
    break;
  case "uninstall":
    rmSync(launcher, { force: true });
    rmSync(legacyLauncher, { force: true });
    console.log("Removed the autostart entry. A running service keeps running until you stop it.");
    break;
  case "status":
    if (existsSync(launcher)) console.log(`Installed: ${launcher}`);
    else if (existsSync(legacyLauncher))
      console.log(`Installed under the old name: ${legacyLauncher}. Run install once to replace it.`);
    else console.log("Not installed.");
    break;
  default:
    console.error("Usage: bun run service:autostart install | uninstall | status");
    process.exit(1);
}
