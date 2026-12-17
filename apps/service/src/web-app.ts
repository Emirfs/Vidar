/**
 * The built web app (`apps/desktop/dist`) that the remote listener serves to phones (ADR 0014) and the
 * look-only page serves to the tester bot. The service runs from a git checkout (ADR 0044): an update moves
 * the checkout's code, but git ignores `dist`, so a phone kept getting the app as it was last built, which
 * speaks an older protocol than the service and is refused ("Version mismatch").
 *
 * At start the service builds the web app again when the code it is built from (`apps/desktop` and
 * `packages` at the checkout's HEAD) is not the code the current build came from. It builds into a folder
 * beside it and swaps the two only once the build is whole, so the old app keeps being served meanwhile.
 */

import { existsSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SERVICE_CHECKOUT } from "./self-update.ts";

/** The built web app in the service's own checkout. */
export const WEB_ROOT = join(SERVICE_CHECKOUT, "apps", "desktop", "dist");

/** The file in a build that names the code it was built from. */
const STAMP = ".vidar-source";

export interface WebAppOptions {
  /** The repository folder; the service's own checkout by default. */
  checkout?: string;
  /** Builds the web app into `outDir`, emptying it first; Vite in `apps/desktop` by default. */
  build?: (checkout: string, outDir: string) => Promise<void>;
}

export type WebAppRefresh =
  /** The build already came from this code. */
  | "current"
  /** The web app was built again. */
  | "built";

/** The trees of `apps/desktop` and `packages` at HEAD: the web app's code as git knows it. */
async function sourceOf(checkout: string): Promise<string> {
  const child = Bun.spawn(["git", "-C", checkout, "rev-parse", "HEAD:apps/desktop", "HEAD:packages"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`Reading the web app's code in ${checkout}: ${err.trim() || out.trim()}`);
  return out.trim().split(/\s+/).join(" ");
}

async function viteBuild(checkout: string, outDir: string): Promise<void> {
  const child = Bun.spawn(
    [process.execPath, "x", "vite", "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "warn"],
    { cwd: join(checkout, "apps", "desktop"), stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`Building the web app failed: ${(err.trim() || out.trim()).slice(-2000)}`);
}

/** Builds `apps/desktop/dist` again when the checkout's web app code changed since it was built. */
export async function refreshWebApp(options: WebAppOptions = {}): Promise<WebAppRefresh> {
  const checkout = options.checkout ?? SERVICE_CHECKOUT;
  const webRoot = join(checkout, "apps", "desktop", "dist");
  const source = await sourceOf(checkout);
  const built = await readFile(join(webRoot, STAMP), "utf8").then(
    (text) => text.trim(),
    () => undefined,
  );
  if (built === source) return "current";

  // Both folders sit in `node_modules`, which git ignores, so an update never sees them as changes.
  const next = join(checkout, "node_modules", ".vidar-web-next");
  const old = join(checkout, "node_modules", ".vidar-web-old");
  await rm(next, { recursive: true, force: true });
  try {
    await (options.build ?? viteBuild)(checkout, next);
    await writeFile(join(next, STAMP), `${source}\n`);
    await rm(old, { recursive: true, force: true });
    if (existsSync(webRoot)) await rename(webRoot, old);
    try {
      await rename(next, webRoot);
    } catch (error) {
      if (existsSync(old)) await rename(old, webRoot);
      throw error;
    }
  } finally {
    await rm(next, { recursive: true, force: true });
    await rm(old, { recursive: true, force: true });
  }
  return "built";
}
