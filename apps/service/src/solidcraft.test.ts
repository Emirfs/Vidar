import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptDownloads, CAD_PATH, type ReleaseFile, SOLIDCRAFT_VERSION, SolidCraft } from "./solidcraft.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vidar-solidcraft-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sha256 = (data: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
const tar =
  process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

/** A zip shaped like SolidCraft's web build: `solidcraft-web-<version>/` with a build.json listing its files. */
async function fakeBuild(tamper = false): Promise<Uint8Array> {
  const source = join(dir, "source");
  const root = join(source, `solidcraft-web-${SOLIDCRAFT_VERSION}`);
  mkdirSync(join(root, "workers"), { recursive: true });
  const index = "<!doctype html><title>SolidCraft</title>";
  writeFileSync(join(root, "index.html"), tamper ? "changed" : index);
  writeFileSync(join(root, "app.wasm"), "wasm");
  writeFileSync(join(root, "sw.js"), "self.addEventListener('fetch', () => {})");
  writeFileSync(
    join(root, "build.json"),
    JSON.stringify({
      files: [
        { file: "index.html", sha256: sha256(index) },
        { file: "app.wasm", sha256: sha256("wasm") },
      ],
    }),
  );
  const zip = join(dir, "build.zip");
  const child = Bun.spawn([tar, "-a", "-cf", zip, "-C", source, `solidcraft-web-${SOLIDCRAFT_VERSION}`]);
  expect(await child.exited).toBe(0);
  const bytes = new Uint8Array(await Bun.file(zip).arrayBuffer());
  rmSync(source, { recursive: true, force: true });
  rmSync(zip);
  return bytes;
}

function solidcraft(bytes: Uint8Array, release?: Partial<ReleaseFile>) {
  let changed = 0;
  const instance = new SolidCraft({
    dir: join(dir, "solidcraft"),
    changed: () => changed++,
    web: { url: "https://example.test/web.zip", sha256: sha256(bytes), bytes: bytes.byteLength, ...release },
    fetch: (async () =>
      new Response(bytes, {
        headers: { "content-length": String(bytes.byteLength) },
      })) as unknown as typeof fetch,
  });
  return { instance, changes: () => changed };
}

const app = (path: string) => `${CAD_PATH}app/${SOLIDCRAFT_VERSION}/${path}`;

test("the editor is downloaded, checked, unpacked and then served with a closed CSP", async () => {
  const { instance, changes } = solidcraft(await fakeBuild());
  expect(instance.view()).toMatchObject({ state: "missing", version: SOLIDCRAFT_VERSION });
  expect((await instance.serve(app("index.html"), []))?.status).toBe(503);
  await instance.prepare();
  expect(instance.view().state).toBe("ready");
  expect(changes()).toBeGreaterThan(1);

  const index = await instance.serve(app("index.html"), []);
  expect(index?.status).toBe(200);
  expect(await index?.text()).toContain("SolidCraft");
  expect(index?.headers.get("content-security-policy")).toContain("connect-src 'self'");
  // The page is asked for again each time; the files it names never change under their address.
  expect(index?.headers.get("cache-control")).toBe("no-cache");
  expect((await instance.serve(app("app.wasm"), []))?.headers.get("cache-control")).toContain("immutable");
  // The offline worker, hidden files and paths out of the build are refused.
  expect((await instance.serve(app("sw.js"), []))?.status).toBe(404);
  expect((await instance.serve(app("../../secret.txt"), []))?.status).toBe(404);
  expect((await instance.serve(app("%2e%2e/%2e%2e/secret.txt"), []))?.status).toBe(404);
  expect((await instance.serve(app(".vidar-verified"), []))?.status).toBe(404);
  expect(await instance.serve("/elsewhere", [])).toBeUndefined();

  // A second service on the same folder finds it ready without downloading again.
  const again = new SolidCraft({ dir: join(dir, "solidcraft"), changed: () => {} });
  expect(again.ready).toBe(true);
});

test("a download that does not match the published checksum is refused and nothing is kept", async () => {
  const bytes = await fakeBuild();
  const { instance } = solidcraft(bytes, { sha256: "0".repeat(64) });
  await expect(instance.prepare()).rejects.toThrow("published checksum");
  expect(instance.view()).toMatchObject({ state: "failed" });
  expect(instance.ready).toBe(false);
});

test("a build whose files do not match its build.json is refused", async () => {
  const { instance } = solidcraft(await fakeBuild(true));
  await expect(instance.prepare()).rejects.toThrow("index.html is missing or does not match");
  expect(instance.view().state).toBe("failed");
});

test("the host page may be framed only by the app's origins and frames the editor in embed mode", async () => {
  const { instance } = solidcraft(await fakeBuild());
  const host = await instance.serve(`${CAD_PATH}host`, ["http://localhost:1420"]);
  expect(host?.headers.get("content-security-policy")).toContain("frame-ancestors http://localhost:1420");
  const page = (await host?.text()) ?? "";
  expect(page).toContain(`${app("index.html")}?embed=editor`);
  expect(page).toContain("http://localhost:1420");
  const script = await instance.serve(`${CAD_PATH}host.js`, []);
  expect(script?.headers.get("content-type")).toContain("javascript");
});

test("the command-line program is downloaded and checked the first time it is asked for", async () => {
  const source = join(dir, "cli-source");
  mkdirSync(join(source, "solidcraft-cli-x"), { recursive: true });
  writeFileSync(join(source, "solidcraft-cli-x", "solidcraft-cli.exe"), "program");
  const zip = join(dir, "cli.zip");
  expect(await Bun.spawn([tar, "-a", "-cf", zip, "-C", source, "solidcraft-cli-x"]).exited).toBe(0);
  const bytes = new Uint8Array(await Bun.file(zip).arrayBuffer());
  const cli = { url: "https://example.test/cli.zip", sha256: sha256(bytes), bytes: bytes.byteLength };
  const fetcher = (async () => new Response(bytes)) as unknown as typeof fetch;
  const instance = new SolidCraft({
    dir: join(dir, "solidcraft"),
    changed: () => {},
    fetch: fetcher,
    cli: { ...cli, folder: "solidcraft-cli-x", exe: "solidcraft-cli.exe" },
  });
  expect(instance.view().cli).toBe("missing");
  const path = await instance.prepareCli();
  expect(readFileSync(path, "utf8")).toBe("program");
  expect(instance.view().cli).toBe("ready");

  const tampered = new SolidCraft({
    dir: join(dir, "other"),
    changed: () => {},
    fetch: fetcher,
    cli: { ...cli, sha256: "0".repeat(64), folder: "solidcraft-cli-x", exe: "solidcraft-cli.exe" },
  });
  await expect(tampered.prepareCli()).rejects.toThrow("published checksum");
  expect(tampered.view().cli).toBe("failed");
  const none = new SolidCraft({ dir: join(dir, "none"), changed: () => {}, cli: null });
  expect(none.view().cli).toBe("unsupported");
  await expect(none.prepareCli()).rejects.toThrow("64-bit Windows");
});

test("builds a data folder downloaded before move into the shared cache once, checked ones only", () => {
  const old = join(dir, "data", "solidcraft");
  const cache = join(dir, "cache", "solidcraft");
  mkdirSync(join(old, `web-${SOLIDCRAFT_VERSION}`), { recursive: true });
  writeFileSync(join(old, `web-${SOLIDCRAFT_VERSION}`, ".vidar-verified"), SOLIDCRAFT_VERSION);
  writeFileSync(join(old, `web-${SOLIDCRAFT_VERSION}`, "index.html"), "editor");
  mkdirSync(join(old, `cli-${SOLIDCRAFT_VERSION}`), { recursive: true });
  mkdirSync(join(old, "sessions"), { recursive: true });

  expect(adoptDownloads(old, cache)).toEqual([`web-${SOLIDCRAFT_VERSION}`]);
  expect(readFileSync(join(cache, `web-${SOLIDCRAFT_VERSION}`, "index.html"), "utf8")).toBe("editor");
  expect(existsSync(join(old, `web-${SOLIDCRAFT_VERSION}`))).toBe(false);
  // Unchecked downloads and the data folder's own sessions stay where they are.
  expect(existsSync(join(old, `cli-${SOLIDCRAFT_VERSION}`))).toBe(true);
  expect(existsSync(join(old, "sessions"))).toBe(true);
  expect(adoptDownloads(old, cache)).toEqual([]);

  // A second data folder that downloaded it too: the cache has it, so that copy goes.
  const other = join(dir, "other", "solidcraft");
  mkdirSync(join(other, `web-${SOLIDCRAFT_VERSION}`), { recursive: true });
  writeFileSync(join(other, `web-${SOLIDCRAFT_VERSION}`, ".vidar-verified"), SOLIDCRAFT_VERSION);
  expect(adoptDownloads(other, cache)).toEqual([]);
  expect(existsSync(join(other, `web-${SOLIDCRAFT_VERSION}`))).toBe(false);

  const ready = new SolidCraft({ dir: cache, changed: () => {}, cli: null });
  expect(ready.ready).toBe(true);
});
