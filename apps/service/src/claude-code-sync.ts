/**
 * Claude Code followed live (ADR 0029 §4): with the owner's switch on, the service brings new Claude Code
 * work in by itself. It reads all of `~/.claude` when it starts and every `SCAN_MS`, and watches the
 * `projects` folder so a session that goes on in Claude Code is kept up to date a moment after Claude Code
 * writes to it. With its memories on, each read and each session that changed is handed to the memory
 * distillation (`onScanned`, `onSession`; ADR 0047). Off by default; the setting lives in `ui_state`.
 */
import { type FSWatcher, readFileSync, watch } from "node:fs";
import { basename, join } from "node:path";
import { type ClaudeCodeSyncSettings, OWNER_USER_ID } from "@vidar/protocol";
import type { ChatImports } from "./chat-imports.ts";
import { readSession } from "./claude-code-import.ts";
import type { ServiceDatabase } from "./db.ts";
import type { Memories } from "./memory.ts";

const KEY = "claude-code-sync";
/** A whole read again, for what the watcher missed. */
export const SCAN_MS = 10 * 60_000;
/** Claude Code writes a turn in bursts: a file is read once it has been quiet this long. */
const QUIET_MS = 800;

export class ClaudeCodeSync {
  #watcher: FSWatcher | undefined;
  #first: ReturnType<typeof setTimeout> | undefined;
  #scan: ReturnType<typeof setInterval> | undefined;
  readonly #pending = new Map<string, ReturnType<typeof setTimeout>>();
  /** A whole read finished, with memories on. */
  onScanned?: () => void;
  /** A session gained messages while followed, with memories on. */
  onSession?: (sessionId: string) => void;

  constructor(
    private readonly db: ServiceDatabase,
    private readonly imports: ChatImports,
    private readonly memories: Memories,
    /** Claude Code's folder (`~/.claude`, or `CLAUDE_CONFIG_DIR`). */
    private readonly root: string,
    /** The setting changed: owner windows get it with the state. */
    private readonly changed: () => void,
  ) {}

  settings(): ClaudeCodeSyncSettings {
    const stored = this.db.getUiValue(KEY) as Partial<ClaudeCodeSyncSettings> | undefined;
    return {
      on: stored?.on === true,
      model: typeof stored?.model === "string" ? stored.model : "",
      memories: stored?.memories !== false,
    };
  }

  /** Saves the owner's switch; turning it on reads everything once and starts watching. */
  set(settings: ClaudeCodeSyncSettings): void {
    if (settings.on)
      // Refuses a model that is not `provider/model` before anything is saved.
      this.imports.claudeCode(
        OWNER_USER_ID,
        { dryRun: true, model: settings.model },
        this.root,
        this.memories,
      );
    this.db.setUiValue(KEY, settings);
    this.stop();
    this.start();
    this.changed();
  }

  start(): void {
    const settings = this.settings();
    if (!settings.on) return;
    this.#first = setTimeout(() => this.scan(), 0);
    this.#scan = setInterval(() => this.scan(), SCAN_MS);
    try {
      this.#watcher = watch(join(this.root, "projects"), { recursive: true }, (_event, name) => {
        if (name) this.#touched(String(name));
      });
      // A watcher that fails later (the folder removed) leaves the scans to catch up.
      this.#watcher.on("error", () => {
        this.#watcher?.close();
        this.#watcher = undefined;
      });
    } catch {
      // No folder yet: the scans pick it up once Claude Code makes it.
    }
  }

  stop(): void {
    this.#watcher?.close();
    this.#watcher = undefined;
    clearTimeout(this.#first);
    this.#first = undefined;
    clearInterval(this.#scan);
    this.#scan = undefined;
    for (const timer of this.#pending.values()) clearTimeout(timer);
    this.#pending.clear();
  }

  /** Everything again: sessions written since, and memory files that changed. */
  scan(): void {
    const settings = this.settings();
    if (!settings.on) return;
    try {
      this.imports.claudeCode(
        OWNER_USER_ID,
        { dryRun: false, model: settings.model, memories: settings.memories },
        this.root,
        this.memories,
      );
    } catch {
      // A folder that cannot be read now is tried again at the next scan.
      return;
    }
    if (settings.memories) this.onScanned?.();
  }

  /**
   * A file under `projects` changed (`relative` to it). A session file (`<folder>/<id>.jsonl`) is read on
   * its own and followed; a memory file reads everything, as memories need their project's folder.
   */
  fileChanged(relative: string): void {
    const settings = this.settings();
    if (!settings.on) return;
    const parts = relative.split(/[\\/]/);
    if (parts.length === 2 && parts[1]?.endsWith(".jsonl")) {
      try {
        const id = basename(parts[1], ".jsonl");
        const session = readSession(
          id,
          readFileSync(join(this.root, "projects", relative), "utf8"),
          parts[0],
        );
        if (
          session &&
          this.imports.followSession(OWNER_USER_ID, session, settings.model) &&
          settings.memories
        )
          this.onSession?.(id);
      } catch {
        // Gone or locked for a moment: the next write or scan reads it.
      }
    } else if (parts.length === 3 && parts[1] === "memory" && parts[2]?.endsWith(".md")) {
      this.scan();
    }
  }

  #touched(relative: string): void {
    const parts = relative.split(/[\\/]/);
    // Every change in a memory folder (the folder's own events too) waits for one read of everything.
    const memory = parts[1] === "memory";
    if (!memory && !(parts.length === 2 && parts[1]?.endsWith(".jsonl"))) return;
    const key = memory ? "memory" : relative;
    clearTimeout(this.#pending.get(key));
    this.#pending.set(
      key,
      setTimeout(() => {
        this.#pending.delete(key);
        if (memory) this.scan();
        else this.fileChanged(relative);
      }, QUIET_MS),
    );
  }
}
