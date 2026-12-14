import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, JournalEntry, ProtocolCard, ProtocolView } from "@vidar/protocol";
import { unzipSync } from "fflate";
import {
  bytesOf,
  DeviceHomes,
  MEMORY_CHARS,
  mergeProtocols,
  parseJournal,
  slugOf,
  WORKLOG_CAPS,
} from "./device-homes.ts";

let root: string;
let homes: DeviceHomes;
const box = { id: "fa-12345678", label: "Test device (RF)", aliases: ["test"], info: { firmware: "0.6.5" } };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vidar-homes-"));
  homes = new DeviceHomes({ root });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const card = (patch: Partial<ProtocolCard> = {}): ProtocolCard => ({
  id: "c1a2b3c4",
  deviceId: box.id,
  title: "Lab RF remote",
  medium: "rf",
  examples: ["AA 55 2C 0E", "aa552c0f"],
  confidence: "partial",
  updatedAt: "2026-12-02T10:00:00.000Z",
  ...patch,
});

const message = (patch: Partial<ChatMessage>): ChatMessage => ({
  seq: 1,
  at: new Date(2026, 11, 2, 14, 2, 11).toISOString(),
  role: "event",
  text: "",
  ...patch,
});

test("folder names come from labels, Turkish letters included", () => {
  expect(slugOf("Office box (RF)")).toBe("office-box-rf");
  expect(slugOf("Işık Kartı Şube")).toBe("isik-karti-sube");
  expect(slugOf("***")).toBe("");
});

test("a home is made with its folders, README and memory, and found again by id", () => {
  const home = homes.ensure(box);
  expect(home).toBe(join(root, "test-device-rf"));
  for (const sub of ["journal", "events", "labels", "protocols", "reports", "camera", "serial", "firmware"])
    expect(existsSync(join(home, sub))).toBe(true);
  expect(readFileSync(join(home, "README.md"), "utf8")).toContain("`fa-12345678`");
  expect(readFileSync(join(home, "README.md"), "utf8")).toContain("| Firmware | 0.6.5 |");
  expect(readFileSync(join(home, "MEMORY.md"), "utf8")).toContain("## Where I stopped");
  // A renamed device keeps its folder; a fresh index finds it by `.vidar/device.json`.
  const again = new DeviceHomes({ root });
  expect(again.ensure({ ...box, label: "Salon ışığı" })).toBe(home);
  expect(readFileSync(join(home, "README.md"), "utf8")).toStartWith("# Salon ışığı");
});

test("a second device with the same name gets the id's end", () => {
  homes.ensure(box);
  expect(homes.ensure({ ...box, id: "fa-11112222" })).toBe(join(root, "test-device-rf-11112222"));
});

test("the memory the bot wrote stays, and comes with each wake, cut when too long", () => {
  const home = homes.ensure(box);
  writeFileSync(join(home, "MEMORY.md"), "## Now\nDecoding frame 0x2C.");
  homes.ensure(box);
  expect(homes.briefing(box.id)).toContain("Decoding frame 0x2C.");
  expect(homes.context(box.id)).toContain(home);
  writeFileSync(join(home, "MEMORY.md"), "x".repeat(MEMORY_CHARS + 50));
  expect(homes.briefing(box.id)).toContain("tighten MEMORY.md now");
});

test("events go to the day's JSON lines file", () => {
  homes.ensure(box);
  const at = new Date(2026, 11, 2, 9, 30).toISOString();
  homes.event(box.id, { name: "heartbeat", at, data: { rssi: -66 } });
  homes.event(box.id, { name: "online", at, data: { fw: "0.6.5" } });
  const lines = readFileSync(join(root, "test-device-rf", "events", "2026-12-02.jsonl"), "utf8")
    .trim()
    .split("\n");
  expect(lines.map((line) => JSON.parse(line).name)).toEqual(["heartbeat", "online"]);
  expect(JSON.parse(lines[0] as string).rssi).toBe(-66);
});

test("a labeling run lands in labels/labels.jsonl once, however often the box sends it", () => {
  const home = homes.ensure(box);
  const run = { n: 3, key: "temp_up", value: "24", status: "done", boot: 7, up_ms: 51_000, fams: [] };
  const at = "2026-12-07T10:00:00.000Z";
  homes.label(box.id, { name: "label", at, data: { ...run, fw: "0.8.0", uptime_ms: 90_000, backlog: 2 } });
  homes.label(box.id, { name: "label", at, data: { ...run, fw: "0.8.0", uptime_ms: 95_000, backlog: 0 } });
  homes.label(box.id, { name: "heartbeat", at, data: { rssi: -60 } });
  // A fresh index reads what is there already and still writes each run once.
  const again = new DeviceHomes({ root });
  again.ensure(box);
  again.label(box.id, { name: "label", at, data: run });
  again.label(box.id, { name: "label", at, data: { ...run, n: 4, up_ms: 80_000 } });
  const lines = readFileSync(join(home, "labels", "labels.jsonl"), "utf8")
    .trim()
    .split("\n");
  expect(lines.map((line) => JSON.parse(line).n)).toEqual([3, 4]);
  expect(JSON.parse(lines[0] ?? "{}")).toEqual({ at, ...run });
});

test("the journal keeps wakes, tool calls, failures and answers, not the wake's prompt twice", () => {
  homes.ensure(box);
  homes.journal(box.id, message({ event: { kind: "wake", trigger: "event", text: "Board event: online" } }));
  homes.journal(box.id, message({ role: "user", text: "Board event: online" }));
  homes.journal(
    box.id,
    message({ event: { kind: "tool_call", callId: "1", name: "device_command", input: { cmd: "STATUS" } } }),
  );
  homes.journal(box.id, message({ event: { kind: "tool_result", callId: "1", ok: true, output: "ok" } }));
  homes.journal(
    box.id,
    message({ event: { kind: "tool_result", callId: "2", ok: false, output: "timeout" } }),
  );
  homes.journal(box.id, message({ role: "assistant", text: "Board is fine.\nRSSI -66." }));
  homes.journal(box.id, message({ role: "user", text: "Check the RF frames" }));
  const journal = readFileSync(join(root, "test-device-rf", "journal", "2026-12-02.md"), "utf8");
  expect(journal).toStartWith("# Journal, 2026-12-02");
  expect(journal).toContain("## 14:02:11 · event");
  expect(journal.match(/Board event: online/g)?.length).toBe(1);
  expect(journal).toContain('- 14:02:11 `device_command` {"cmd":"STATUS"}');
  expect(journal).toContain("  - failed: timeout");
  expect(journal).not.toContain("- ok");
  expect(journal).toContain("> Board is fine.\n> RSSI -66.");
  expect(journal).toContain("## 14:02:11 · message\n\nCheck the RF frames");
});

test("the notebook is NOTES.md", () => {
  homes.ensure(box);
  expect(homes.notes(box.id)).toBeUndefined();
  homes.writeNotes(box.id, "# Notes\nRF at 433 MHz.");
  expect(readFileSync(join(root, "test-device-rf", "NOTES.md"), "utf8")).toBe("# Notes\nRF at 433 MHz.");
  expect(homes.notes(box.id)).toBe("# Notes\nRF at 433 MHz.");
});

test("hex frames split into bytes", () => {
  expect(bytesOf("AA 55 2C")).toEqual(["AA", "55", "2C"]);
  expect(bytesOf("aa552c0f")).toEqual(["AA", "55", "2C", "0F"]);
  expect(bytesOf("0xAA,0x5")).toEqual(["AA", "05"]);
  expect(bytesOf("mode=cool")).toBeUndefined();
  expect(bytesOf("abc")).toBeUndefined();
});

test("protocol cards become reports and sheets; a retitled card leaves no old files", () => {
  homes.ensure(box);
  homes.writeProtocols(box.id, box.label, [card()]);
  const folder = join(root, "test-device-rf", "protocols");
  expect(readdirSync(folder).sort()).toEqual([
    "lab-rf-remote-c1a2b3c4.json",
    "lab-rf-remote-c1a2b3c4.md",
    "lab-rf-remote-c1a2b3c4.xlsx",
    "protocols.json",
    "protocols.xlsx",
  ]);
  expect(readFileSync(join(folder, "lab-rf-remote-c1a2b3c4.md"), "utf8")).toContain("1. `AA 55 2C 0E`");
  const sheet = unzipSync(readFileSync(join(folder, "lab-rf-remote-c1a2b3c4.xlsx")));
  // Sheets: Card, Commands, Fields, Examples.
  const examples = new TextDecoder().decode(sheet["xl/worksheets/sheet4.xml"]);
  expect(examples).toContain(">B3<");
  expect(examples).toContain(">0F<");
  homes.writeProtocols(box.id, box.label, [card({ title: "Lab RF remote v2" })]);
  expect(readdirSync(folder).sort()).toEqual([
    "lab-rf-remote-v2-c1a2b3c4.json",
    "lab-rf-remote-v2-c1a2b3c4.md",
    "lab-rf-remote-v2-c1a2b3c4.xlsx",
    "protocols.json",
    "protocols.xlsx",
  ]);
});

test("a card's commands and fields reach the report, the sheet and the JSON for software", () => {
  homes.ensure(box);
  homes.writeProtocols(box.id, box.label, [
    card({
      commands: [
        {
          name: "Power on",
          meaning: "Turns the unit on in its last mode",
          direction: "to_unit",
          frame: "A5 01 1A 03",
          status: "verified",
          evidence: [{ kind: "bus", detail: "unit answered A5 81 1A 03" }],
        },
        { name: "Set temperature", meaning: "Sets the target temperature", status: "guess" },
      ],
      fields: [
        {
          byte: "3",
          bits: "0-4",
          name: "Temperature",
          values: "0x10=16 … 0x1E=30",
          unit: "°C",
          status: "guess",
        },
      ],
    }),
  ]);
  const folder = join(root, "test-device-rf", "protocols");
  const report = readFileSync(join(folder, "lab-rf-remote-c1a2b3c4.md"), "utf8");
  expect(report).toContain(
    "| Power on | Turns the unit on in its last mode | board → unit | `A5 01 1A 03` |",
  );
  expect(report).toContain("| verified | bus: unit answered A5 81 1A 03 |");
  expect(report).toContain("| 3 | 0-4 | Temperature | 0x10=16 … 0x1E=30 | °C | guess |");
  const sheet = unzipSync(readFileSync(join(folder, "lab-rf-remote-c1a2b3c4.xlsx")));
  const commands = new TextDecoder().decode(sheet["xl/worksheets/sheet2.xml"]);
  expect(commands).toContain("What it does");
  expect(commands).toContain("Turns the unit on in its last mode");
  const fields = new TextDecoder().decode(sheet["xl/worksheets/sheet3.xml"]);
  expect(fields).toContain("0x10=16 … 0x1E=30");
  const json = JSON.parse(readFileSync(join(folder, "lab-rf-remote-c1a2b3c4.json"), "utf8"));
  expect(json).toMatchObject({
    format: "vidar.protocol/1",
    device: { id: box.id, label: box.label },
    commands: [
      { name: "Power on", status: "verified" },
      { name: "Set temperature", status: "guess" },
    ],
    fields: [{ byte: "3", name: "Temperature" }],
  });
  expect(json.deviceId).toBeUndefined();
  const index = JSON.parse(readFileSync(join(folder, "protocols.json"), "utf8"));
  expect(index.protocols).toHaveLength(1);
});

test("the bot's sheets stay inside its home", () => {
  const home = homes.ensure(box);
  const sheets = [
    {
      name: "Frames",
      rows: [
        ["#", "Hex"],
        [1, "AA55"],
      ],
    },
  ];
  expect(homes.writeSheet(box.id, "rf-frames", sheets)).toBe(join(home, "reports", "rf-frames.xlsx"));
  expect(homes.writeSheet(box.id, "protocols/timing.xlsx", sheets)).toBe(
    join(home, "protocols", "timing.xlsx"),
  );
  expect(() => homes.writeSheet(box.id, "../escape.xlsx", sheets)).toThrow("inside the device's home");
  expect(() => homes.writeSheet(box.id, join(root, "other.xlsx"), sheets)).toThrow("inside");
});

test("an old bot folder is copied in without overwriting the home", () => {
  const home = homes.ensure(box);
  const old = mkdtempSync(join(tmpdir(), "vidar-old-bot-"));
  try {
    writeFileSync(join(old, "MEMORY.md"), "old");
    writeFileSync(join(old, "probe.py"), "print(1)");
    homes.adopt(box.id, old);
    expect(readFileSync(join(home, "probe.py"), "utf8")).toBe("print(1)");
    expect(readFileSync(join(home, "MEMORY.md"), "utf8")).not.toBe("old");
  } finally {
    rmSync(old, { recursive: true, force: true });
  }
});

test("a briefing brings the memory, the end of today's journal and recent events without heartbeats", () => {
  const today = new Date(2026, 11, 2, 15, 0, 0);
  const dated = new DeviceHomes({ root, now: () => today });
  const home = dated.ensure(box);
  writeFileSync(join(home, "MEMORY.md"), "## Where I stopped\nFrame 0x2C decoded; 0x31 next.");
  dated.journal(box.id, message({ event: { kind: "wake", trigger: "goal", text: "Go on." } }));
  dated.journal(
    box.id,
    message({
      event: { kind: "tool_call", callId: "1", name: "device_command", input: { cmd: "RF SNIFF" } },
    }),
  );
  const at = new Date(2026, 11, 2, 14, 0).toISOString();
  dated.event(box.id, { name: "heartbeat", at, data: { rssi: -66 } });
  dated.event(box.id, { name: "online", at, data: { fw: "0.6.5" } });
  const briefing = dated.briefing(box.id) as string;
  expect(briefing).toContain("Frame 0x2C decoded; 0x31 next.");
  expect(briefing).toContain("The end of journal/2026-12-02.md:");
  expect(briefing).toContain("`device_command`");
  expect(briefing).toContain('- 14:00:00 online {"fw":"0.6.5"}');
  expect(briefing).not.toContain("rssi");
  // The system prompt's part stays the same whatever the memory says, for the prompt cache.
  expect(dated.context(box.id)).not.toContain("0x31");
});

test("a briefing with nothing written yet says so", () => {
  homes.ensure(box);
  writeFileSync(join(root, "test-device-rf", "MEMORY.md"), "");
  const briefing = homes.briefing(box.id) as string;
  expect(briefing).toContain("(empty: start it this turn)");
  expect(briefing).toContain("The journal is empty so far.");
  expect(briefing).toContain("No board events since yesterday.");
  expect(homes.briefing("fa-none")).toBeUndefined();
});

test("a wake's message with its goal reminder and briefing is not journaled again", () => {
  homes.ensure(box);
  homes.journal(box.id, message({ event: { kind: "wake", trigger: "goal", text: "Go on with your goal." } }));
  homes.journal(
    box.id,
    message({
      role: "user",
      text: "Go on with your goal.\n\nYour goal, until it is done: decode RF\n\n--- From your home",
    }),
  );
  const journal = readFileSync(join(root, "test-device-rf", "journal", "2026-12-02.md"), "utf8");
  expect(journal).not.toContain("decode RF");
  expect(journal).not.toContain("From your home");
});

test("a home's folders list newest first and its files read as text or pictures, never outside it", () => {
  const home = homes.ensure(box);
  writeFileSync(join(home, "reports", "rf.md"), "# RF");
  writeFileSync(join(home, "camera", "a.jpg"), Buffer.from([0xff, 0xd8, 0xff]));
  const top = homes.list(box.id).map((f) => f.path);
  expect(top).toContain("README.md");
  expect(top).toContain("reports");
  expect(top).not.toContain(".vidar");
  expect(homes.list(box.id, "reports")).toMatchObject([{ path: "reports/rf.md", folder: false, size: 4 }]);
  expect(homes.read(box.id, "reports/rf.md").text).toBe("# RF");
  expect(homes.read(box.id, "camera/a.jpg").dataUrl).toBe("data:image/jpeg;base64,/9j/");
  expect(() => homes.read(box.id, "../x.md")).toThrow("outside");
  expect(() => homes.list(box.id, "../..")).toThrow("outside");
  expect(() => homes.read(box.id, "reports/none.md")).toThrow("No file");
  writeFileSync(join(home, "firmware", "app.bin"), "x");
  expect(() => homes.read(box.id, "firmware/app.bin")).toThrow("Only text files and pictures");
});

const FIXTURES = join(import.meta.dir, "fixtures");

test("a journal day parses into entries, newest first, with steps, failures, peers, errors and the answer", () => {
  const entries = parseJournal(readFileSync(join(FIXTURES, "journal-day.md"), "utf8"));
  expect(entries.map((e) => e.time)).toEqual(["16:09:33", "15:21:19", "15:20:22"]);
  const [labels, queue, update] = entries as [JournalEntry, JournalEntry, JournalEntry];
  expect(update).toMatchObject({ trigger: "message", prompt: "0.8.0 is out, update it" });
  expect(update.steps).toHaveLength(9);
  expect(update.steps[0]).toEqual({
    kind: "tool",
    time: "15:20:24",
    name: "device_firmware",
    text: '{"op":"releases"}',
  });
  expect(update.answer).toStartWith("I started updating the ESP");
  // An empty quoted line stays a paragraph break inside the answer.
  expect(update.answer).toContain("yet.\n\n**Before it started**");
  expect(queue.steps).toHaveLength(2);
  expect(queue.answer).toContain("2. Then I update the STM");

  expect(labels.prompt).toBe("I labeled from the local page, did it arrive?");
  expect(labels.steps.map((s) => s.kind)).toEqual([
    "tool",
    "tool",
    "tool",
    "tool",
    "said",
    "tool",
    "peer",
    "peer",
    "error",
  ]);
  expect(labels.steps[2]).toMatchObject({ name: "shell", failed: "exit code 1: the file is locked" });
  expect(labels.steps[4]).toEqual({ kind: "said", time: "", text: "Decode the label before/after frames." });
  expect(labels.steps[6]).toEqual({
    kind: "peer",
    time: "16:09:55",
    name: "Field technician",
    direction: "out",
    text: "the off command is proven now",
  });
  expect(labels.steps[7]).toMatchObject({ direction: "in", text: "noted, thanks" });
  expect(labels.steps[8]).toEqual({
    kind: "error",
    time: "16:09:58",
    text: "The model's rate limit was reached",
  });
  expect(labels.answer).toStartWith("Yes, both labels you made arrived");
  expect(labels.answer).toContain("| OFF | 16:07:46 |");
});

test("a wake's section keeps its trigger and text; a heading inside a message does not start an entry", () => {
  const entries = parseJournal(
    "# Journal, 2026-12-08\n\n## 09:00:00 · goal\n\nGo on with your goal.\n\n## Plan\n\n- 09:00:01 `device_status` {}\n\n> Done.\n\n",
  );
  expect(entries).toEqual([
    {
      time: "09:00:00",
      trigger: "goal",
      prompt: "Go on with your goal.\n\n## Plan",
      steps: [{ kind: "tool", time: "09:00:01", name: "device_status", text: "{}" }],
      answer: "Done.",
    },
  ]);
});

test("the work done view reads journal days, notes, reports and events from the home, within its caps", () => {
  const home = homes.ensure(box);
  copyFileSync(join(FIXTURES, "journal-day.md"), join(home, "journal", "2026-12-07.md"));
  writeFileSync(
    join(home, "journal", "2026-12-08.md"),
    "# Journal, 2026-12-08\n\n## 10:00:00 · interval\n\nCheck.\n",
  );
  writeFileSync(join(home, "journal", "notes.md"), "not a day");
  const newest = homes.worklog(box.id, { view: "journal" });
  expect(newest).toMatchObject({ view: "journal", days: ["2026-12-08", "2026-12-07"], day: "2026-12-08" });
  const chosen = homes.worklog(box.id, { view: "journal", day: "2026-12-07" });
  expect(chosen.view === "journal" && chosen.entries.length).toBe(3);
  // A day without a journal falls back to the newest.
  expect(homes.worklog(box.id, { view: "journal", day: "2020-01-01" })).toMatchObject({ day: "2026-12-08" });
  // A journal past the cap is read to its last whole line and said to be cut.
  writeFileSync(
    join(home, "journal", "2026-12-09.md"),
    `## 08:00:00 · message\n\nhi\n\n${"- 08:00:01 `device_status` {}\n".repeat(WORKLOG_CAPS.journal / 20)}`,
  );
  const big = homes.worklog(box.id, { view: "journal", day: "2026-12-09" });
  expect(big.view === "journal" && big.truncated).toBe(true);
  expect(big.view === "journal" && big.entries[0]?.steps.at(-1)?.text).toBe("{}");

  writeFileSync(join(home, "NOTES.md"), "# Notes");
  writeFileSync(join(home, "COMMISSIONING.md"), "x".repeat(WORKLOG_CAPS.note + 10));
  const notes = homes.worklog(box.id, { view: "notes" });
  expect(notes.view === "notes" && notes.docs.map((d) => [d.name, d.truncated])).toEqual([
    ["NOTES.md", false],
    ["MEMORY.md", false],
    ["README.md", false],
    ["COMMISSIONING.md", true],
  ]);

  writeFileSync(join(home, "reports", "decode.py"), "print('hi')\n");
  writeFileSync(join(home, "reports", "loop.ps1"), "Write-Host hi\n");
  writeFileSync(join(home, "reports", "sheet.xlsx"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0]));
  const reports = homes.worklog(box.id, { view: "reports" });
  expect(
    reports.view === "reports" && Object.fromEntries(reports.files.map((f) => [f.name, f.text])),
  ).toEqual({ "decode.py": true, "loop.ps1": true, "sheet.xlsx": false });
  expect(homes.worklog(box.id, { view: "report", name: "loop.ps1" })).toMatchObject({
    text: "Write-Host hi\n",
  });
  expect(() => homes.worklog(box.id, { view: "report", name: "sheet.xlsx" })).toThrow("not a text file");
  expect(() => homes.worklog(box.id, { view: "report", name: "../MEMORY.md" })).toThrow("outside");
  expect(() => homes.worklog(box.id, { view: "report", name: "..\\..\\x.md" })).toThrow("outside");
  expect(() => homes.worklog(box.id, { view: "report", name: "none.md" })).toThrow("No report");

  const line = (at: string, name: string, data: object = {}) => `${JSON.stringify({ at, name, ...data })}\n`;
  writeFileSync(
    join(home, "events", "2026-12-07.jsonl"),
    line("2026-12-07T11:00:00.000Z", "online", { fw: "0.8.0", rssi: -62, heap: { free: 1 } }) +
      line("2026-12-07T11:01:00.000Z", "heartbeat") +
      "{torn\n" +
      line("2026-12-07T13:10:39.184Z", "fault", { fault: { code: "F02", active: true, detail: "pending" } }),
  );
  for (const day of ["2026-12-01", "2026-12-02", "2026-12-03"])
    writeFileSync(join(home, "events", `${day}.jsonl`), line(`${day}T10:00:00.000Z`, "offline"));
  const events = homes.worklog(box.id, { view: "events" });
  expect(events.view === "events" && events.events).toEqual([
    {
      at: "2026-12-07T13:10:39.184Z",
      name: "fault",
      data: { "fault.code": "F02", "fault.active": true, "fault.detail": "pending" },
    },
    { at: "2026-12-07T11:00:00.000Z", name: "online", data: { fw: "0.8.0", rssi: -62 } },
    { at: "2026-12-03T10:00:00.000Z", name: "offline", data: {} },
    { at: "2026-12-02T10:00:00.000Z", name: "offline", data: {} },
  ]);
  writeFileSync(
    join(home, "events", "2026-12-08.jsonl"),
    Array.from({ length: 300 }, (_, i) =>
      line(`2026-12-08T10:${String(i % 60).padStart(2, "0")}:00.000Z`, "label"),
    ).join(""),
  );
  const many = homes.worklog(box.id, { view: "events" });
  expect(many.view === "events" && many.events.length).toBe(WORKLOG_CAPS.eventCount);
});

const vrfCard = () => JSON.parse(readFileSync(join(FIXTURES, "protocol-vrf-card.json"), "utf8"));

test("a protocol card in the home and an older one in Vidar merge into the newer, the other filling gaps", () => {
  const home = homes.ensure(box);
  const file = vrfCard();
  writeFileSync(join(home, "protocols", "vrf-x-y-397f9328.json"), JSON.stringify(file));
  writeFileSync(
    join(home, "protocols", "protocols.json"),
    JSON.stringify({ format: "vidar.protocol/1", protocols: [file] }),
  );
  const older = card({
    id: "397f9328",
    title: "VRF line (old title)",
    brand: "VRF maker",
    commands: file.commands.slice(0, 7),
    fields: file.fields.slice(0, 11),
    updatedAt: "2026-12-04T09:00:00.000Z",
  });
  const views = homes.protocolViews(box.id, [older]);
  expect(views).toHaveLength(1);
  const [view] = views as [ProtocolView];
  expect(view).toMatchObject({
    id: "397f9328",
    source: "both",
    title: "VRF X-Y wired remote line",
    brand: "VRF maker",
  });
  expect(view.commands).toHaveLength(9);
  expect(view.fields).toHaveLength(13);
  expect(view.commands.filter((c) => c.status === "verified")).toHaveLength(6);
  expect(view.commands[1]?.evidence).toEqual([
    { kind: "owner", detail: "Labeled OFF from the local page" },
    { kind: "bus", detail: "8701AE… the unit answered off" },
  ]);
  // A newer card in the database wins over the home's copy; a tie goes to the database too.
  const newer = card({ id: "397f9328", title: "Renamed in Vidar", updatedAt: "2026-12-08T00:00:00.000Z" });
  expect(homes.protocolViews(box.id, [newer])[0]).toMatchObject({
    title: "Renamed in Vidar",
    source: "both",
  });
  expect(homes.protocolViews(box.id, [newer])[0]?.commands).toHaveLength(9);
  const tie = card({ id: "397f9328", title: "Tie in Vidar", updatedAt: file.updatedAt });
  expect(homes.protocolViews(box.id, [tie])[0]?.title).toBe("Tie in Vidar");
});

test("a card in Zuro's shape reads like Vidar's, beside Vidar's own cards", () => {
  const zuro = {
    name: "Toshiba remote line",
    unit: "Indoor unit",
    commands: [
      {
        name: "Power",
        does: "Turns it on",
        direction: "tx",
        frame: "AA 05 01",
        verified: true,
        evidence: "The unit beeped",
      },
      { name: "Status", direction: "rx", verified: false },
    ],
    fields: [{ byte: 2, bits: "0-3", name: "Mode", values: { "1": "cool", "2": "heat" }, verified: false }],
    updatedAt: "2026-12-10T08:00:00.000Z",
  };
  const views = mergeProtocols([card()], [{ ...zuro, id: "toshiba-remote-line" }]);
  expect(views.map((v) => [v.id, v.source])).toEqual([
    ["toshiba-remote-line", "home"],
    ["c1a2b3c4", "vidar"],
  ]);
  expect(views[0]).toMatchObject({
    title: "Toshiba remote line",
    unit: "Indoor unit",
    commands: [
      {
        name: "Power",
        meaning: "Turns it on",
        direction: "to_unit",
        frame: "AA 05 01",
        status: "verified",
        evidence: [{ detail: "The unit beeped" }],
      },
      { name: "Status", direction: "from_unit", status: "guess", evidence: [] },
    ],
    fields: [
      { byte: "2", bits: "0-3", name: "Mode", values: "1=cool, 2=heat", status: "guess", evidence: [] },
    ],
  });
  // A home's Zuro card is found by its file name.
  const home = homes.ensure(box);
  writeFileSync(join(home, "protocols", "toshiba-remote-line.json"), JSON.stringify(zuro));
  writeFileSync(join(home, "protocols", "broken.json"), "{");
  expect(homes.protocolViews(box.id, []).map((v) => v.id)).toEqual(["toshiba-remote-line"]);
});
