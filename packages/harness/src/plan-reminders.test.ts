import { describe, expect, test } from "bun:test";
import type { TodoItem } from "@vidar/protocol";
import {
  awaitingAnswer,
  DEFAULT_PLAN_REMINDERS,
  FIRST_PLAN,
  FIRST_PLAN_CHECKED,
  PlanGuard,
  type PlanReminderSettings,
  sessionPlanSettings,
} from "./plan-reminders.ts";

const plan = (...statuses: TodoItem["status"][]): TodoItem[] =>
  statuses.map((status, index) => ({ text: `Step ${index + 1}`, status }));

function guard(settings: Partial<PlanReminderSettings> = {}) {
  let current: PlanReminderSettings = { ...DEFAULT_PLAN_REMINDERS, ...settings };
  const planGuard = new PlanGuard(() => current);
  return {
    planGuard,
    set(next: Partial<PlanReminderSettings>) {
      current = { ...current, ...next };
    },
  };
}

describe("stop reminder", () => {
  test("open steps get a reminder that lists them by their number in the plan", () => {
    const { planGuard } = guard();
    const reminder = planGuard.stop(plan("done", "in_progress", "pending"), "Done for now.");
    expect(reminder).toMatchObject({ open: ["Step 2", "Step 3"], attempt: 1, max: 3 });
    expect(reminder?.text).toContain("2. Step 2\n3. Step 3");
    expect(reminder?.text).toContain("(Reminder 1/3)");
  });

  test("a finished or empty plan lets the turn end; a dropped step counts as closed", () => {
    const { planGuard } = guard();
    expect(planGuard.stop(plan("done", "done"), "All done.")).toBeUndefined();
    expect(planGuard.stop(plan("done", "dropped"), "The login page waits for the design.")).toBeUndefined();
    expect(planGuard.stop(plan("dropped", "pending"), "Stop.")?.open).toEqual(["Step 2"]);
    expect(planGuard.stop([], "Hello.")).toBeUndefined();
  });

  test("a reminder that brought no tool call is not repeated", () => {
    const { planGuard } = guard();
    expect(planGuard.stop(plan("pending"), "Stopping.")).toBeDefined();
    expect(planGuard.stop(plan("pending"), "Still stopping.")).toBeUndefined();
    planGuard.onToolResult("read", false);
    expect(planGuard.stop(plan("pending"), "Stopping again.")?.attempt).toBe(2);
  });

  test("at most max reminders per user message; a new message starts over", () => {
    const { planGuard } = guard({ max: 2 });
    for (const attempt of [1, 2]) {
      expect(planGuard.stop(plan("pending"), "Stop.")?.attempt).toBe(attempt);
      planGuard.onToolResult("edit", true);
    }
    expect(planGuard.stop(plan("pending"), "Stop.")).toBeUndefined();
    planGuard.resetCycle();
    expect(planGuard.stop(plan("pending"), "Stop.")?.attempt).toBe(1);
  });

  test("an answer that waits for the user is left alone", () => {
    const { planGuard } = guard();
    expect(
      planGuard.stop(plan("pending"), "Which board should I flash first, the Mitsubishi or the Toshiba?"),
    ).toBeUndefined();
    expect(planGuard.stop(plan("pending"), "Önce hangisini yapayım?")).toBeUndefined();
  });

  test("off, or max 0, means no reminder", () => {
    const { planGuard, set } = guard({ enabled: false });
    expect(planGuard.stop(plan("pending"), "Stop.")).toBeUndefined();
    set({ enabled: true, max: 0 });
    expect(planGuard.stop(plan("pending"), "Stop.")).toBeUndefined();
  });
});

describe("mid-run nudge", () => {
  test("12 changes without a plan update bring a nudge, at most twice until the plan changes", () => {
    const { planGuard } = guard();
    const changes = (count: number) => {
      for (let index = 0; index < count; index++) planGuard.onToolResult("edit", true);
    };
    changes(11);
    expect(planGuard.nudge(plan("pending", "pending"))).toBeUndefined();
    changes(1);
    expect(planGuard.nudge(plan("pending", "pending"))).toContain("2 steps of your plan still open");
    changes(12);
    expect(planGuard.nudge(plan("pending"))).toContain("1 step of your plan still open");
    changes(12);
    expect(planGuard.nudge(plan("pending"))).toBeUndefined();
    planGuard.onPlanChanged();
    expect(planGuard.nudge(plan("pending"))).toBeDefined();
  });

  test("reads, failures and a todo call do not count as changes", () => {
    const { planGuard } = guard();
    for (let index = 0; index < 20; index++) planGuard.onToolResult("read", false);
    expect(planGuard.nudge(plan("pending"))).toBeUndefined();
    for (let index = 0; index < 11; index++) planGuard.onToolResult("edit", true);
    planGuard.onToolResult("todo", false);
    planGuard.onToolResult("edit", true);
    expect(planGuard.nudge(plan("pending"))).toBeUndefined();
  });
});

describe("first plan", () => {
  test("with the setting on, the first message of a conversation must start with a plan", () => {
    const { planGuard } = guard({ firstPlan: true });
    expect(planGuard.firstPlan("Add a login page and fix the footer.", true, [], false)).toBe(FIRST_PLAN);
    // Surfaces and checks are asked for only while the gate that refuses a step without one is on.
    expect(FIRST_PLAN).not.toContain("check");
    expect(planGuard.firstPlan("Add a login page and fix the footer.", true, [], true)).toBe(
      FIRST_PLAN_CHECKED,
    );
  });

  test("not by default, for later messages, a plan that exists, a question, or when switched off", () => {
    expect(guard().planGuard.firstPlan("Add a login page.", true, [], false)).toBeUndefined();
    const { planGuard, set } = guard({ firstPlan: true });
    expect(planGuard.firstPlan("Add a login page.", false, [], false)).toBeUndefined();
    expect(planGuard.firstPlan("Add a login page.", true, plan("pending"), false)).toBeUndefined();
    expect(planGuard.firstPlan("What does this repo do?", true, [], false)).toBeUndefined();
    expect(planGuard.firstPlan("Merhaba!", true, [], false)).toBeUndefined();
    set({ firstPlan: false });
    expect(planGuard.firstPlan("Add a login page.", true, [], false)).toBeUndefined();
  });
});

describe("session settings", () => {
  test("a bot gets at most one reminder and no first plan; a consultation none", () => {
    const chosen = { enabled: true, max: 4, firstPlan: true };
    expect(sessionPlanSettings(chosen, { consult: false, bot: false })).toEqual(chosen);
    expect(sessionPlanSettings(chosen, { consult: false, bot: true })).toEqual({
      enabled: true,
      max: 1,
      firstPlan: false,
    });
    expect(sessionPlanSettings(chosen, { consult: true, bot: false }).enabled).toBe(false);
  });
});

describe("awaitingAnswer", () => {
  test.each([
    "Should I also update the README?",
    "Do you want the old branch deleted?",
    "Let me know which one you prefer.",
    "If you confirm, I'll push it.",
    "Devam edeyim mi?",
    "Hangisini tercih edersin?",
    "Onaylarsan birleştiririm.",
    "Pick one:\n\n- Keep the old API\n- Move to the new one\n\nWhich do you want?",
    "Q1: Which port is the STM on?",
  ])("waits: %p", (text) => {
    expect(awaitingAnswer(text)).toBe(true);
  });

  test.each([
    "Done. The tests pass.",
    "I changed `foo?: string` to required.",
    "What changed:\n\n- the parser\n- the tests",
    "Bitti, testler geçiyor.",
    "",
  ])("does not wait: %p", (text) => {
    expect(awaitingAnswer(text)).toBe(false);
  });
});
