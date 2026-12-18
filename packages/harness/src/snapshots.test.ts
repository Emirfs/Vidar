import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checkpoints, keptCheckpoints, setSnapshotRoot } from "./checkpoints.ts";
import { ShadowRepo, shadowSettled } from "./shadow.ts";

let base: string;
let folder: string;
let root: string;

const git = (args: string[], cwd: string) => {
  const out = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  return out.stdout.toString().trim();
};

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "vidar-snapshots-")));
  folder = join(base, "project");
  root = join(base, "data", "snapshots");
  await mkdir(folder);
  await writeFile(join(folder, "a.txt"), "alpha\n");
  setSnapshotRoot(root);
});

afterEach(async () => {
  setSnapshotRoot(undefined);
  // A background `git gc --auto` (`ShadowRepo.tidy`) holds the folders until it ends.
  await shadowSettled();
  await rm(base, { recursive: true, force: true });
});

/** A turn of `session` that runs `work` between its start and its end, as the engine drives it. */
async function turn(checkpoints: Checkpoints, number: number, work: () => Promise<void>) {
  await checkpoints.beginTurn(folder);
  await work();
  return checkpoints.endTurn(number);
}

/** The folder's first picture runs in the background; wait until it is there. */
async function pictured(): Promise<void> {
  const repo = new ShadowRepo(join(root, "repos"), folder);
  for (let tries = 0; !repo.pictured(); tries++) {
    if (tries > 200) throw new Error("the first picture never finished");
    await Bun.sleep(25);
  }
  // `pictured` turns true when the index is written; the picture's promise settles right after.
  await Bun.sleep(50);
}

describe.skipIf(!ShadowRepo.available())("persistent checkpoints", () => {
  test("a change the shell made shows in the checkpoint and is undone, after a restart too", async () => {
    // A plain folder: no git repository of its own.
    expect(existsSync(join(folder, ".git"))).toBe(false);
    const first = new Checkpoints(folder, "session-1");
    // The first turn in a folder takes its picture in the background and keeps only what tools write.
    expect(await turn(first, 1, async () => {})).toBeUndefined();
    await pictured();

    const checkpoint = await turn(first, 2, async () => {
      // Nothing calls beforeWrite: this is what a shell command does.
      await writeFile(join(folder, "a.txt"), "alpha\nbeta\n");
      await writeFile(join(folder, "made-by-shell.txt"), "new\n");
    });
    expect(
      checkpoint?.files.map(({ path, change, added, removed }) => ({ path, change, added, removed })),
    ).toEqual([
      { path: "a.txt", change: "modified", added: 1, removed: 0 },
      { path: "made-by-shell.txt", change: "added", added: 1, removed: 0 },
    ]);
    expect(keptCheckpoints("session-1")).toEqual([checkpoint?.id as string]);

    // A restart: the service sets the folder again and a new agent for the same session reads it.
    setSnapshotRoot(root);
    const later = new Checkpoints(folder, "session-1");
    const undone = await later.undo(checkpoint?.id as string);
    expect(undone.map((c) => c.id)).toEqual([checkpoint?.id as string]);
    expect(await readFile(join(folder, "a.txt"), "utf8")).toBe("alpha\n");
    expect(existsSync(join(folder, "made-by-shell.txt"))).toBe(false);
    expect(keptCheckpoints("session-1")).toEqual([]);
    await expect(later.undo(checkpoint?.id as string)).rejects.toThrow("already undone");
  });

  test("the folder's own git keeps its history, index and stash", async () => {
    git(["init", "-q"], folder);
    git(["-c", "user.email=t@t", "-c", "user.name=t", "add", "a.txt"], folder);
    git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "first"], folder);
    await writeFile(join(folder, "a.txt"), "staged\n");
    git(["add", "a.txt"], folder);
    const head = git(["rev-parse", "HEAD"], folder);
    const index = await readFile(join(folder, ".git", "index"));
    const checkpoints = new Checkpoints(folder, "session-2");
    await turn(checkpoints, 1, async () => {});
    await pictured();
    const checkpoint = await turn(checkpoints, 2, async () => {
      await writeFile(join(folder, "a.txt"), "changed by the agent\n");
    });
    await checkpoints.undo(checkpoint?.id as string);
    expect(await readFile(join(folder, "a.txt"), "utf8")).toBe("staged\n");
    expect(git(["rev-parse", "HEAD"], folder)).toBe(head);
    expect(await readFile(join(folder, ".git", "index"))).toEqual(index);
    expect(git(["stash", "list"], folder)).toBe("");
    expect(git(["status", "--porcelain"], folder)).toBe("M  a.txt");
  });

  test("ignored and big files stay out; a tool's change to an ignored file is still kept", async () => {
    await writeFile(join(folder, ".gitignore"), "secret.env\n");
    await writeFile(join(folder, "secret.env"), "KEY=1\n");
    await mkdir(join(folder, "node_modules", "x"), { recursive: true });
    await writeFile(join(folder, "node_modules", "x", "index.js"), "1\n");
    const checkpoints = new Checkpoints(folder, "session-3");
    await turn(checkpoints, 1, async () => {});
    await pictured();
    const checkpoint = await turn(checkpoints, 2, async () => {
      await writeFile(join(folder, "node_modules", "x", "index.js"), "2\n");
      await checkpoints.beforeWrite(join(folder, "secret.env"));
      await writeFile(join(folder, "secret.env"), "KEY=2\n");
    });
    expect(checkpoint?.files.map((file) => file.path)).toEqual(["secret.env"]);
    setSnapshotRoot(root);
    await new Checkpoints(folder, "session-3").undo(checkpoint?.id as string);
    expect(await readFile(join(folder, "secret.env"), "utf8")).toBe("KEY=1\n");
    expect(await readFile(join(folder, "node_modules", "x", "index.js"), "utf8")).toBe("2\n");
  });

  test("node_modules, build output and big files do not swell the store", async () => {
    await writeFile(join(folder, ".gitignore"), "dist/\n");
    const bulk = (megabytes: number) => new Uint8Array(megabytes * 1024 * 1024).fill(97);
    const checkpoints = new Checkpoints(folder, "session-6");
    await turn(checkpoints, 1, async () => {});
    await pictured();
    const checkpoint = await turn(checkpoints, 2, async () => {
      // What `npm install` and a build leave, and one file over the 8 MB limit, all by the shell.
      await mkdir(join(folder, "node_modules", "big"), { recursive: true });
      await writeFile(join(folder, "node_modules", "big", "blob.bin"), bulk(4));
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeFile(join(folder, "dist", "app.js"), bulk(4));
      await writeFile(join(folder, "video.raw"), bulk(9));
      await writeFile(join(folder, "a.txt"), "alpha\nsmall change\n");
    });
    expect(checkpoint?.files.map((file) => file.path)).toEqual(["a.txt"]);
    // 17 MB went into the folder; the store holds only a few small objects.
    const sizes = (dir: string): number =>
      readdirSync(dir, { withFileTypes: true }).reduce(
        (sum, entry) =>
          sum + (entry.isDirectory() ? sizes(join(dir, entry.name)) : statSync(join(dir, entry.name)).size),
        0,
      );
    expect(sizes(join(root, "repos"))).toBeLessThan(1024 * 1024);
  });

  test("undoing an earlier turn undoes the later ones first", async () => {
    const checkpoints = new Checkpoints(folder, "session-4");
    await turn(checkpoints, 1, async () => {});
    await pictured();
    const one = await turn(checkpoints, 2, async () => writeFile(join(folder, "a.txt"), "two\n"));
    const two = await turn(checkpoints, 3, async () => writeFile(join(folder, "a.txt"), "three\n"));
    const undone = await checkpoints.undo(one?.id as string);
    expect(undone.map((c) => c.id)).toEqual([two?.id as string, one?.id as string]);
    expect(await readFile(join(folder, "a.txt"), "utf8")).toBe("alpha\n");
  });
});

describe("without a snapshot folder", () => {
  test("checkpoints stay in memory and see only what tools write, as before", async () => {
    setSnapshotRoot(undefined);
    const checkpoints = new Checkpoints(folder, "session-5");
    const checkpoint = await turn(checkpoints, 1, async () => {
      await writeFile(join(folder, "shell.txt"), "unseen\n");
      await checkpoints.beforeWrite(join(folder, "a.txt"));
      await writeFile(join(folder, "a.txt"), "changed\n");
    });
    expect(checkpoint?.files.map((file) => file.path)).toEqual(["a.txt"]);
    await checkpoints.undo(checkpoint?.id as string);
    expect(await readFile(join(folder, "a.txt"), "utf8")).toBe("alpha\n");
    expect(existsSync(join(base, "data"))).toBe(false);
  });
});
