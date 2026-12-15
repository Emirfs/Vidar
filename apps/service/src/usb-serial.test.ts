import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SerialLine } from "@vidar/protocol";
import { DeviceHomes } from "./device-homes.ts";
import {
  type PortInfo,
  parseWindowsPorts,
  SerialHub,
  type SerialLink,
  type SerialSystem,
  shellError,
  usbIds,
} from "./usb-serial.ts";

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/** A fake port: the test pushes bytes in and sees what was written and reset. */
class FakeLink implements SerialLink {
  written: string[] = [];
  resets = 0;
  closed = false;
  #data: ((bytes: Uint8Array) => void)[] = [];
  #close: ((reason?: string) => void)[] = [];
  constructor(
    readonly port: string,
    private readonly onReset?: () => void,
  ) {}
  write(bytes: Uint8Array) {
    this.written.push(new TextDecoder().decode(bytes));
  }
  reset() {
    this.resets++;
    this.onReset?.();
  }
  close() {
    this.closed = true;
    for (const listener of this.#close) listener();
  }
  onData(listener: (bytes: Uint8Array) => void) {
    this.#data.push(listener);
  }
  onClose(listener: (reason?: string) => void) {
    this.#close.push(listener);
  }
  print(text: string) {
    for (const listener of this.#data) listener(new TextEncoder().encode(text));
  }
  unplug(reason: string) {
    for (const listener of this.#close) listener(reason);
  }
}

let root: string;
let homes: DeviceHomes;
let ports: PortInfo[];
let links: FakeLink[];
let published: { deviceId: string; lines: SerialLine[] }[];
let ran: string[][];
let onReset: ((port: string) => void) | undefined;
let hub: SerialHub;
const devices = [
  { id: "fa-1", label: "Lab" },
  { id: "fa-2", label: "Test kartı" },
];

const system: SerialSystem = {
  list: async () => ports,
  open: (port) => {
    const link = new FakeLink(port, () => onReset?.(port));
    links.push(link);
    return link;
  },
  esptool: async () => ["esptool"],
  run: async (command, line) => {
    ran.push(command);
    line("Writing at 0x00010000... (50 %)");
    line("Writing at 0x00020000... (100 %)");
    line("Hash of data verified.");
    return 0;
  },
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "vidar-usb-"));
  homes = new DeviceHomes({ root });
  for (const device of devices) homes.ensure({ ...device, aliases: [] });
  ports = [
    { port: "COM1", description: "Communications Port" },
    { port: "COM8", description: "USB Serial Device", vid: "303A", pid: "1001" },
    { port: "COM9", description: "USB Serial Device", vid: "303A", pid: "1001" },
  ];
  links = [];
  published = [];
  ran = [];
  onReset = undefined;
  hub = new SerialHub({
    system,
    homes,
    devices: { list: () => devices, get: (id) => devices.find((d) => d.id === id) },
    publish: (deviceId, lines) => published.push({ deviceId, lines }),
    changed: () => {},
    listEveryMs: 60_000,
    identifyWaitMs: 200,
    openSettleMs: 5,
  });
  await hub.start();
});

afterEach(() => {
  hub.stop();
  rmSync(root, { recursive: true, force: true });
});

test("Windows ports and USB ids are read from Plug and Play names", () => {
  const json = JSON.stringify([
    { Name: "USB Seri Cihaz (COM9)", PNPDeviceID: "USB\\VID_303A&PID_1001&MI_00\\7&2F4DC356&0&0000" },
    { Name: "İletişim Bağlantı Noktası (COM1)", PNPDeviceID: "ACPI\\PNP0501\\0" },
    { Name: "Not a port", PNPDeviceID: "X" },
  ]);
  expect(parseWindowsPorts(json)).toEqual([
    { port: "COM1", description: "İletişim Bağlantı Noktası" },
    { port: "COM9", description: "USB Seri Cihaz", vid: "303A", pid: "1001" },
  ]);
  expect(parseWindowsPorts(JSON.stringify({ Name: "X (COM3)", PNPDeviceID: "" }))).toEqual([
    { port: "COM3", description: "X" },
  ]);
  expect(parseWindowsPorts("")).toEqual([]);
  expect(usbIds("FTDIBUS\\VID_0403+PID_6001")).toEqual({ vid: "0403", pid: "6001" });
});

test("PowerShell's CLIXML errors come out as their text", () => {
  const stderr =
    '#< CLIXML\r\n<Objs Version="1.1.0.1"><S S="Error">Access to the port \'COM8\' is denied._x000D__x000A_</S></Objs>';
  expect(shellError(stderr)).toBe("Access to the port 'COM8' is denied.");
  expect(shellError("plain failure\n")).toBe("plain failure");
});

test("ports are listed with ESP boards marked and nothing open before a link", () => {
  const view = hub.view();
  expect(view.ports.map((p) => [p.port, p.esp, p.open])).toEqual([
    ["COM1", false, false],
    ["COM8", true, false],
    ["COM9", true, false],
  ]);
  expect(view.esptool).toBe("esptool");
  expect(links).toEqual([]);
});

test("a linked port is read into lines, the home's log and the windows; send and reset go to the board", async () => {
  hub.link("fa-1", "COM8");
  expect(homes.usbPort("fa-1")).toBe("COM8");
  const link = links.at(-1) as FakeLink;
  expect(link.port).toBe("COM8");
  expect(hub.portOf("fa-1")).toEqual({ port: "COM8", open: true });
  link.print("\u001b[0;32mI (812) wifi: connected\u001b[0m\r\nE (900) rf: ti");
  link.print("meout\r\n");
  link.print("partial");
  await tick(400);
  const texts = hub.read("fa-1").map((l) => `${l.kind} ${l.text}`);
  expect(texts.slice(-3)).toEqual(["rx I (812) wifi: connected", "rx E (900) rf: timeout", "rx partial"]);
  expect(hub.read("fa-1", 10, "RF:").map((l) => l.text)).toEqual(["E (900) rf: timeout"]);
  hub.send("fa-1", "STATUS");
  expect(link.written).toEqual(["STATUS\n"]);
  hub.reset("fa-1");
  expect(link.resets).toBe(1);
  await tick(300);
  expect(published.flatMap((p) => p.lines.map((l) => l.text))).toContain("I (812) wifi: connected");
  const day = readdirSync(join(root, "lab", "serial"))[0] as string;
  const log = readFileSync(join(root, "lab", "serial", day), "utf8");
  expect(log).toContain("< I (812) wifi: connected");
  expect(log).toContain("> STATUS");
  expect(log).toContain("# Reset through the serial port.");
});

test("a port has one device; unlinking closes it; an unplugged port reopens when it comes back", async () => {
  hub.link("fa-1", "COM8");
  const first = links.at(-1) as FakeLink;
  hub.link("fa-2", "COM8");
  expect(first.closed).toBe(true);
  expect(homes.usbPort("fa-1")).toBeUndefined();
  expect(homes.usbPort("fa-2")).toBe("COM8");
  const second = links.at(-1) as FakeLink;
  second.unplug("the device was removed");
  expect(hub.portOf("fa-2").open).toBe(false);
  expect(() => hub.send("fa-2", "x")).toThrow("not on this computer");
  ports = ports.filter((p) => p.port !== "COM8");
  await hub.refresh();
  expect(links).toHaveLength(2);
  ports.push({ port: "COM8", vid: "303A", pid: "1001" });
  await hub.refresh();
  expect(links).toHaveLength(3);
  expect(hub.portOf("fa-2").open).toBe(true);
  hub.link("fa-2", undefined);
  expect((links.at(-1) as FakeLink).closed).toBe(true);
  expect(() => hub.send("fa-2", "x")).toThrow("not linked");
});

test("identify resets each unlinked ESP board and links the device that comes online", async () => {
  // COM8 holds the board of fa-2, COM9 the one of fa-1; COM1 is no ESP and is left alone.
  onReset = (port) => {
    const id = port === "COM8" ? "fa-2" : "fa-1";
    setTimeout(() => hub.deviceEvent(id, { name: "online", at: new Date().toISOString(), data: {} }), 10);
  };
  const found = await hub.identify();
  expect(found).toEqual([
    { deviceId: "fa-2", port: "COM8" },
    { deviceId: "fa-1", port: "COM9" },
  ]);
  expect(links.map((l) => l.port)).toEqual(["COM8", "COM9"]);
  expect(links.every((l) => l.resets === 1 && l.closed)).toBe(true);
  await tick(2100);
  expect(hub.portOf("fa-1")).toEqual({ port: "COM9", open: true });
  await expect(hub.identify()).rejects.toThrow("No unlinked ESP board");
});

test("a board that never comes online is not linked", async () => {
  expect(await hub.identify()).toEqual([]);
  expect(homes.usbPort("fa-1")).toBeUndefined();
});

test("flashing closes the monitor, runs esptool, keeps a copy and reopens", async () => {
  await expect(hub.flash("fa-1", "x.bin", "0x10000")).rejects.toThrow("Link the device");
  hub.link("fa-1", "COM8");
  const image = join(root, "app.bin");
  writeFileSync(image, "image");
  await expect(hub.flash("fa-1", join(root, "none.bin"), "0x10000")).rejects.toThrow("No image file");
  await expect(hub.flash("fa-1", image, "65536")).rejects.toThrow("offset is hex");
  const monitor = links.at(-1) as FakeLink;
  const output = await hub.flash("fa-1", image, "0x10000");
  expect(monitor.closed).toBe(true);
  expect(ran).toEqual([
    ["esptool", "--chip", "auto", "--port", "COM8", "--baud", "921600", "write_flash", "0x10000", image],
  ]);
  expect(output).toContain("Hash of data verified.");
  const notes = hub
    .read("fa-1")
    .filter((l) => l.kind === "note")
    .map((l) => l.text);
  expect(notes).toContain("Flashing: 50 %");
  expect(notes).toContain("Flashed app.bin at 0x10000.");
  expect(readdirSync(join(root, "lab", "firmware"))[0]).toEndWith("-0x10000-app.bin");
  expect(hub.portOf("fa-1").open).toBe(true);
  expect(existsSync(image)).toBe(true);
});

test("what a board prints while identify boots it is kept for the device found", async () => {
  onReset = (port) => {
    const link = links.find((l) => l.port === port) as FakeLink;
    link.print("ESP-ROM:esp32s3-20210327\r\nrst:0x15 (USB_UART_CHIP_RESET)\r\n");
    setTimeout(
      () =>
        hub.deviceEvent(port === "COM8" ? "fa-1" : "fa-2", {
          name: "online",
          at: new Date().toISOString(),
          data: {},
        }),
      10,
    );
  };
  await hub.identify();
  expect(hub.read("fa-1").map((l) => l.text)).toContain("rst:0x15 (USB_UART_CHIP_RESET)");
});

test("a failing port listing logs one short line until it works again", async () => {
  const failing = Object.assign(
    new Error("Command failed: powershell.exe -NoProfile -Command …\n    at stack"),
    {
      code: 66,
      stderr: "Get-CimInstance : Invalid class\r\nAt line:1 char:1",
    },
  );
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const back = spyOn(console, "log").mockImplementation(() => {});
  const listing = system.list;
  try {
    system.list = async () => {
      throw failing;
    };
    await hub.refresh();
    await hub.refresh();
    system.list = listing;
    await hub.refresh();
    expect(logged.mock.calls).toEqual([
      ["Listing serial ports failed: exited 66: Get-CimInstance : Invalid class"],
    ]);
    expect(back.mock.calls).toEqual([["Listing serial ports works again."]]);
  } finally {
    system.list = listing;
    logged.mockRestore();
    back.mockRestore();
  }
});
