/**
 * Where voice's programs and models come from. Each is looked up on PATH first, then in cockpit's data
 * folder, and downloaded there on first use: whisper.cpp's `whisper-cli` (a pinned release), a whisper
 * model from Hugging Face, and a static ffmpeg. Downloads report how far they got.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { mustRun, type RunCommand, runCommand, VoiceError } from "./command.ts";

/** whisper.cpp models cockpit offers, multilingual, with their download size. */
const WHISPER_MODELS = {
  tiny: { megabytes: 75 },
  base: { megabytes: 142 },
  small: { megabytes: 466 },
  medium: { megabytes: 1_500 },
} as const;
export type WhisperModelSize = keyof typeof WHISPER_MODELS;

/** The whisper.cpp release cockpit downloads; pinned so an update never changes behaviour by itself. */
const WHISPER_RELEASE = "b5907";

/** 0–1 while the size is known, undefined while it is not. */
export type Progress = (fraction: number | undefined) => void;

export interface ToolboxOptions {
  /** cockpit's voice folder in the data dir: programs, models and scratch files live here. */
  dir: string;
  run?: RunCommand;
  fetch?: typeof fetch;
  platform?: NodeJS.Platform;
  arch?: string;
  /** PATH lookup; `Bun.which` by default. */
  which?: (name: string) => string | null;
  /** Fixed commands instead of looking them up (tests use stub programs). */
  ffmpeg?: string[];
  whisper?: string[];
  powershell?: string[];
  /** Where models are downloaded from. */
  modelUrl?: (size: WhisperModelSize) => string;
}

const modelUrl = (size: WhisperModelSize) =>
  `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${size}.bin`;

const exe = (platform: NodeJS.Platform, name: string) => (platform === "win32" ? `${name}.exe` : name);

/** Finds a file by name anywhere under `dir`. */
function findFile(dir: string, name: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return path;
    if (entry.isDirectory()) {
      const found = findFile(path, name);
      if (found) return found;
    }
  }
  return undefined;
}

export class Toolbox {
  readonly dir: string;
  readonly run: RunCommand;
  readonly #options: ToolboxOptions;
  readonly #platform: NodeJS.Platform;
  readonly #arch: string;
  /** One download per file at a time, however many callers wait for it. */
  readonly #pending = new Map<string, Promise<string>>();

  constructor(options: ToolboxOptions) {
    this.#options = options;
    this.dir = options.dir;
    this.run = options.run ?? runCommand;
    this.#platform = options.platform ?? process.platform;
    this.#arch = options.arch ?? process.arch;
  }

  #which(name: string): string | null {
    return (this.#options.which ?? ((n: string) => Bun.which(n)))(name);
  }

  /** PowerShell for Windows' own voices; undefined off Windows. Windows PowerShell, which has System.Speech. */
  powershell(): string[] | undefined {
    if (this.#options.powershell) return this.#options.powershell;
    if (this.#platform !== "win32") return undefined;
    const root = process.env.SystemRoot ?? "C:\\Windows";
    return [
      join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      "-NoProfile",
      "-NonInteractive",
    ];
  }

  /** ffmpeg, from PATH or the data folder, without downloading. */
  findFfmpeg(): string[] | undefined {
    if (this.#options.ffmpeg) return this.#options.ffmpeg;
    const onPath = this.#which("ffmpeg");
    if (onPath) return [onPath];
    const local = findFile(join(this.dir, "ffmpeg"), exe(this.#platform, "ffmpeg"));
    return local ? [local] : undefined;
  }

  findWhisper(): string[] | undefined {
    if (this.#options.whisper) return this.#options.whisper;
    const onPath = this.#which("whisper-cli");
    if (onPath) return [onPath];
    const local = findFile(join(this.dir, `whisper-${WHISPER_RELEASE}`), exe(this.#platform, "whisper-cli"));
    return local ? [local] : undefined;
  }

  modelPath(size: WhisperModelSize): string {
    return join(this.dir, "models", `ggml-${size}.bin`);
  }

  hasModel(size: WhisperModelSize): boolean {
    return existsSync(this.modelPath(size));
  }

  async ffmpeg(progress?: Progress): Promise<string[]> {
    const found = this.findFfmpeg();
    if (found) return found;
    const url = this.#ffmpegUrl();
    const binary = await this.#once("ffmpeg", () =>
      this.#install(url, join(this.dir, "ffmpeg"), exe(this.#platform, "ffmpeg"), progress),
    );
    return [binary];
  }

  async whisper(progress?: Progress): Promise<string[]> {
    const found = this.findWhisper();
    if (found) return found;
    const url = this.#whisperUrl();
    const binary = await this.#once("whisper", () =>
      this.#install(
        url,
        join(this.dir, `whisper-${WHISPER_RELEASE}`),
        exe(this.#platform, "whisper-cli"),
        progress,
      ),
    );
    return [binary];
  }

  async model(size: WhisperModelSize, progress?: Progress): Promise<string> {
    const path = this.modelPath(size);
    if (existsSync(path)) return path;
    return this.#once(`model:${size}`, async () => {
      mkdirSync(join(this.dir, "models"), { recursive: true });
      await this.download((this.#options.modelUrl ?? modelUrl)(size), path, progress);
      return path;
    });
  }

  /** Streams `url` into `dest` (through a `.part` file, so a broken download never looks finished). */
  async download(url: string, dest: string, progress?: Progress): Promise<void> {
    const response = await (this.#options.fetch ?? fetch)(url, { redirect: "follow" });
    if (!response.ok || !response.body)
      throw new VoiceError(`Downloading ${url} failed: the server answered ${response.status}.`);
    const total = Number(response.headers.get("content-length")) || undefined;
    const partial = `${dest}.part`;
    const writer = Bun.file(partial).writer();
    let received = 0;
    try {
      for await (const chunk of response.body) {
        writer.write(chunk);
        received += chunk.byteLength;
        progress?.(total ? Math.min(received / total, 1) : undefined);
      }
      await writer.end();
    } catch (error) {
      await Promise.resolve(writer.end()).catch(() => {});
      rmSync(partial, { force: true });
      throw new VoiceError(
        `Downloading ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (total !== undefined && statSync(partial).size !== total) {
      rmSync(partial, { force: true });
      throw new VoiceError(`Downloading ${url} stopped early.`);
    }
    renameSync(partial, dest);
  }

  #once(key: string, job: () => Promise<string>): Promise<string> {
    let pending = this.#pending.get(key);
    if (!pending) {
      pending = job().finally(() => this.#pending.delete(key));
      this.#pending.set(key, pending);
    }
    return pending;
  }

  /** Downloads an archive, unpacks it into `dir` and returns the path of `binary` inside it. */
  async #install(url: string, dir: string, binary: string, progress?: Progress): Promise<string> {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const archive = join(dir, url.split("/").at(-1) ?? "download");
    await this.download(url, archive, progress);
    // Windows 10 and later ship bsdtar, which also unpacks zip files.
    const tar =
      this.#platform === "win32"
        ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
        : "tar";
    await mustRun(this.run, [tar, "-xf", archive, "-C", dir], "Unpacking", 300_000);
    rmSync(archive, { force: true });
    const found = findFile(dir, binary);
    if (!found) throw new VoiceError(`The download from ${url} has no ${binary}.`);
    return found;
  }

  #whisperUrl(): string {
    const base = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_RELEASE}`;
    const key = `${this.#platform}-${this.#arch}`;
    const asset = {
      "win32-x64": "whisper-bin-x64.zip",
      "win32-arm64": "whisper-bin-win-cpu-arm64.zip",
      "linux-x64": "whisper-bin-ubuntu-x64.tar.gz",
      "linux-arm64": "whisper-bin-ubuntu-arm64.tar.gz",
    }[key];
    if (!asset)
      throw new VoiceError(
        "No whisper.cpp download for this system: install whisper-cli and put it on PATH.",
      );
    return `${base}/${asset}`;
  }

  #ffmpegUrl(): string {
    const base = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest";
    const key = `${this.#platform}-${this.#arch}`;
    const asset = {
      "win32-x64": "ffmpeg-master-latest-win64-lgpl.zip",
      "win32-arm64": "ffmpeg-master-latest-winarm64-lgpl.zip",
      "linux-x64": "ffmpeg-master-latest-linux64-lgpl.tar.xz",
      "linux-arm64": "ffmpeg-master-latest-linuxarm64-lgpl.tar.xz",
    }[key];
    if (!asset)
      throw new VoiceError("No ffmpeg download for this system: install ffmpeg and put it on PATH.");
    return `${base}/${asset}`;
  }
}
