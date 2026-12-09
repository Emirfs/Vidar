import { describe, expect, test } from "bun:test";
import { failureReason, foldNews, newsOf } from "./threadNoise.ts";

let seq = 0;
const at = (minute: number) => `2026-12-09T09:${String(minute).padStart(2, "0")}:00.000Z`;
const note = (minute: number, text: string) => ({ seq: ++seq, at: at(minute), role: "note", text });
const said = (minute: number, text: string) => ({ seq: ++seq, at: at(minute), role: "user", text });

// The service's own wording (`deviceEventText` in apps/service/src/esp-devices.ts).
const plugged = (minute: number) => note(minute, "🔌 Toshiba: a computer was connected to its USB port.");
const unplugged = (minute: number) =>
  note(minute, "🔌 Toshiba: a computer was disconnected from its USB port.");
const online = (minute: number) =>
  note(minute, "✅ Toshiba is online: Wi-Fi ARGE4C (RSSI -51 dBm), firmware 0.7.0, IP 192.168.6.77.");
const offline = (minute: number) =>
  note(minute, "⚠️ Toshiba is offline: nothing from it for 152 s (power or internet may be down).");
const fault = (minute: number) =>
  note(minute, "⚠️ Toshiba: F01 The STM32 does not answer (no answer for 90 s).");

describe("newsOf", () => {
  test("reads the USB and online/offline notes, and nothing else", () => {
    expect(newsOf(plugged(0).text)).toEqual({ kind: "usb", state: "plugged" });
    expect(newsOf(unplugged(0).text)).toEqual({ kind: "usb", state: "unplugged" });
    expect(newsOf(online(0).text)).toEqual({ kind: "presence", state: "online" });
    expect(newsOf(offline(0).text)).toEqual({ kind: "presence", state: "offline" });
    expect(newsOf(fault(0).text)).toBeUndefined();
    expect(newsOf("Stopped.")).toBeUndefined();
  });
});

describe("foldNews", () => {
  test("folds a run of one kind into one item, in order", () => {
    const lines = [unplugged(10), plugged(11), unplugged(20), plugged(40)];
    const items = foldNews(lines);
    expect(items).toHaveLength(1);
    expect(items[0]?.run?.kind).toBe("usb");
    expect(items[0]?.run?.lines).toEqual(lines);
    expect(items[0]?.run?.states).toEqual(["unplugged", "plugged", "unplugged", "plugged"]);
  });

  test("another kind of note or a message ends the run", () => {
    const items = foldNews([
      plugged(1),
      unplugged(2),
      online(3),
      offline(4),
      online(5),
      fault(6),
      online(7),
      said(8, "is it back?"),
      unplugged(9),
      plugged(10),
    ]);
    expect(
      items.map((item) => (item.run ? `${item.run.kind}×${item.run.lines.length}` : item.message.role)),
    ).toEqual(["usb×2", "presence×3", "note", "note", "user", "usb×2"]);
  });

  test("a single news line stays a line; a longer minimum keeps short runs as they are", () => {
    expect(foldNews([said(1, "hi"), online(2), said(3, "ok")]).every((item) => item.message)).toBe(true);
    expect(foldNews([online(1), online(2)], 3).every((item) => item.message)).toBe(true);
    expect(foldNews([online(1), online(2), online(3)], 3)[0]?.run?.lines).toHaveLength(3);
  });

  test("other notes are never folded", () => {
    const stops = [note(1, "Stopped."), note(2, "Stopped.")];
    expect(foldNews(stops).map((item) => item.message)).toEqual(stops);
  });
});

describe("failureReason", () => {
  test("a Python traceback gives the exception line, PowerShell's wrapping left out", () => {
    const output = [
      "[stderr]",
      "python : Traceback (most recent call last):",
      "At C:\\Temp\\vidar-shell-1.ps1:4 char:35",
      "+ ... eld-ai-box; python host/ops.py capture - ...",
      '  File "C:\\host\\link.py", line 35, in _exchange',
      "TimeoutError: no 'cfg' reply for CFG SET",
      "    + CategoryInfo          : NotSpecified: (Traceback (most recent call last):String) [], RemoteException",
      "[Exit code 1]",
    ].join("\r\n");
    expect(failureReason(output)).toBe("TimeoutError: no 'cfg' reply for CFG SET");
  });

  test("a stderr without an exception gives its first telling line, or else the exit code", () => {
    expect(failureReason("[stderr]\nmake: *** No rule to make target 'x'.\n[Exit code 2]")).toBe(
      "make: *** No rule to make target 'x'.",
    );
    expect(failureReason("[stderr]\n[notice] A new release of pip is available\n[Exit code 1]")).toBe(
      "Exit code 1",
    );
    expect(failureReason('{\n "target": "esp"\n}\n[Exit code 1]')).toBe("Exit code 1");
  });

  test("a stop says so", () => {
    expect(
      failureReason("partial\n[Stopped because the user sent a message; the output so far is above]"),
    ).toBe("Stopped because the user sent a message");
    expect(failureReason("[Stopped by the user]")).toBe("Stopped by the user");
  });

  test("a tool's own error: its JSON error, or its first line, shortened", () => {
    expect(failureReason('{"kind":"error","error":"stm_timeout"}')).toBe("stm_timeout");
    expect(failureReason("fa-9fdcdfec did not answer within 12 s (offline?).")).toBe(
      "fa-9fdcdfec did not answer within 12 s (offline?).",
    );
    expect(failureReason("first line\nsecond line")).toBe("first line");
    const long = failureReason("x".repeat(400)) ?? "";
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("…")).toBe(true);
  });

  test("nothing to say gives nothing", () => {
    expect(failureReason("")).toBeUndefined();
    expect(failureReason("  \n ")).toBeUndefined();
  });
});
