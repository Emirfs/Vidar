/**
 * SolidCraft on this computer (ADR 0023). The pinned release's web build is downloaded once into
 * `solidcraft` in the computer's shared cache (`cacheDir`, `paths.ts`), for every service there, checked against its SHA-256 (the archive, then every file its `build.json` lists),
 * unpacked, and served on the loopback listener under `/cad/app/<version>/` next to the CAD pane's host page
 * (`/cad/host`, `cad-host.ts`). Its command-line program (`solidcraft-cli`, phase 5) comes the same way, the
 * first time a file is exported or brought in or the agent works with no window. Nothing of it is in the
 * repository.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";
import type { CadView } from "@vidar/protocol";
import { CAD_HOST_SCRIPT, cadHostPage } from "./cad-host.ts";

/** The SolidCraft release Vidar uses; pinned so an update never changes the editor by itself. */
export const SOLIDCRAFT_VERSION = "0.52.0";

export interface ReleaseFile {
  url: string;
  sha256: string;
  bytes: number;
}

/** The web build of the pinned release, as GitHub serves it (SHA256SUMS.txt of the release). */
export const SOLIDCRAFT_WEB: ReleaseFile = {
  url: `https://github.com/tangency-labs/solidcraft/releases/download/v${SOLIDCRAFT_VERSION}/solidcraft-web-${SOLIDCRAFT_VERSION}.zip`,
  sha256: "4908c2cb4408e8f2a626b5b2781a96e7726c42eb74ae292c63be3f5105d961da",
  bytes: 158_127_721,
};

/** The command-line program of the pinned release, per platform; checked like the web build. */
export interface CliRelease extends ReleaseFile {
  /** The archive's top folder and the program in it. */
  folder: string;
  exe: string;
}

export const SOLIDCRAFT_CLI: Partial<Record<string, CliRelease>> = {
  "win32-x64": {
    url: `https://github.com/tangency-labs/solidcraft/releases/download/v${SOLIDCRAFT_VERSION}/solidcraft-cli-${SOLIDCRAFT_VERSION}-windows-x64.zip`,
    sha256: "f4116ed0385ca3cb788ceba84bd01c0996685c0ca5dfeef20e6137d479909f85",
    bytes: 99_681_837,
    folder: `solidcraft-cli-${SOLIDCRAFT_VERSION}-windows-x64`,
    exe: "solidcraft-cli.exe",
  },
};

export const CAD_PATH = "/cad/";
const APP_PREFIX = `${CAD_PATH}app/${SOLIDCRAFT_VERSION}/`;
/** Written last into the unpacked build: its presence means every check passed. */
const VERIFIED = ".vidar-verified";

/**
 * Moves the checked builds and programs a data folder downloaded before the shared cache existed into it;
 * one the cache already holds is a second download, and goes. Returns the folders moved. Nothing unchecked
 * moves or goes, nothing is fetched.
 */
export function adoptDownloads(from: string, to: string): string[] {
  if (!existsSync(from) || normalize(from) === normalize(to)) return [];
  const moved: string[] = [];
  for (const name of readdirSync(from)) {
    if (!/^(web|cli)-/.test(name) || !existsSync(join(from, name, VERIFIED))) continue;
    if (existsSync(join(to, name, VERIFIED))) {
      rmSync(join(from, name), { recursive: true, force: true });
      continue;
    }
    mkdirSync(to, { recursive: true });
    rmSync(join(to, name), { recursive: true, force: true });
    try {
      renameSync(join(from, name), join(to, name));
    } catch {
      // Another drive: copy, then remove the old copy.
      cpSync(join(from, name), join(to, name), { recursive: true });
      rmSync(join(from, name), { recursive: true, force: true });
    }
    moved.push(name);
  }
  return moved;
}

/** Puts a checked folder in place, unless another service on the computer put a checked one there first. */
function settle(root: string, into: string): void {
  if (existsSync(join(into, VERIFIED))) return;
  rmSync(into, { recursive: true, force: true });
  try {
    renameSync(root, into);
  } catch (error) {
    if (!existsSync(join(into, VERIFIED))) throw error;
  }
}

export interface SolidCraftOptions {
  /** `<data>/solidcraft`. */
  dir: string;
  changed: () => void;
  fetch?: typeof fetch;
  web?: ReleaseFile;
  /** The command-line program for this platform; looked up in `SOLIDCRAFT_CLI` by default. */
  cli?: CliRelease | null;
  /** Unpacks a zip into a folder; the system `tar` (bsdtar on Windows) by default. */
  unpack?: (archive: string, into: string) => Promise<void>;
}

/**
 * The CSP of the editor's own files: everything from this origin, nothing from anywhere else. Every
 * ancestor counts for `frame-ancestors`, so the app that frames the host is named too.
 */
const appCsp = (origins: readonly string[]) =>
  [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' data: blob:",
    "worker-src 'self' blob:",
    `frame-ancestors 'self' ${origins.join(" ")}`.trim(),
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

async function systemUnpack(archive: string, into: string): Promise<void> {
  const tar =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "tar";
  const child = Bun.spawn([tar, "-xf", archive, "-C", into], { stdout: "ignore", stderr: "pipe" });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`Unpacking failed: ${stderr.trim() || `tar exited with ${code}`}`);
}

async function sha256File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

export class SolidCraft {
  readonly #options: SolidCraftOptions;
  readonly #web: ReleaseFile;
  readonly #cli: CliRelease | undefined;
  #cliState: CadView["cli"];
  #cliPending: Promise<string> | undefined;
  #state: CadView["state"];
  #progress: number | undefined;
  #error: string | undefined;
  #pending: Promise<void> | undefined;
  #lastReported = 0;

  constructor(options: SolidCraftOptions) {
    this.#options = options;
    this.#web = options.web ?? SOLIDCRAFT_WEB;
    this.#state = existsSync(join(this.webDir, VERIFIED)) ? "ready" : "missing";
    this.#cli =
      options.cli === null
        ? undefined
        : (options.cli ?? SOLIDCRAFT_CLI[`${process.platform}-${process.arch}`]);
    this.#cliState = !this.#cli ? "unsupported" : this.cliPath ? "ready" : "missing";
  }

  get cliDir(): string {
    return join(this.#options.dir, `cli-${SOLIDCRAFT_VERSION}`);
  }

  /** The command-line program, once downloaded and checked. */
  get cliPath(): string | undefined {
    if (!this.#cli || !existsSync(join(this.cliDir, VERIFIED))) return undefined;
    return join(this.cliDir, this.#cli.exe);
  }

  /** The command-line program, downloaded and checked the first time it is asked for. */
  prepareCli(): Promise<string> {
    const ready = this.cliPath;
    if (ready) return Promise.resolve(ready);
    const cli = this.#cli;
    if (!cli)
      return Promise.reject(
        new Error("SolidCraft's command-line program is offered for 64-bit Windows only."),
      );
    this.#cliPending ??= this.#installCli(cli).finally(() => {
      this.#cliPending = undefined;
    });
    return this.#cliPending;
  }

  async #installCli(cli: CliRelease): Promise<string> {
    const work = join(this.#options.dir, `install-${crypto.randomUUID()}`);
    this.#cliState = "downloading";
    this.#options.changed();
    try {
      mkdirSync(work, { recursive: true });
      const archive = join(work, "cli.zip");
      await this.#fetchTo(cli, archive, () => {});
      if ((await sha256File(archive)) !== cli.sha256)
        throw new Error(`The download does not match SolidCraft ${SOLIDCRAFT_VERSION}'s published checksum.`);
      const unpacked = join(work, "unpacked");
      mkdirSync(unpacked);
      await (this.#options.unpack ?? systemUnpack)(archive, unpacked);
      const root = join(unpacked, cli.folder);
      if (!existsSync(join(root, cli.exe))) throw new Error(`The download has no ${cli.exe}.`);
      await Bun.write(join(root, VERIFIED), `${SOLIDCRAFT_VERSION}\n`);
      settle(root, this.cliDir);
      this.#cliState = "ready";
      return join(this.cliDir, cli.exe);
    } catch (error) {
      this.#cliState = "failed";
      throw error;
    } finally {
      rmSync(work, { recursive: true, force: true });
      this.#options.changed();
    }
  }

  get webDir(): string {
    return join(this.#options.dir, `web-${SOLIDCRAFT_VERSION}`);
  }

  get ready(): boolean {
    return this.#state === "ready";
  }

  view(): CadView {
    return {
      version: SOLIDCRAFT_VERSION,
      state: this.#state,
      downloadBytes: this.#web.bytes,
      cli: this.#cliState,
      ...(this.#progress !== undefined && this.#state === "downloading" ? { progress: this.#progress } : {}),
      ...(this.#error ? { error: this.#error } : {}),
    };
  }

  /** Downloads, checks and unpacks the editor once; later calls wait for the same work. */
  prepare(): Promise<void> {
    if (this.#state === "ready") return Promise.resolve();
    this.#pending ??= this.#install().finally(() => {
      this.#pending = undefined;
    });
    return this.#pending;
  }

  async #install(): Promise<void> {
    const dir = this.#options.dir;
    const work = join(dir, `install-${crypto.randomUUID()}`);
    this.#set("downloading", undefined);
    try {
      mkdirSync(work, { recursive: true });
      const archive = join(work, "web.zip");
      await this.#fetchTo(this.#web, archive, (fraction) => this.#reportProgress(fraction));
      this.#set("unpacking", undefined);
      const digest = await sha256File(archive);
      if (digest !== this.#web.sha256)
        throw new Error(`The download does not match SolidCraft ${SOLIDCRAFT_VERSION}'s published checksum.`);
      const unpacked = join(work, "unpacked");
      mkdirSync(unpacked);
      await (this.#options.unpack ?? systemUnpack)(archive, unpacked);
      const root = join(unpacked, `solidcraft-web-${SOLIDCRAFT_VERSION}`);
      await this.#verifyBuild(root);
      await Bun.write(join(root, VERIFIED), `${SOLIDCRAFT_VERSION}\n`);
      settle(root, this.webDir);
      this.#set("ready", undefined);
    } catch (error) {
      this.#set("failed", error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  async #fetchTo(release: ReleaseFile, dest: string, progress: (fraction: number) => void): Promise<void> {
    const response = await (this.#options.fetch ?? fetch)(release.url, { redirect: "follow" });
    if (!response.ok || !response.body)
      throw new Error(`Downloading SolidCraft failed: GitHub answered ${response.status}.`);
    const total = Number(response.headers.get("content-length")) || release.bytes;
    const writer = Bun.file(dest).writer();
    let received = 0;
    try {
      for await (const chunk of response.body) {
        writer.write(chunk);
        received += chunk.byteLength;
        progress(Math.min(received / total, 1));
      }
    } finally {
      await writer.end();
    }
  }

  /** Every file the build lists must be there with its listed SHA-256. */
  async #verifyBuild(root: string): Promise<void> {
    const listing = Bun.file(join(root, "build.json"));
    if (!(await listing.exists())) throw new Error("The SolidCraft download has no build.json.");
    const build = (await listing.json()) as { files?: { file: string; sha256: string }[] };
    for (const entry of build.files ?? []) {
      const path = join(root, normalize(entry.file));
      if (!path.startsWith(root + sep) || !existsSync(path) || (await sha256File(path)) !== entry.sha256)
        throw new Error(`SolidCraft's ${entry.file} is missing or does not match its checksum.`);
    }
  }

  #set(state: CadView["state"], error: string | undefined): void {
    this.#state = state;
    this.#error = error;
    this.#progress = state === "downloading" ? 0 : undefined;
    this.#options.changed();
  }

  /** At most every 2 %, so a 150 MB download does not flood every window with state frames. */
  #reportProgress(fraction: number): void {
    this.#progress = fraction;
    if (fraction - this.#lastReported < 0.02 && fraction < 1) return;
    this.#lastReported = fraction;
    this.#options.changed();
  }

  /**
   * Answers `/cad/…`: the host page and its script, and the editor's files once it is here. `origins` are
   * the app origins that may frame the host and talk to it.
   */
  async serve(pathname: string, origins: readonly string[]): Promise<Response | undefined> {
    if (!pathname.startsWith(CAD_PATH)) return undefined;
    const common = {
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    };
    if (pathname === `${CAD_PATH}host`) {
      return new Response(cadHostPage(`${APP_PREFIX}index.html`, origins), {
        headers: {
          ...common,
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-src 'self'; frame-ancestors ${origins.join(" ") || "'none'"}; base-uri 'none'`,
        },
      });
    }
    if (pathname === `${CAD_PATH}host.js`) {
      return new Response(CAD_HOST_SCRIPT, {
        headers: { ...common, "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" },
      });
    }
    if (!pathname.startsWith(APP_PREFIX)) return new Response("Not found.", { status: 404 });
    if (!this.ready) return new Response("SolidCraft is not downloaded yet.", { status: 503 });
    let relative: string;
    try {
      relative = decodeURIComponent(pathname.slice(APP_PREFIX.length));
    } catch {
      return new Response("Not found.", { status: 404 });
    }
    // The editor's offline worker would cache this build for the whole origin: the pane needs none.
    if (relative === "" || relative === "sw.js" || relative.startsWith("."))
      return new Response("Not found.", { status: 404 });
    const root = this.webDir;
    const path = join(root, normalize(relative));
    if (!path.startsWith(root + sep) || !existsSync(path) || !statSync(path).isFile())
      return new Response("Not found.", { status: 404 });
    return new Response(Bun.file(path), {
      headers: {
        ...common,
        "content-security-policy": appCsp(origins),
        // The version is in the path, so a file never changes under its address; the page itself is asked
        // for again, so a change to its policy (the origins that may frame it) reaches it.
        "cache-control": relative === "index.html" ? "no-cache" : "public, max-age=31536000, immutable",
      },
    });
  }
}
