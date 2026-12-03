import { expect, test } from "bun:test";
import { FAULTS } from "@vidar/devices/catalog";
import { FAULT_TEXT } from "./DeviceFaults.tsx";

test("the pane's fault texts are the catalog's, code for code", () => {
  expect(Object.keys(FAULT_TEXT).sort()).toEqual(Object.keys(FAULTS).sort());
  for (const [code, info] of Object.entries(FAULTS)) {
    expect(FAULT_TEXT[code]?.title).toBe(info.title);
    expect(FAULT_TEXT[code]?.hint).toBe(info.hint);
  }
});
