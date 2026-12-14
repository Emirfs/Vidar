import { afterEach, expect, test } from "bun:test";
import { eventText, signalWord, statusLine } from "./deviceWords.ts";
import { setLanguage } from "./i18n.tsx";

afterEach(() => setLanguage("en"));

const now = Date.parse("2026-12-14T12:00:00.000Z");

test("the signal is a word by its dBm, unknown when the board did not say", () => {
  expect([-50, -60, -61, -70, -71, -80, -81, undefined].map(signalWord)).toEqual([
    "Strong signal",
    "Strong signal",
    "Good signal",
    "Good signal",
    "Weak signal",
    "Weak signal",
    "Very weak signal",
    "Signal unknown",
  ]);
});

test("an online box's line: online, its software, its signal and no faults", () => {
  const line = statusLine({ online: true, info: { firmware: "0.8.0", rssi: -72, faults: [] } }, now);
  expect(line).toEqual([
    { text: "Online", tone: "good" },
    { text: "Software 0.8.0", tone: "plain" },
    { text: "Weak signal", tone: "plain" },
    { text: "No faults", tone: "good" },
  ]);
  expect(statusLine({ online: true }, now).map((p) => p.text)).toEqual([
    "Online",
    "Signal unknown",
    "No faults",
  ]);
});

test("an offline box says when it was last seen and leaves out a stale signal; faults read as words", () => {
  const one = statusLine(
    {
      online: false,
      lastSeen: "2026-12-14T11:30:00.000Z",
      info: { rssi: -90, faults: [{ code: "F01", name: "stm_silent" }] },
    },
    now,
  );
  expect(one).toEqual([
    { text: "Offline, last seen 30 min ago", tone: "bad" },
    { text: "The STM32 does not answer", tone: "bad" },
  ]);
  const two = statusLine(
    {
      online: true,
      info: {
        rssi: -85,
        faults: [
          { code: "F01", name: "stm_silent" },
          { code: "F99", name: "new_fault" },
        ],
      },
    },
    now,
  );
  expect(two.slice(1)).toEqual([
    { text: "Very weak signal", tone: "bad" },
    { text: "2 faults", tone: "bad" },
  ]);
  expect(statusLine({ online: false }, now)[0]?.text).toBe("Offline, never seen");
});

test("the line follows the language", () => {
  setLanguage("tr");
  expect(statusLine({ online: true, info: { rssi: -55, faults: [] } }, now).map((p) => p.text)).toEqual([
    "Çevrimiçi",
    "Güçlü sinyal",
    "Arıza yok",
  ]);
});

test("home events read as sentences with their tone", () => {
  expect(eventText({ at: "", name: "online", data: { fw: "0.8.0", rssi: -62, ssid: "Lab" } })).toEqual({
    text: "Came online",
    detail: "Lab · Good signal · Software 0.8.0",
    tone: "good",
  });
  expect(eventText({ at: "", name: "offline", data: { silentMs: 163_565 } })).toEqual({
    text: "Went offline",
    detail: "No word for 3 min",
    tone: "bad",
  });
  expect(
    eventText({
      at: "",
      name: "fault",
      data: { "fault.code": "F02", "fault.active": true, "fault.detail": "x" },
    }),
  ).toEqual({
    text: "Fault: The STM32 waits in its bootloader with no bootable app",
    detail: "x",
    tone: "bad",
  });
  expect(
    eventText({ at: "", name: "fault", data: { "fault.code": "F02", "fault.active": false } }).tone,
  ).toBe("good");
  expect(eventText({ at: "", name: "firmware", data: { kind: "stm", version: "0.3.0", ok: true } })).toEqual({
    text: "Software updated: STM 0.3.0",
    tone: "good",
  });
  expect(
    eventText({ at: "", name: "firmware", data: { kind: "esp", version: "0.9.0", ok: false } }).tone,
  ).toBe("bad");
  expect(eventText({ at: "", name: "stm_restarted", data: { cause: "software" } })).toEqual({
    text: "The STM32 restarted",
    detail: "software",
    tone: "plain",
  });
  expect(eventText({ at: "", name: "new_thing", data: {} })).toEqual({ text: "new thing", tone: "plain" });
});
