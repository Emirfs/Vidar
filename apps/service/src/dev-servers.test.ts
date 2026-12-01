import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DevServers, devScripts, packageManagerOf, urlIn } from "./dev-servers.ts";

let folder: string;
const servers = new DevServers(() => {});

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "cockpit-dev-"));
  writeFileSync(join(folder, "bun.lock"), "");
  writeFileSync(
    join(folder, "package.json"),
    JSON.stringify({
      scripts: {
        build: "tsc",
        lint: "biome check",
        dev: "bun serve.ts",
        "storybook:dev": "x",
        broken: "bun nope.ts",
      },
    }),
  );
  // A stand-in dev server: it prints its address the way Vite does, coloured, then keeps running.
  writeFileSync(
    join(folder, "serve.ts"),
    `console.log("  \\u001b[32m➜\\u001b[39m  \\u001b[1mLocal\\u001b[22m:   \\u001b[36mhttp://localhost:\\u001b[1m5173\\u001b[22m/\\u001b[39m");
console.error("warming up");
setInterval(() => {}, 1000);`,
  );
});

afterAll(async () => {
  await servers.stopAll();
  // The stopped processes let go of the folder a moment later.
  for (let attempt = 0; ; attempt++) {
    try {
      rmSync(folder, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt >= 50) throw error;
      await Bun.sleep(200);
    }
  }
});

test("a folder's scripts, likely dev servers first, with its package manager", () => {
  expect(packageManagerOf(folder)).toBe("bun");
  expect(devScripts(folder).scripts.map((s) => s.name)).toEqual([
    "dev",
    "storybook:dev",
    "build",
    "lint",
    "broken",
  ]);
  expect(devScripts(join(folder, "nowhere"))).toEqual({ manager: "npm", scripts: [] });
});

test("addresses dev servers print", () => {
  expect(urlIn("  ➜  Local:   http://localhost:5173/")).toBe("http://localhost:5173/");
  expect(urlIn("ready - started server on 0.0.0.0:3000, url: http://0.0.0.0:3000.")).toBe(
    "http://localhost:3000",
  );
  expect(urlIn("Listening on http://127.0.0.1:8080/app")).toBe("http://127.0.0.1:8080/app");
  expect(urlIn("see https://vitejs.dev/config")).toBeUndefined();
});

test("a dev server starts, says its address, keeps its output and stops", async () => {
  const started = servers.start(folder, "dev");
  expect(started).toMatchObject({ script: "dev", command: "bun run dev", status: "starting" });
  // Starting it again gives the same one.
  expect(servers.start(folder, "dev").id).toBe(started.id);
  const ready = await servers.ready(started.id, 20_000);
  expect(ready).toMatchObject({ status: "running", url: "http://localhost:5173/" });
  expect(servers.find(folder)?.id).toBe(started.id);
  await Bun.sleep(200);
  expect(servers.logs(started.id).join("\n")).toContain("warming up");
  servers.stop(started.id);
  const deadline = Date.now() + 10_000;
  while (servers.get(started.id)?.status === "running" && Date.now() < deadline) await Bun.sleep(100);
  expect(servers.get(started.id)?.status).toBe("exited");
  expect(() => servers.start(folder, "nope")).toThrow('There is no "nope" script');
}, 30_000);

test("a dev server that fails says so", async () => {
  const started = servers.start(folder, "broken");
  const ended = await servers.ready(started.id, 20_000);
  expect(ended.status).toBe("failed");
  expect(servers.logs(started.id).length).toBeGreaterThan(0);
}, 30_000);
