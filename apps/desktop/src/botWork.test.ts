import { afterEach, expect, test } from "bun:test";
import { type BotView, LANGUAGES, type ModelView, WakeTrigger } from "@vidar/protocol";
import {
  botProgress,
  distinctModels,
  formatSpan,
  remainingMs,
  threadProgress,
  WAKE_LABEL,
} from "./botWork.ts";
import { setLanguage, t } from "./i18n.tsx";

afterEach(() => setLanguage("en"));

const NOW = Date.parse("2026-12-03T12:10:00.000Z");

function bot(fields: Partial<BotView>): BotView {
  return {
    id: "b",
    name: "Reviewer",
    handle: "reviewer",
    role: "custom",
    job: "",
    instructions: "",
    model: "fake/echo-1",
    workspace: "/tmp",
    enabled: true,
    paused: false,
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
    state: "listening",
    pending: 0,
    cards: 0,
    lessons: [],
    skills: [],
    ...fields,
  };
}

test("the time left comes from the plan, else from the usual turn length", () => {
  const started = "2026-12-03T12:00:00.000Z";
  // Two of five steps in ten minutes: three more take about fifteen.
  const planned = bot({
    state: "acting",
    turn: { startedAt: started, plan: { done: 2, total: 5, current: "Review" } },
  });
  expect(remainingMs(planned, NOW)).toBe(15 * 60_000);
  expect(botProgress(planned, NOW)).toMatchObject({
    tone: "busy",
    line: "Working for 10 min",
    step: "Step 3 of 5: Review",
    eta: "about 15 min left",
    share: 0.4,
  });
  const usual = bot({ state: "thinking", turn: { startedAt: started }, typicalTurnMs: 14 * 60_000 });
  expect(remainingMs(usual, NOW)).toBe(4 * 60_000);
  // Past its usual length: no time, it says so.
  const late = bot({ state: "thinking", turn: { startedAt: started }, typicalTurnMs: 4 * 60_000 });
  expect(remainingMs(late, NOW)).toBeUndefined();
  expect(botProgress(late, NOW).eta).toBe("taking longer than usual");
});

test("a bot that waits says what for", () => {
  expect(botProgress(bot({ state: "queued", pending: 1, queuePosition: 3 }), NOW).line).toBe(
    "Waiting for a free turn: 2 ahead of it",
  );
  const retrying = botProgress(
    bot({
      state: "retrying",
      failure: {
        kind: "limit",
        message: "429 Too Many Requests",
        at: "2026-12-03T12:09:00.000Z",
        attempts: 2,
        retryAt: "2026-12-03T12:20:00.000Z",
        gaveUp: false,
      },
    }),
    NOW,
  );
  expect(retrying).toMatchObject({ tone: "error", problem: "429 Too Many Requests" });
  expect(retrying.line).toContain("(attempt 3)");
  expect(
    botProgress(
      bot({
        state: "stuck",
        failure: { kind: "auth", message: "401", at: "2026-12-03T12:09:00.000Z", attempts: 1, gaveUp: true },
      }),
      NOW,
    ).line,
  ).toBe("Stopped after 1 error (Sign-in problem)");
});

test("a chat that is not a bot shows its turn from its thread", () => {
  const items = [
    { at: "2026-12-03T11:00:00.000Z", role: "user" },
    { at: "2026-12-03T11:01:00.000Z", event: { kind: "todo", items: [{ text: "Old", status: "done" }] } },
    { at: "2026-12-03T12:05:00.000Z", role: "user" },
    {
      at: "2026-12-03T12:06:00.000Z",
      event: {
        kind: "todo",
        items: [
          { text: "Read", status: "done" },
          { text: "Fix", status: "in_progress" },
        ],
      },
    },
  ];
  expect(threadProgress(items, false, NOW)).toBeUndefined();
  expect(threadProgress(items, true, NOW)).toMatchObject({
    line: "Working for 5 min",
    step: "Step 2 of 2: Fix",
    eta: "about 5 min left",
  });
  expect(formatSpan(80 * 60_000)).toBe("1 h 20 min");
});

test("a (latest) alias and its dated snapshot are listed once, under the plain name", () => {
  const model = (id: string, name: string): ModelView => ({
    ref: `anthropic/${id}`,
    provider: "anthropic",
    id,
    name,
  });
  const models = [
    model("claude-haiku-4-5", "Claude Haiku 4.5 (latest)"),
    model("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
    model("claude-opus-5", "Claude Opus 5"),
  ];
  expect(distinctModels(models).map((m) => [m.id, m.name])).toEqual([
    ["claude-haiku-4-5", "Claude Haiku 4.5"],
    ["claude-opus-5", "Claude Opus 5"],
  ]);
  // A bot already on the snapshot keeps it, and the alias keeps its "(latest)" beside it.
  expect(distinctModels(models, "anthropic/claude-haiku-4-5-20251001").map((m) => m.name)).toEqual([
    "Claude Haiku 4.5 (latest)",
    "Claude Haiku 4.5",
    "Claude Opus 5",
  ]);
});

// A bot woken by GitHub (or a tester by a merge) blanked the whole app in Turkish: its decision log asked
// `t` for a label that did not exist.
test("every wake trigger has its words in every language", () => {
  for (const language of LANGUAGES) {
    setLanguage(language);
    for (const trigger of WakeTrigger.options) expect(t(WAKE_LABEL[trigger])).not.toBe("");
  }
});
