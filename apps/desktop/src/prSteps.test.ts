import { expect, test } from "bun:test";
import type { BotView, GithubPrsView, MyPull, PrCheck, PrRelease } from "@vidar/protocol";
import { botOf, stepOf, waitingPulls } from "./prSteps.ts";

const check = (state: PrCheck["state"]): PrCheck => ({ name: state, state });

const pull = (fields: Partial<MyPull>): MyPull => ({
  repo: "Emirfs/Vidar",
  number: 1,
  title: "feat: a change",
  url: "https://github.com/Emirfs/Vidar/pull/1",
  draft: false,
  createdAt: "2026-12-15T10:00:00.000Z",
  stage: "open",
  needs: [],
  checks: [check("passed")],
  author: "owner",
  authorBot: false,
  branch: "feat/change",
  head: "a".repeat(40),
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  files: [],
  reviews: [],
  ...fields,
});

const release = (fields: Partial<PrRelease>): PrRelease => ({
  version: "0.9.0",
  number: 50,
  url: "u50",
  installed: false,
  ...fields,
});

test("a failing check outweighs one still running, and a held run waits for the owner", () => {
  expect(stepOf(pull({ checks: [check("pending"), check("failed")] }), undefined)).toBe("failing");
  expect(stepOf(pull({ checks: [check("pending"), check("waiting")] }), undefined)).toBe("approval");
  expect(stepOf(pull({ checks: [check("passed"), check("pending")] }), undefined)).toBe("checks");
});

test("green checks still wait on a conflict or a review before the owner can merge", () => {
  expect(stepOf(pull({ needs: ["conflict"] }), undefined)).toBe("conflict");
  expect(stepOf(pull({ review: "changes" }), undefined)).toBe("changes");
  expect(stepOf(pull({ review: "required" }), undefined)).toBe("review");
  expect(stepOf(pull({ review: "approved" }), undefined)).toBe("ready");
  expect(stepOf(pull({ checks: [] }), undefined)).toBe("ready");
  expect(stepOf(pull({ draft: true, checks: [check("failed")] }), undefined)).toBe("draft");
});

test("a merged pull request waits for its release, its installer, then an update", () => {
  const merged = { mergedAt: "2026-12-15T11:00:00.000Z" };
  expect(stepOf(pull({ ...merged, stage: "merged" }), release({}))).toBe("release");
  const out = release({ mergedAt: "2026-12-15T12:00:00.000Z" });
  expect(stepOf(pull({ ...merged, stage: "released" }), out)).toBe("building");
  expect(stepOf(pull({ ...merged, stage: "released" }), { ...out, installer: "passed" })).toBe("update");
  expect(stepOf(pull({ ...merged, stage: "needs_you", needs: ["installer"] }), out)).toBe("installer");
  expect(stepOf(pull({ ...merged, stage: "installed" }), { ...out, installed: true })).toBe("done");
  expect(stepOf(pull({ ...merged, stage: "done" }), undefined)).toBe("done");
});

test("the bot working a branch is found by its handle on Vidar's and the engineer's branches only", () => {
  const bots = [{ handle: "engineer" }, { handle: "tech" }] as BotView[];
  expect(botOf(pull({ branch: "vidar/engineer/usage" }), bots)?.handle).toBe("engineer");
  expect(botOf(pull({ branch: "bot/tech" }), bots)?.handle).toBe("tech");
  expect(botOf(pull({ branch: "feat/engineer" }), bots)).toBeUndefined();
  expect(botOf(pull({ branch: "vidar/infra/cache" }), bots)).toBeUndefined();
});

test("what waits for the owner counts each pull request to merge and a release to install once", () => {
  const out = release({ mergedAt: "2026-12-15T12:00:00.000Z", installer: "passed" });
  const merged = { mergedAt: "2026-12-15T11:00:00.000Z", stage: "released" as const, release: "0.9.0" };
  const view = {
    releases: [out],
    pulls: [
      pull({ number: 1 }),
      pull({ number: 2, checks: [check("waiting")] }),
      pull({ number: 3, checks: [check("pending")] }),
      pull({ number: 4, ...merged }),
      pull({ number: 5, ...merged }),
    ],
  } as unknown as GithubPrsView;
  expect(waitingPulls(view)).toBe(3);
  expect(waitingPulls(undefined)).toBe(0);
});
