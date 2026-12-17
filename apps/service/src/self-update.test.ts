import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareVersions,
  SET_ASIDE,
  SelfUpdateError,
  setAsideStashes,
  updateCheckout,
} from "./self-update.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function sh(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

/** An `origin` with a released `v0.2.0` one commit past where the service's clone stands. */
function setup(): { origin: string; checkout: string } {
  const root = mkdtempSync(join(tmpdir(), "vidar-self-update-"));
  folders.push(root);
  const origin = join(root, "origin");
  mkdirSync(join(origin, "apps"), { recursive: true });
  sh(origin, "init", "-q", "-b", "main");
  sh(origin, "config", "user.email", "test@example.invalid");
  sh(origin, "config", "user.name", "Test");
  writeFileSync(join(origin, "apps", "version.txt"), "0.1.0\n");
  sh(origin, "add", ".");
  sh(origin, "commit", "-q", "-m", "first");
  const checkout = join(root, "checkout");
  sh(root, "clone", "-q", origin, checkout);
  writeFileSync(join(origin, "apps", "version.txt"), "0.2.0\n");
  sh(origin, "commit", "-q", "-am", "release 0.2.0");
  sh(origin, "tag", "v0.2.0");
  return { origin, checkout };
}

const noInstall = async () => {};

test("versions compare by number, not by text", () => {
  expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
  expect(compareVersions("0.2.0", "0.2.0")).toBe(0);
  expect(compareVersions("0.1.9", "0.2.0")).toBeLessThan(0);
});

test("a release the service already runs needs nothing", async () => {
  const { checkout } = setup();
  expect(await updateCheckout("0.2.0", { checkout, running: "0.2.0", install: noInstall })).toBe("current");
  expect(sh(checkout, "describe", "--always")).not.toContain("v0.2.0");
});

test("the checkout fast-forwards to the release's tag and installs", async () => {
  const { checkout } = setup();
  let installed = "";
  const outcome = await updateCheckout("0.2.0", {
    checkout,
    running: "0.1.0",
    install: async (folder) => {
      installed = folder;
    },
  });
  expect(outcome).toBe("restart");
  expect(installed).toBe(checkout);
  expect(sh(checkout, "rev-parse", "HEAD")).toBe(sh(checkout, "rev-parse", "v0.2.0^{commit}"));
});

test("a checkout that already holds the release only restarts", async () => {
  const { checkout } = setup();
  sh(checkout, "pull", "-q", "--ff-only");
  const head = sh(checkout, "rev-parse", "HEAD");
  expect(await updateCheckout("0.2.0", { checkout, running: "0.1.0", install: noInstall })).toBe("restart");
  expect(sh(checkout, "rev-parse", "HEAD")).toBe(head);
});

test("uncommitted work under apps/ or packages/ is set aside in a stash for the release, then the update goes on", async () => {
  const { checkout } = setup();
  sh(checkout, "config", "user.email", "test@example.invalid");
  sh(checkout, "config", "user.name", "Test");
  writeFileSync(join(checkout, "apps", "version.txt"), "mine\n");
  writeFileSync(join(checkout, "apps", "new.txt"), "a bot's new file\n");

  expect(await updateCheckout("0.2.0", { checkout, running: "0.1.0", install: noInstall })).toBe("restart");
  expect(sh(checkout, "rev-parse", "HEAD")).toBe(sh(checkout, "rev-parse", "v0.2.0^{commit}"));
  expect(readFileSync(join(checkout, "apps", "version.txt"), "utf8").trim()).toBe("0.2.0");
  expect(existsSync(join(checkout, "apps", "new.txt"))).toBe(false);
  expect(await setAsideStashes(checkout)).toEqual([
    { stash: "stash@{0}", message: `${SET_ASIDE} to v0.2.0`, at: expect.any(String) },
  ]);
  // Nothing is lost: the stash holds the change and, in its untracked part, the new file.
  expect(sh(checkout, "show", "stash@{0}:apps/version.txt")).toBe("mine");
  expect(sh(checkout, "show", "stash@{0}^3:apps/new.txt")).toBe("a bot's new file");
});

test("another branch or local commits are never moved", async () => {
  const branch = setup();
  sh(branch.checkout, "switch", "-q", "-c", "work");
  await expect(
    updateCheckout("0.2.0", { checkout: branch.checkout, running: "0.1.0", install: noInstall }),
  ).rejects.toThrow(/'work', not main/);

  const ahead = setup();
  sh(ahead.checkout, "config", "user.email", "test@example.invalid");
  sh(ahead.checkout, "config", "user.name", "Test");
  writeFileSync(join(ahead.checkout, "notes.txt"), "local\n");
  sh(ahead.checkout, "add", ".");
  sh(ahead.checkout, "commit", "-q", "-m", "local");
  await expect(
    updateCheckout("0.2.0", { checkout: ahead.checkout, running: "0.1.0", install: noInstall }),
  ).rejects.toBeInstanceOf(SelfUpdateError);
});

test("a locally rewritten bun.lock never blocks the update and is left clean", async () => {
  const { origin, checkout } = setup();
  // The clone stands at a release that has a lock, and the next release changes it.
  writeFileSync(join(origin, "bun.lock"), "lock 0.3.0\n");
  sh(origin, "add", ".");
  sh(origin, "commit", "-q", "-m", "release 0.3.0");
  sh(origin, "tag", "v0.3.0");
  sh(checkout, "pull", "-q", "--ff-only", "origin", "v0.3.0");
  writeFileSync(join(origin, "bun.lock"), "lock 0.4.0\n");
  sh(origin, "commit", "-q", "-am", "release 0.4.0");
  sh(origin, "tag", "v0.4.0");
  writeFileSync(join(checkout, "bun.lock"), "rewritten by an earlier install\n");

  const outcome = await updateCheckout("0.4.0", {
    checkout,
    running: "0.3.0",
    install: async (folder) => writeFileSync(join(folder, "bun.lock"), "rewritten by this install\n"),
  });
  expect(outcome).toBe("restart");
  expect(sh(checkout, "rev-parse", "HEAD")).toBe(sh(checkout, "rev-parse", "v0.4.0^{commit}"));
  // Trimmed: git may check the file out with CRLF line ends.
  expect(readFileSync(join(checkout, "bun.lock"), "utf8").trim()).toBe("lock 0.4.0");
  expect(sh(checkout, "status", "--porcelain")).toBe("");
});

test("other uncommitted files the release changes are refused by name; unrelated ones stay", async () => {
  const modified = setup();
  writeFileSync(join(modified.origin, "README.md"), "first\n");
  sh(modified.origin, "add", ".");
  sh(modified.origin, "commit", "-q", "-m", "readme");
  sh(modified.origin, "tag", "-f", "v0.2.0");
  writeFileSync(join(modified.checkout, "README.md"), "mine\n");
  await expect(
    updateCheckout("0.2.0", { checkout: modified.checkout, running: "0.1.0", install: noInstall }),
  ).rejects.toThrow(/uncommitted changes to README\.md, which v0\.2\.0 also changes/);
  expect(readFileSync(join(modified.checkout, "README.md"), "utf8")).toBe("mine\n");

  const unrelated = setup();
  writeFileSync(join(unrelated.checkout, "notes.txt"), "local\n");
  expect(
    await updateCheckout("0.2.0", { checkout: unrelated.checkout, running: "0.1.0", install: noInstall }),
  ).toBe("restart");
  expect(readFileSync(join(unrelated.checkout, "notes.txt"), "utf8")).toBe("local\n");
});

test("a release that does not exist is refused", async () => {
  const { checkout } = setup();
  await expect(updateCheckout("0.3.0", { checkout, running: "0.1.0", install: noInstall })).rejects.toThrow(
    /Fetching v0.3.0/,
  );
});

test("the successor starts only once the service it replaces has ended, and logs to service.log", async () => {
  const root = mkdtempSync(join(tmpdir(), "vidar-successor-"));
  folders.push(root);
  const selfUpdate = join(import.meta.dir, "self-update.ts").replaceAll("\\", "/");
  // Stands in for the old service: starts its successor, lives on a little, then ends.
  writeFileSync(
    join(root, "old.ts"),
    `import { spawnSuccessor } from "${selfUpdate}";
spawnSuccessor(${JSON.stringify(join(root, "new.ts"))}, ${JSON.stringify(root)});
await Bun.write(${JSON.stringify(join(root, "old-ended"))}, String(Date.now() + 600));
await Bun.sleep(600);`,
  );
  // Stands in for the new service: waits for the old one, then notes when it started.
  writeFileSync(
    join(root, "new.ts"),
    `import { waitForPredecessor } from "${selfUpdate}";
await waitForPredecessor(Number(process.env.VIDAR_RESTART_AFTER));
console.log("successor up after", process.env.VIDAR_RESTART_AFTER);
await Bun.write(${JSON.stringify(join(root, "new-started"))}, String(Date.now()));`,
  );
  // Started apart from this test runner, as the sign-in launcher starts the service: a process Bun.spawn
  // starts takes its children down with it on Windows.
  const old = spawn(process.execPath, [join(root, "old.ts")], { detached: true, stdio: "ignore" });
  await new Promise((done) => old.once("exit", done));
  const read = (name: string) => (existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : "");
  for (let i = 0; i < 200 && !Number(read("new-started")); i++) await Bun.sleep(100);
  expect(Number(read("new-started"))).toBeGreaterThanOrEqual(Number(read("old-ended")) - 100);
  expect(read("service.log")).toContain(`successor up after ${old.pid}`);
}, 30_000);

// The sign-in launcher's own way: `cmd … >> service.log`, whose handle the service inherits and which
// nobody else may open for writing. The successor used to fail opening the log and never start. What a
// process under a console-less cmd prints does not reliably reach the file here, so only the start is
// checked.
test.if(process.platform === "win32")(
  "the successor starts when the old service's log is held by cmd's redirect",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "vidar-successor-"));
    folders.push(root);
    const selfUpdate = join(import.meta.dir, "self-update.ts").replaceAll("\\", "/");
    writeFileSync(
      join(root, "old.ts"),
      `import { spawnSuccessor } from "${selfUpdate}";
spawnSuccessor(${JSON.stringify(join(root, "new.ts"))}, ${JSON.stringify(root)});
await Bun.sleep(600);`,
    );
    writeFileSync(
      join(root, "new.ts"),
      `import { waitForPredecessor } from "${selfUpdate}";
await waitForPredecessor(Number(process.env.VIDAR_RESTART_AFTER));
await Bun.write(${JSON.stringify(join(root, "new-started"))}, String(Date.now()));`,
    );
    // A batch file holds the line, so no argument quoting stands between it and cmd.
    const start = join(root, "start.cmd");
    writeFileSync(
      start,
      `@"${process.execPath}" "${join(root, "old.ts")}" >> "${join(root, "service.log")}" 2>&1\r\n`,
    );
    const old = spawn("cmd", ["/d", "/c", start], { detached: true, windowsHide: true, stdio: "ignore" });
    await new Promise((done) => old.once("exit", done));
    const read = (name: string) =>
      existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : "";
    for (let i = 0; i < 200 && !read("new-started"); i++) await Bun.sleep(100);
    expect(read("new-started")).not.toBe("");
  },
  30_000,
);
