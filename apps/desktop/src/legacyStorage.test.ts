import { expect, test } from "bun:test";
import { copyLegacySettings } from "./legacyStorage.ts";

function memoryStorage(entries: Record<string, string>): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
  };
}

test("settings saved under cockpit.* keys are copied to vidar.* once, with the old engine id renamed", () => {
  const storage = memoryStorage({
    "cockpit.language": "tr",
    "cockpit.startMode": "cockpit",
    "cockpit.preferences": '{"start":"cockpit","theme":"dark"}',
    "vidar.sidebar": "open",
    "cockpit.sidebar": "folded",
    unrelated: "kept",
  });

  expect(copyLegacySettings(storage)).toBe(3);
  expect(storage.getItem("vidar.language")).toBe("tr");
  expect(storage.getItem("vidar.startMode")).toBe("vidar");
  expect(storage.getItem("vidar.preferences")).toBe('{"start":"vidar","theme":"dark"}');
  expect(storage.getItem("vidar.sidebar")).toBe("open");
  expect(copyLegacySettings(storage)).toBe(0);
});
