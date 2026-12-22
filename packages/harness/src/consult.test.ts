import { expect, test } from "bun:test";
import { cappedApprovals, checkPeerTask } from "./consult.ts";

const target = {
  name: "Emirfs",
  engines: [
    { id: "vidar" as const, label: "Vidar", ok: true },
    { id: "claude" as const, label: "Claude Code", ok: true },
    { id: "omp" as const, label: "omp", ok: false, reason: "not installed" },
  ],
  models: [
    {
      ref: "anthropic/claude-opus-5-5",
      name: "Claude Opus",
      thinkingLevels: ["low" as const, "high" as const],
    },
    { ref: "openai/gpt-9", name: "GPT 9" },
    { ref: "openrouter/gpt-9", name: "GPT 9 (OpenRouter)" },
  ],
};

test("a model is checked against the target's own list before anything starts", () => {
  // Vidar's engine needs a model, and says which ones the target has.
  const none = checkPeerTask(target, { engine: "vidar" });
  expect(none).toMatchObject({ ok: false, error: expect.stringContaining("anthropic/claude-opus-5-5") });
  // A short name that names one model there is resolved; one that names two is refused.
  expect(checkPeerTask(target, { engine: "vidar", model: "claude-opus-5-5" })).toEqual({
    ok: true,
    model: "anthropic/claude-opus-5-5",
  });
  expect(checkPeerTask(target, { engine: "vidar", model: "gpt-9" })).toMatchObject({
    ok: false,
    error: expect.stringContaining("more than one model"),
  });
  expect(checkPeerTask(target, { engine: "vidar", model: "anthropic/claude-x" })).toMatchObject({
    ok: false,
  });
  // Without a list a short name cannot be resolved there: provider/model is asked for.
  const { models: _models, ...unlisted } = target;
  expect(checkPeerTask(unlisted, { engine: "vidar", model: "claude-opus-5-5" })).toMatchObject({
    ok: false,
    error: expect.stringContaining("provider/model"),
  });
});

test("Claude Code is not Vidar's engine with a Claude model; thinking works only there", () => {
  expect(checkPeerTask(target, { engine: "claude", model: "anthropic/claude-opus-5-5" })).toMatchObject({
    ok: false,
    error: expect.stringContaining('Use engine "vidar"'),
  });
  expect(checkPeerTask(target, { engine: "claude", model: "opus" })).toEqual({ ok: true, model: "opus" });
  expect(checkPeerTask(target, { engine: "claude", thinking: "high" })).toMatchObject({ ok: false });
  expect(
    checkPeerTask(target, { engine: "vidar", model: "anthropic/claude-opus-5-5", thinking: "medium" }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("low, high") });
  expect(checkPeerTask(target, { engine: "omp" })).toMatchObject({
    ok: false,
    error: expect.stringContaining("not installed"),
  });
});

test("a handed-over task never gets a looser approval mode than the asking turn", () => {
  expect(cappedApprovals("yolo", "write")).toBe("write");
  expect(cappedApprovals("write", "yolo")).toBe("write");
  // Nothing asked: the asking turn's own mode, so a task handed over in YOLO does not stop to ask.
  expect(cappedApprovals(undefined, "yolo")).toBe("yolo");
  expect(cappedApprovals(undefined, "write")).toBe("write");
  expect(cappedApprovals(undefined, undefined)).toBe("always-ask");
  expect(cappedApprovals(undefined, "plan")).toBe("always-ask");
  expect(cappedApprovals("yolo", undefined)).toBe("always-ask");
  expect(cappedApprovals("write", "plan")).toBe("always-ask");
  expect(cappedApprovals("plan", "write")).toBe("plan");
});
