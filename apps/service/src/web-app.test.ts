import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refreshWebApp } from "./web-app.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
}

/** A checkout with an `apps/desktop` and a `packages` folder committed, ignoring builds as Vidar's does. */
function checkout(): string {
  const root = mkdtempSync(join(tmpdir(), "vidar-web-app-"));
  folders.push(root);
  mkdirSync(join(root, "apps", "desktop"), { recursive: true });
  mkdirSync(join(root, "packages", "protocol"), { recursive: true });
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, ".gitignore"), "node_modules/\ndist/\n");
  writeFileSync(join(root, "apps", "desktop", "main.tsx"), "v1\n");
  writeFileSync(join(root, "packages", "protocol", "index.ts"), "PROTOCOL_VERSION = 1\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "user.name", "Test");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  return root;
}

/** A build that writes the code it was built from into `index.html`, and counts its builds. */
function fakeBuild() {
  const calls: string[] = [];
  const build = async (root: string, outDir: string) => {
    calls.push(outDir);
    await mkdir(outDir, { recursive: true });
    const code = readFileSync(join(root, "packages", "protocol", "index.ts"), "utf8");
    await writeFile(join(outDir, "index.html"), code);
  };
  return { calls, build };
}

const indexOf = (root: string) => readFileSync(join(root, "apps", "desktop", "dist", "index.html"), "utf8");

test("builds once, and again only after the web app's code changed", async () => {
  const root = checkout();
  const { calls, build } = fakeBuild();
  expect(await refreshWebApp({ checkout: root, build })).toBe("built");
  expect(indexOf(root)).toBe("PROTOCOL_VERSION = 1\n");
  expect(await refreshWebApp({ checkout: root, build })).toBe("current");

  // A commit outside the web app's code does not build it again.
  writeFileSync(join(root, "README.md"), "notes\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "docs");
  expect(await refreshWebApp({ checkout: root, build })).toBe("current");
  expect(calls).toHaveLength(1);

  // An update that changes the protocol does.
  writeFileSync(join(root, "packages", "protocol", "index.ts"), "PROTOCOL_VERSION = 2\n");
  git(root, "commit", "-q", "-am", "protocol 2");
  expect(await refreshWebApp({ checkout: root, build })).toBe("built");
  expect(indexOf(root)).toBe("PROTOCOL_VERSION = 2\n");
  // The build folders it used are gone.
  expect(existsSync(join(root, "node_modules", ".vidar-web-next"))).toBe(false);
  expect(existsSync(join(root, "node_modules", ".vidar-web-old"))).toBe(false);
});

test("a build made before Vidar stamped its builds is built again", async () => {
  const root = checkout();
  mkdirSync(join(root, "apps", "desktop", "dist"));
  writeFileSync(join(root, "apps", "desktop", "dist", "index.html"), "old\n");
  expect(await refreshWebApp({ checkout: root, build: fakeBuild().build })).toBe("built");
  expect(indexOf(root)).toBe("PROTOCOL_VERSION = 1\n");
});

test("a failed build keeps the app that was served and tries again next time", async () => {
  const root = checkout();
  const { build } = fakeBuild();
  await refreshWebApp({ checkout: root, build });
  writeFileSync(join(root, "packages", "protocol", "index.ts"), "PROTOCOL_VERSION = 2\n");
  git(root, "commit", "-q", "-am", "protocol 2");

  const failing = async (_root: string, outDir: string) => {
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, "half.js"), "");
    throw new Error("vite: syntax error");
  };
  await expect(refreshWebApp({ checkout: root, build: failing })).rejects.toThrow("vite: syntax error");
  expect(indexOf(root)).toBe("PROTOCOL_VERSION = 1\n");
  expect(existsSync(join(root, "node_modules", ".vidar-web-next"))).toBe(false);

  expect(await refreshWebApp({ checkout: root, build })).toBe("built");
  expect(indexOf(root)).toBe("PROTOCOL_VERSION = 2\n");
});

test("outside a git checkout it says so instead of building", async () => {
  const root = mkdtempSync(join(tmpdir(), "vidar-web-app-"));
  folders.push(root);
  const { calls, build } = fakeBuild();
  await expect(refreshWebApp({ checkout: root, build })).rejects.toThrow("Reading the web app's code");
  expect(calls).toHaveLength(0);
});
