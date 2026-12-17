import { expect, test } from "bun:test";
import type { BotView, ChatSummary, DeviceSummary, RunSummary, WorkspaceState } from "@vidar/protocol";
import { blinkBeat, botHue, chatFace, deviceHue, finishedWork } from "./Face.tsx";

const chat = (fields: Partial<ChatSummary>): ChatSummary =>
  ({ id: "c1", status: "idle", pendingApprovals: [], pendingQuestions: [], ...fields }) as ChatSummary;

const run = (fields: Partial<RunSummary>): RunSummary =>
  ({
    id: "r1",
    engine: "vidar",
    status: "idle",
    pendingApprovals: [],
    pendingQuestions: [],
    ...fields,
  }) as RunSummary;

const bot = (fields: Partial<BotView>): BotView =>
  ({ id: "b1", handle: "mail", state: "listening", ...fields }) as BotView;

const device = (fields: Partial<DeviceSummary>): DeviceSummary =>
  ({
    id: "d1",
    createdAt: "2026-12-01T00:00:00.000Z",
    online: true,
    agent: { enabled: false, paused: false, state: "off", pending: 0 },
    ...fields,
  }) as DeviceSummary;

const workspace = (bots: BotView[], devices: DeviceSummary[]): Pick<WorkspaceState, "bots" | "devices"> =>
  ({ bots, devices: { list: devices } }) as Pick<WorkspaceState, "bots" | "devices">;

test("a bot's chat wears the bot's colour; its work sets the mood, at rest the bot's sleep shows", () => {
  const mail = bot({ chatId: "c1" });
  const ws = workspace([mail], []);
  expect(chatFace(chat({ status: "working" }), ws)).toEqual({
    hue: botHue(mail, []),
    mood: "busy",
    seed: "b1",
  });
  expect(chatFace(chat({}), ws).mood).toBe("awake");
  expect(chatFace(chat({}), workspace([bot({ chatId: "c1", state: "off" })], [])).mood).toBe("asleep");
  // A sleeping bot's chat that works is busy all the same.
  expect(
    chatFace(chat({ status: "working" }), workspace([bot({ chatId: "c1", state: "off" })], [])).mood,
  ).toBe("busy");
});

test("a box's chat wears the box's colour and closes its eyes while the board is offline", () => {
  const boxes = [device({ id: "d0", createdAt: "2026-11-01T00:00:00.000Z" }), device({ chatId: "c1" })];
  const face = chatFace(chat({}), workspace([], boxes));
  expect(face).toEqual({ hue: deviceHue(boxes, "d1"), mood: "awake", seed: "d1" });
  const silent = [device({ chatId: "c1", online: false })];
  expect(chatFace(chat({}), workspace([], silent)).mood).toBe("offline");
});

test("a chat or run with nobody behind it is plain; a question or an approval makes it wait, a failure fail", () => {
  const ws = workspace([bot({ chatId: "other" })], [device({ chatId: "other2" })]);
  expect(chatFace(chat({}), ws)).toEqual({ hue: undefined, mood: "awake", seed: "c1" });
  expect(chatFace(chat({ status: "waiting" }), ws).mood).toBe("waiting");
  expect(chatFace(chat({ pendingQuestions: [{} as ChatSummary["pendingQuestions"][number]] }), ws).mood).toBe(
    "waiting",
  );
  expect(chatFace(run({ status: "starting" }), ws)).toEqual({ hue: undefined, mood: "busy", seed: "r1" });
  expect(
    chatFace(run({ status: "working", pendingApprovals: [{} as RunSummary["pendingApprovals"][number]] }), ws)
      .mood,
  ).toBe("waiting");
  expect(chatFace(run({ status: "failed" }), ws).mood).toBe("failed");
});

test("a run never takes a bot's face, even with the same id as its chat", () => {
  expect(chatFace(run({ id: "c1" }), workspace([bot({ chatId: "c1" })], [])).hue).toBeUndefined();
});

test("only work that came to rest makes a face happy", () => {
  expect(finishedWork("busy", "awake")).toBe(true);
  expect(finishedWork("busy", "asleep")).toBe(true);
  expect(finishedWork("busy", "waiting")).toBe(false);
  expect(finishedWork("busy", "offline")).toBe(false);
  expect(finishedWork("waiting", "awake")).toBe(false);
  expect(finishedWork("awake", "awake")).toBe(false);
});

test("a blink beat is stable per seed and differs between seeds", () => {
  expect(blinkBeat("tester")).toEqual(blinkBeat("tester"));
  expect(blinkBeat("tester")).not.toEqual(blinkBeat("reviewer"));
  for (const seed of ["a", "mail", "toshiba-fan", ":r3:"]) {
    const period = Number.parseFloat(blinkBeat(seed)["--bl"]);
    expect(period).toBeGreaterThanOrEqual(4.2);
    expect(period).toBeLessThan(7.32);
  }
});
