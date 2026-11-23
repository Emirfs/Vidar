/**
 * Detects app-test hosts on the service computer (packages/protocol/src/test-hosts.ts). Every check runs a
 * real, read-only command or file lookup with a short timeout; a host is `ready` only when that evidence is
 * there. Nothing is installed, started or simulated.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { TestHost } from "@cockpit/protocol";

const exec = promisify(execFile);
const TIMEOUT_MS = 10_000;

export interface TestHostProbe {
  platform: NodeJS.Platform;
  /** Resolves a program on PATH or in a known SDK folder. */
  which(program: string): string | undefined;
  /** Runs a program; resolves with stdout, rejects on failure or timeout. */
  run(program: string, args: string[]): Promise<string>;
  /** Names in a folder; empty when it does not exist. */
  list(folder: string): string[];
  env: Record<string, string | undefined>;
}

const sdkRoot = (env: TestHostProbe["env"]) =>
  env.ANDROID_HOME ??
  env.ANDROID_SDK_ROOT ??
  (env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Android", "Sdk") : join(homedir(), "Android", "Sdk"));

export const systemProbe: TestHostProbe = {
  platform: process.platform,
  which: (program) => Bun.which(program) ?? undefined,
  run: async (program, args) =>
    (await exec(program, args, { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 })).stdout,
  list: (folder) => (existsSync(folder) ? readdirSync(folder) : []),
  env: process.env,
};

/** `adb devices -l` lines: serial, then state, then key:value details. */
export function parseAdbDevices(output: string): { serial: string; state: string; model?: string }[] {
  return output
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const [serial, state, ...rest] = line.split(/\s+/);
      if (!serial || !state) return [];
      const model = rest.find((part) => part.startsWith("model:"))?.slice(6);
      return [{ serial, state, ...(model ? { model } : {}) }];
    });
}

export async function detectTestHosts(probe: TestHostProbe = systemProbe): Promise<TestHost[]> {
  const exe = probe.platform === "win32" ? ".exe" : "";
  const sdk = sdkRoot(probe.env);
  const find = (program: string, sdkPath: string) => {
    const inSdk = join(sdk, sdkPath, `${program}${exe}`);
    return (
      probe.which(program) ??
      (probe.list(join(sdk, sdkPath)).includes(`${program}${exe}`) ? inSdk : undefined)
    );
  };
  const hosts: TestHost[] = [];

  const adb = find("adb", "platform-tools");
  if (!adb) {
    hosts.push({
      kind: "android-device",
      state: "missing",
      detail: "adb is not installed. Install Android SDK platform-tools to reach a phone over USB.",
    });
  } else {
    let devices: ReturnType<typeof parseAdbDevices> = [];
    let failure: string | undefined;
    try {
      devices = parseAdbDevices(await probe.run(adb, ["devices", "-l"]));
    } catch {
      failure = "adb did not answer.";
    }
    const usable = devices.filter((d) => d.state === "device");
    const blocked = devices.filter((d) => d.state !== "device");
    hosts.push(
      usable.length
        ? {
            kind: "android-device",
            state: "ready",
            detail: usable.map((d) => `${d.serial}${d.model ? ` (${d.model})` : ""}`).join(", "),
          }
        : {
            kind: "android-device",
            state: "missing",
            detail:
              failure ??
              (blocked.length
                ? `Connected but not usable: ${blocked.map((d) => `${d.serial} is ${d.state}`).join(", ")}. Accept USB debugging on the phone.`
                : "adb found no device. Connect a phone with USB debugging on, or start an emulator."),
          },
    );
  }

  const emulator = find("emulator", "emulator");
  const avds = probe
    .list(join(probe.env.ANDROID_AVD_HOME ?? join(homedir(), ".android", "avd")))
    .filter((name) => name.endsWith(".avd"));
  hosts.push(
    !emulator
      ? {
          kind: "android-emulator",
          state: "missing",
          detail:
            "The Android emulator is not installed (SDK package `emulator`), and it needs hardware virtualization.",
        }
      : avds.length === 0
        ? {
            kind: "android-emulator",
            state: "missing",
            detail: "The emulator is installed but no virtual device exists.",
          }
        : {
            kind: "android-emulator",
            state: "ready",
            detail: avds.map((a) => a.replace(/\.avd$/, "")).join(", "),
          },
  );

  if (probe.platform !== "darwin") {
    hosts.push({
      kind: "ios-simulator",
      state: "missing",
      detail: "iOS simulators run only on macOS with Xcode.",
    });
  } else {
    const xcrun = probe.which("xcrun");
    let booted = "";
    try {
      booted = xcrun ? await probe.run(xcrun, ["simctl", "list", "devices", "booted"]) : "";
    } catch {
      booted = "";
    }
    const names = [...booted.matchAll(/^\s+(.+?) \([0-9A-F-]{36}\) \(Booted\)/gm)].map((m) => m[1]);
    hosts.push(
      names.length
        ? { kind: "ios-simulator", state: "ready", detail: names.join(", ") }
        : {
            kind: "ios-simulator",
            state: "missing",
            detail: xcrun ? "No simulator is booted." : "Xcode command line tools (xcrun) are not installed.",
          },
    );
  }

  if (probe.platform !== "win32") {
    hosts.push({
      kind: "desktop-isolated",
      state: "missing",
      detail: "Isolated desktop test sessions are only planned for Windows Sandbox.",
    });
  } else {
    const sandbox = join(probe.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsSandbox.exe");
    const present = probe
      .list(join(probe.env.SystemRoot ?? "C:\\Windows", "System32"))
      .includes("WindowsSandbox.exe");
    hosts.push(
      present
        ? { kind: "desktop-isolated", state: "ready", detail: sandbox }
        : {
            kind: "desktop-isolated",
            state: "missing",
            detail:
              "Windows Sandbox is not enabled (Windows Pro/Enterprise with virtualization). Tests never use your own desktop instead.",
          },
    );
  }
  return hosts;
}
