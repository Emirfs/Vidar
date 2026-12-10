/**
 * The update flow without Tauri: the updater and process plugins are stand-ins that record what was called,
 * so the order (service first, then the app) and the refusals can be checked.
 */
import { beforeEach, expect, mock, test } from "bun:test";

const calls: string[] = [];
let next: { version: string; body?: string } | null = null;

mock.module("./shortcuts.ts", () => ({ IN_TAURI: true }));
mock.module("@tauri-apps/api/app", () => ({ getVersion: async () => "0.2.0" }));
mock.module("@tauri-apps/plugin-process", () => ({
  relaunch: async () => {
    calls.push("relaunch");
  },
}));
mock.module("@tauri-apps/plugin-updater", () => ({
  check: async () =>
    next && {
      ...next,
      download: async () => {
        calls.push(`download ${next?.version}`);
      },
      install: async () => {
        calls.push("install");
      },
    },
}));

type Updater = typeof import("./updater.ts");
let updater: Updater;
let fresh = 0;

// Each test gets its own copy of the module, so one test's download or failure does not leak into the next.
beforeEach(async () => {
  calls.length = 0;
  updater = (await import(`./updater.ts?test=${++fresh}`)) as Updater;
});

function phase(): string {
  const update = updater.currentUpdate();
  if (update.phase === "ready") return `ready ${update.version}`;
  if (update.phase === "failed") return `failed${update.service ? " service" : ""}: ${update.error}`;
  return update.phase;
}

test("no newer release leaves the app as it is", async () => {
  next = null;
  await updater.checkForUpdate();
  expect(phase()).toBe("current");
  expect(calls).toEqual([]);
});

test("a newer release is downloaded, then waits for the owner", async () => {
  next = { version: "0.3.0" };
  await updater.checkForUpdate();
  expect(phase()).toBe("ready 0.3.0");
  expect(calls).toEqual(["download 0.3.0"]);
});

test("a service that refuses stops the install, and says why", async () => {
  next = { version: "0.3.0" };
  await updater.checkForUpdate();
  await updater.installUpdate(async (version) => {
    calls.push(`service ${version}`);
    return "The service's checkout is on 'work', not main.";
  });
  expect(calls).toEqual(["download 0.3.0", "service 0.3.0"]);
  expect(phase()).toBe("failed service: The service's checkout is on 'work', not main.");
});

test("the service moves first, then the app installs and restarts", async () => {
  next = { version: "0.3.0" };
  await updater.checkForUpdate();
  calls.length = 0;
  await updater.installUpdate(async (version) => {
    calls.push(`service ${version}`);
    return undefined;
  });
  expect(calls).toEqual(["service 0.3.0", "install", "relaunch"]);
});

test("without a service to reach, the app installs alone", async () => {
  next = { version: "0.3.1" };
  await updater.checkForUpdate();
  calls.length = 0;
  await updater.installUpdate();
  expect(calls).toEqual(["install", "relaunch"]);
});
