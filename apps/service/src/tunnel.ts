/**
 * Ways to reach the remote listener from outside this network with HTTPS (browsers allow the microphone
 * only on HTTPS pages, and Meta's webhook needs it too), without opening a port on the router:
 *
 * - **Tailscale** (recommended): `tailscale serve` publishes the listener inside the user's own tailnet as
 *   `https://<machine>.<tailnet>.ts.net`, reachable only by the user's own devices. cockpit shows the
 *   command; it changes Tailscale's settings, so the user runs it.
 * - **Cloudflare quick tunnel**: `cloudflared tunnel --url` gives a random public `trycloudflare.com`
 *   address while it runs. cockpit starts and stops it on request. The address is public: only the pairing
 *   page and signed webhooks answer without a device token.
 *
 * Neither program is ever installed by cockpit; both are found on PATH or in their usual install folders.
 */
import { existsSync } from "node:fs";
import type { TunnelState } from "@cockpit/protocol";
import type { Subprocess } from "bun";

/** How long cloudflared may take to print its address. */
const START_TIMEOUT_MS = 45_000;
const QUICK_TUNNEL_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

export interface TunnelOptions {
  /** Fixed commands (tests use stubs), or null for "not installed"; looked up otherwise. */
  cloudflared?: string[] | null;
  tailscale?: string[] | null;
}

function find(name: string, windowsPaths: readonly string[]): string[] | undefined {
  const onPath = Bun.which(name);
  if (onPath) return [onPath];
  if (process.platform !== "win32") return undefined;
  const found = windowsPaths.find((path) => existsSync(path));
  return found ? [found] : undefined;
}

export class Tunnels {
  readonly #cloudflared: string[] | undefined;
  readonly #tailscale: string[] | undefined;
  readonly #changed: () => void;
  #process: Subprocess | undefined;
  #state: TunnelState = "off";
  #url: string | undefined;
  #error: string | undefined;
  #dnsName: string | undefined;
  #stopped = false;

  constructor(options: TunnelOptions, changed: () => void) {
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    this.#cloudflared =
      options.cloudflared === null
        ? undefined
        : (options.cloudflared ??
          find("cloudflared", [
            `${programFilesX86}\\cloudflared\\cloudflared.exe`,
            `${programFiles}\\cloudflared\\cloudflared.exe`,
          ]));
    this.#tailscale =
      options.tailscale === null
        ? undefined
        : (options.tailscale ?? find("tailscale", [`${programFiles}\\Tailscale\\tailscale.exe`]));
    this.#changed = () => {
      if (!this.#stopped) changed();
    };
  }

  /** Asks Tailscale, in the background, for this machine's MagicDNS name. */
  start(): void {
    const tailscale = this.#tailscale;
    if (!tailscale) return;
    const proc = Bun.spawn([...tailscale, "status", "--json"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
      timeout: 10_000,
    });
    void new Response(proc.stdout)
      .json()
      .then((value) => {
        const status = value as { BackendState?: string; Self?: { DNSName?: string } };
        const name = status.BackendState === "Running" ? status.Self?.DNSName?.replace(/\.$/, "") : undefined;
        if (name) {
          this.#dnsName = name;
          this.#changed();
        }
      })
      .catch(() => {});
  }

  /** `target` is the remote listener's local address, e.g. `http://127.0.0.1:7421`. */
  view(target: string) {
    return {
      cloudflared: {
        installed: this.#cloudflared !== undefined,
        state: this.#state,
        ...(this.#url ? { url: this.#url } : {}),
        ...(this.#error ? { error: this.#error } : {}),
      },
      tailscale: {
        installed: this.#tailscale !== undefined,
        ...(this.#dnsName ? { dnsName: this.#dnsName } : {}),
        command: `tailscale serve --bg ${target}`,
      },
    };
  }

  /** The public address while a tunnel is up. */
  url(): string | undefined {
    return this.#state === "on" ? this.#url : undefined;
  }

  /** Tailscale's HTTPS address for this machine, once `tailscale serve` publishes the listener. */
  tailnetUrl(): string | undefined {
    return this.#dnsName ? `https://${this.#dnsName}` : undefined;
  }

  /** Starts Cloudflare's quick tunnel to `target`; the address appears in the view once cloudflared prints it. */
  startCloudflared(target: string): void {
    const cloudflared = this.#cloudflared;
    if (!cloudflared) throw new Error("cloudflared is not installed.");
    if (this.#process) return;
    this.#state = "starting";
    this.#url = undefined;
    this.#error = undefined;
    const proc = Bun.spawn([...cloudflared, "tunnel", "--no-autoupdate", "--url", target], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
      windowsHide: true,
    });
    this.#process = proc;
    this.#changed();
    const timer = setTimeout(() => {
      if (this.#process !== proc || this.#state !== "starting") return;
      this.#fail(proc, "cloudflared did not report an address in time.");
    }, START_TIMEOUT_MS);
    let lastLine = "";
    void (async () => {
      const decoder = new TextDecoder();
      let buffered = "";
      for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) {
        buffered += decoder.decode(chunk, { stream: true });
        const lines = buffered.split(/\r?\n/);
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) lastLine = line.trim();
          const url = QUICK_TUNNEL_URL.exec(line)?.[0];
          if (url && this.#process === proc && this.#state === "starting") {
            clearTimeout(timer);
            this.#state = "on";
            this.#url = url;
            this.#changed();
          }
        }
      }
    })().catch(() => {});
    void proc.exited.then((code) => {
      clearTimeout(timer);
      if (this.#process !== proc) return;
      this.#process = undefined;
      this.#state = "error";
      this.#url = undefined;
      this.#error = `cloudflared stopped (exit ${code})${lastLine ? `: ${lastLine.replace(/^\S+\s+(?:ERR|INF|WRN)\s+/, "")}` : "."}`;
      this.#changed();
    });
  }

  stopCloudflared(): void {
    const proc = this.#process;
    this.#process = undefined;
    this.#state = "off";
    this.#url = undefined;
    this.#error = undefined;
    proc?.kill();
    this.#changed();
  }

  stop(): void {
    this.#stopped = true;
    this.#process?.kill();
    this.#process = undefined;
  }

  #fail(proc: Subprocess, error: string): void {
    this.#process = undefined;
    this.#state = "error";
    this.#url = undefined;
    this.#error = error;
    proc.kill();
    this.#changed();
  }
}
