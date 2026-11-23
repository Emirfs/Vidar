import { expect, test } from "bun:test";
import { detectTestHosts, parseAdbDevices, type TestHostProbe } from "./test-hosts.ts";

/** A computer whose tools, folders and command output are given; anything else is absent. */
function machine(options: {
  platform: NodeJS.Platform;
  path?: Record<string, string>;
  folders?: Record<string, string[]>;
  output?: Record<string, string | Error>;
}): TestHostProbe {
  return {
    platform: options.platform,
    which: (program) => options.path?.[program],
    list: (folder) => options.folders?.[folder.replaceAll("\\", "/")] ?? [],
    run: async (program, args) => {
      const out = options.output?.[`${program.replaceAll("\\", "/")} ${args.join(" ")}`];
      if (out === undefined || out instanceof Error) throw out ?? new Error("not found");
      return out;
    },
    env: { ANDROID_HOME: "/sdk", ANDROID_AVD_HOME: "/avd", SystemRoot: "/win" },
  };
}

test("adb's device list keeps the state and model of each line", () => {
  expect(
    parseAdbDevices(
      "List of devices attached\nR58M123 device usb:1-1 product:x model:SM_G991B\nemulator-5554 unauthorized\n\n",
    ),
  ).toEqual([
    { serial: "R58M123", state: "device", model: "SM_G991B" },
    { serial: "emulator-5554", state: "unauthorized" },
  ]);
});

test("a host is ready only with evidence; otherwise it says what is missing", async () => {
  const windowsWithoutHosts = await detectTestHosts(
    machine({
      platform: "win32",
      folders: { "/sdk/platform-tools": ["adb.exe"] },
      output: { "/sdk/platform-tools/adb.exe devices -l": "List of devices attached\n\n" },
    }),
  );
  expect(windowsWithoutHosts.map((h) => [h.kind, h.state])).toEqual([
    ["android-device", "missing"],
    ["android-emulator", "missing"],
    ["ios-simulator", "missing"],
    ["desktop-isolated", "missing"],
  ]);
  expect(windowsWithoutHosts[0]?.detail).toContain("adb found no device");
  expect(windowsWithoutHosts[3]?.detail).toContain("never use your own desktop");

  const unauthorized = await detectTestHosts(
    machine({
      platform: "linux",
      path: { adb: "/usr/bin/adb" },
      output: { "/usr/bin/adb devices -l": "List of devices attached\nR58 unauthorized\n" },
    }),
  );
  expect(unauthorized[0]).toMatchObject({
    state: "missing",
    detail: expect.stringContaining("R58 is unauthorized"),
  });

  const ready = await detectTestHosts(
    machine({
      platform: "win32",
      path: { adb: "C:/adb.exe", emulator: "C:/emulator.exe" },
      folders: { "/avd": ["Pixel_8.avd", "Pixel_8.ini"], "/win/System32": ["WindowsSandbox.exe"] },
      output: { "C:/adb.exe devices -l": "List of devices attached\nR58 device model:Pixel_7\n" },
    }),
  );
  expect(ready.map((h) => [h.kind, h.state, h.detail])).toEqual([
    ["android-device", "ready", "R58 (Pixel_7)"],
    ["android-emulator", "ready", "Pixel_8"],
    ["ios-simulator", "missing", "iOS simulators run only on macOS with Xcode."],
    ["desktop-isolated", "ready", expect.stringContaining("WindowsSandbox.exe")],
  ]);

  const adbHangs = await detectTestHosts(
    machine({
      platform: "linux",
      path: { adb: "/usr/bin/adb" },
      output: { "/usr/bin/adb devices -l": new Error("timeout") },
    }),
  );
  expect(adbHangs[0]).toEqual({ kind: "android-device", state: "missing", detail: "adb did not answer." });
});
