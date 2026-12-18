import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkTask, prepareTask } from "./runner.ts";
import { EVAL_TASKS, reportFailedJob } from "./tasks.ts";

const root = await mkdtemp(join(tmpdir(), "vidar-eval-set-"));
afterAll(() => rm(root, { recursive: true, force: true }));

describe("the eval set", () => {
  test("has 15 to 30 tasks with unique ids, of several kinds", () => {
    expect(EVAL_TASKS.length).toBeGreaterThanOrEqual(15);
    expect(EVAL_TASKS.length).toBeLessThanOrEqual(30);
    expect(new Set(EVAL_TASKS.map((task) => task.id)).size).toBe(EVAL_TASKS.length);
    expect(new Set(EVAL_TASKS.map((task) => task.kind)).size).toBeGreaterThanOrEqual(8);
  });

  test("the failed job of the long report sits in the part a budgeted output leaves out", () => {
    // 12k characters of head and 4k of tail are kept (archive.ts); a line is about 55 characters.
    const job = reportFailedJob();
    expect(job * 55).toBeGreaterThan(14_000);
    expect((4000 - job) * 55).toBeGreaterThan(6_000);
  });

  // Each check must fail on the untouched project and pass after the reference solution, or the task
  // measures nothing.
  for (const task of EVAL_TASKS) {
    test(`${task.id}: the check fails untouched and passes solved`, async () => {
      const untouched = await prepareTask(task, root);
      const before = await checkTask(task, untouched);
      expect(before.pass).toBe(false);
      const solved = await prepareTask(task, root);
      await task.solve(solved);
      const after = await checkTask(task, solved);
      if (!after.pass) throw new Error(after.detail);
    }, 60_000);
  }
});
