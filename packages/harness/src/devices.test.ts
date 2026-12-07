import { expect, test } from "bun:test";
import { type DeviceAccess, deviceTools } from "./devices.ts";
import { ToolError } from "./paths.ts";
import type { HarnessTool, ToolContext } from "./tools.ts";

const sent: { deviceId: string; message: Record<string, unknown> }[] = [];
const started: Record<string, unknown>[] = [];
const access: DeviceAccess = {
  list: () => [
    { id: "fa-00000001", label: "Test device", aliases: ["test"], online: true, board: "mhi" },
    { id: "fa-00000002", label: "Lab", aliases: [], online: false },
  ],
  request: async (deviceId, message) => {
    sent.push({ deviceId, message });
    return { ok: true };
  },
  camera: async () => ({
    path: "/data/photo.jpg",
    width: 640,
    height: 480,
    size: 5000,
    sha256: "ab",
    at: "now",
  }),
  releases: () => [
    { kind: "stm", target: "stm-mhi", version: "0.2.9", size: 25648, path: "/r/stm-mhi-0.2.9.bin" },
  ],
  firmware: async (params) => {
    started.push(params);
  },
  job: () => ({ state: "running", stage: "upload" }),
};
const context = {} as ToolContext;
const tool = (name: string) => deviceTools(access).find((t) => t.definition.name === name) as HarnessTool;

test("commands outside the firmware's list are refused before anything is sent", async () => {
  sent.length = 0;
  const command = tool("device_command");
  await expect(command.prepare({ device: "test", cmd: "REBOOT" }, context)).rejects.toThrow(ToolError);
  await expect(command.prepare({ cmd: "STATUS" }, context)).rejects.toThrow("Say which device");
  await expect(command.prepare({ device: "nope", cmd: "STATUS" }, context)).rejects.toThrow("No device");
  expect(sent).toEqual([]);
});

test("reads skip approval, changes ask for it; names fold case and Turkish letters", async () => {
  const command = tool("device_command");
  const read = await command.prepare({ device: "TEST DEVİCE", cmd: "GPIO READ 5" }, context);
  expect(read.tier).toBe("read");
  const write = await command.prepare({ device: "lab", cmd: "GPIO WRITE 5 1" }, context);
  expect(write.tier).toBe("exec");
  expect(write.summary).toBe("Lab (fa-00000002): GPIO WRITE 5 1");
});

test("display lines are folded to the OLED's ASCII and must fit its rows", async () => {
  sent.length = 0;
  const display = tool("device_display");
  expect(display.tier).toBe("exec");
  const call = await display.prepare(
    { device: "test", lines: ["Işık açık, çok güzel bir gün bugün"] },
    context,
  );
  await call.run();
  expect(sent[0]?.message).toEqual({
    type: "display",
    lines: ["Isik acik, cok guzel "],
    start: 2,
    clear: true,
  });
  await expect(
    display.prepare({ device: "test", lines: ["a", "b", "c"], start_row: 6 }, context),
  ).rejects.toThrow("do not fit");
});

test("Wi-Fi lists run freely; switching, adding and the portal password ask first", async () => {
  sent.length = 0;
  const wifi = tool("device_wifi");
  expect((await wifi.prepare({ device: "test", op: "scan" }, context)).tier).toBe("read");
  const add = await wifi.prepare({ device: "test", op: "add", ssid: "site", pass: "secret123" }, context);
  expect(add.tier).toBe("exec");
  expect(add.summary).not.toContain("secret123");
  await add.run();
  expect(sent[0]?.message).toEqual({ type: "wifi", op: "add", ssid: "site", pass: "secret123" });
  expect((await wifi.prepare({ device: "test", op: "ap" }, context)).tier).toBe("exec");
  await expect(wifi.prepare({ device: "test", op: "use" }, context)).rejects.toThrow("needs an ssid");
});

test("labeling runs freely: a press names a known key, a value the screen, a log asks from a number", async () => {
  sent.length = 0;
  const label = tool("device_label");
  const press = await label.prepare({ device: "test", op: "press", key: "temp_up" }, context);
  expect(press.tier).toBe("read");
  await press.run();
  await (await label.prepare({ device: "test", op: "value", value: "24" }, context)).run();
  await (await label.prepare({ device: "test", op: "log", after: 2 }, context)).run();
  expect(sent.map((s) => s.message)).toEqual([
    { type: "label", op: "press", key: "temp_up" },
    { type: "label", op: "value", value: "24" },
    { type: "label", op: "log", after: 2, limit: 3 },
  ]);
  await expect(label.prepare({ device: "test", op: "press", key: "dance" }, context)).rejects.toThrow(
    "needs a key",
  );
  await expect(label.prepare({ device: "test", op: "value" }, context)).rejects.toThrow("needs the value");
});

test("the arm's status reads freely, any motion asks first", async () => {
  sent.length = 0;
  const arm = tool("device_arm");
  expect((await arm.prepare({ device: "test", op: "status" }, context)).tier).toBe("read");
  const move = await arm.prepare({ device: "test", op: "move", deg: [10, null, 0, 5], speed: 30 }, context);
  expect(move.tier).toBe("exec");
  await move.run();
  expect(sent[0]?.message).toEqual({ type: "arm", op: "move", deg: [10, null, 0, 5], speed: 30 });
  await expect(arm.prepare({ device: "test", op: "dance" }, context)).rejects.toThrow("op is one of");
});

test("a photo is a read; a firmware update asks first and says how it goes", async () => {
  const camera = tool("device_camera");
  expect(camera.tier).toBe("read");
  const photo = await (await camera.prepare({ device: "test" }, context)).run();
  expect(JSON.parse(photo.output)).toMatchObject({ path: "/data/photo.jpg", width: 640 });
  const firmware = tool("device_firmware");
  const releases = await firmware.prepare({ device: "test", op: "releases" }, context);
  expect(releases.tier).toBe("read");
  expect(JSON.parse((await releases.run()).output)[0]).toMatchObject({ target: "stm-mhi" });
  const start = await firmware.prepare(
    { device: "test", op: "start", kind: "stm", path: "/r/stm-mhi-0.2.9.bin" },
    context,
  );
  expect(start.tier).toBeUndefined();
  expect(firmware.tier).toBe("exec");
  const outcome = await start.run();
  expect(started).toEqual([{ deviceId: "fa-00000001", kind: "stm", path: "/r/stm-mhi-0.2.9.bin" }]);
  expect(JSON.parse(outcome.output)).toMatchObject({ started: true, job: { stage: "upload" } });
  await expect(
    firmware.prepare({ device: "test", op: "start", kind: "ota", path: "x" }, context),
  ).rejects.toThrow("kind is");
});

test("device_add imports a project's devices.json from its folder, and a new device gets a key once", async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const project = await mkdtemp(join(tmpdir(), "vidar-devices-"));
  const imported: string[] = [];
  const generated: Record<string, unknown>[] = [];
  const adding: DeviceAccess = {
    ...access,
    import: async (path) => {
      imported.push(path);
      return ["fa-00000001"];
    },
    generate: async (params) => {
      generated.push(params);
      return { id: "fa-0000abcd", key: "00".repeat(32) };
    },
  };
  const add = deviceTools(adding).find((t) => t.definition.name === "device_add") as HarnessTool;
  const at = { root: project } as ToolContext;
  try {
    await mkdir(join(project, "private"));
    await writeFile(join(project, "private", "devices.json"), "{}");
    // The folder is enough: its private/devices.json is found. Adding changes Vidar, so it is a write.
    expect(add.tier).toBe("write");
    const prepared = await add.prepare({ op: "import", path: "." }, at);
    expect(prepared.summary).toContain("devices.json");
    const result = await prepared.run();
    expect(imported).toEqual([join(project, "private", "devices.json")]);
    expect(result.output).toContain("Test device");
    await expect(add.prepare({ op: "import", path: "nowhere" }, at)).rejects.toThrow("There is nothing");

    const created = await (await add.prepare({ op: "new", label: "Arm box" }, at)).run();
    expect(generated).toEqual([{ label: "Arm box" }]);
    expect(created.output).toContain("fa-0000abcd");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("a device's own agent means its own board when a tool names none", async () => {
  const home = deviceTools({ ...access, home: "fa-00000002" });
  const status = home.find((t) => t.definition.name === "device_status") as HarnessTool;
  expect((await status.prepare({}, context)).summary).toContain("fa-00000002");
  // Without a home, two devices need a name.
  await expect(tool("device_status").prepare({}, context)).rejects.toThrow("Say which device");
});

test("protocol_card writes one finding at once, and says what is wrong with a bad one", async () => {
  const saved: unknown[] = [];
  const cardTool = deviceTools({
    ...access,
    cards: () => [],
    saveCard: () => {
      throw new Error("not used");
    },
    saveFinding: (deviceId, cardId, finding) => {
      saved.push({ deviceId, cardId, finding });
      return {
        id: cardId,
        deviceId,
        title: "Bus",
        examples: [],
        commands: [{ name: "Power on", meaning: "On", status: "guess" }],
        confidence: "guess",
        updatedAt: "2026-12-03T00:00:00.000Z",
      };
    },
  }).find((t) => t.definition.name === "protocol_card") as HarnessTool;
  const call = await cardTool.prepare(
    {
      device: "test",
      op: "command",
      id: "c1",
      command: { name: "Power on", meaning: "On", frame: "A5 01", status: "guess" },
    },
    context,
  );
  expect(call.summary).toBe('Test device (fa-00000001): command "Power on" (guess) on card c1');
  expect((await call.run()).output).toBe("Saved to card c1: 1 commands, 0 fields, guess.");
  expect(saved).toEqual([
    {
      deviceId: "fa-00000001",
      cardId: "c1",
      finding: { command: { name: "Power on", meaning: "On", frame: "A5 01", status: "guess" } },
    },
  ]);
  await expect(
    cardTool.prepare(
      { device: "test", op: "field", id: "c1", field: { name: "Temp", status: "sure" } },
      context,
    ),
  ).rejects.toThrow(/field\.byte: .*field\.values: .*field\.status/);
});
