import { expect, test } from "bun:test";
import { type DeviceAccess, deviceTools } from "./devices.ts";
import { ToolError } from "./paths.ts";
import type { HarnessTool, ToolContext } from "./tools.ts";

const sent: { deviceId: string; message: Record<string, unknown> }[] = [];
const access: DeviceAccess = {
  list: () => [
    { id: "fa-00000001", label: "Klima (MHI)", aliases: ["klima"], online: true },
    { id: "fa-00000002", label: "LG", aliases: [], online: false },
  ],
  request: async (deviceId, message) => {
    sent.push({ deviceId, message });
    return { ok: true };
  },
};
const context = {} as ToolContext;
const tool = (name: string) => deviceTools(access).find((t) => t.definition.name === name) as HarnessTool;

test("commands outside the firmware's list are refused before anything is sent", async () => {
  sent.length = 0;
  const command = tool("device_command");
  await expect(command.prepare({ device: "klima", cmd: "REBOOT" }, context)).rejects.toThrow(ToolError);
  await expect(command.prepare({ cmd: "STATUS" }, context)).rejects.toThrow("Say which device");
  await expect(command.prepare({ device: "nope", cmd: "STATUS" }, context)).rejects.toThrow("No device");
  expect(sent).toEqual([]);
});

test("reads skip approval, changes ask for it; names fold case and Turkish letters", async () => {
  const command = tool("device_command");
  const read = await command.prepare({ device: "KLİMA", cmd: "GPIO READ 5" }, context);
  expect(read.needsApproval).toBe(false);
  const write = await command.prepare({ device: "lg", cmd: "GPIO WRITE 5 1" }, context);
  expect(write.needsApproval).toBe(true);
  expect(write.summary).toBe("LG (fa-00000002): GPIO WRITE 5 1");
});

test("display lines are folded to the OLED's ASCII and must fit its rows", async () => {
  sent.length = 0;
  const display = tool("device_display");
  expect(display.needsApproval).toBe(true);
  const call = await display.prepare(
    { device: "klima", lines: ["Işık açık, çok güzel bir gün bugün"] },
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
    display.prepare({ device: "klima", lines: ["a", "b", "c"], start_row: 6 }, context),
  ).rejects.toThrow("do not fit");
});
