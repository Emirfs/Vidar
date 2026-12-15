import { afterEach, beforeEach, expect, test } from "bun:test";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { type Gh, GhMissing, PrTimeline, RELEASE_REPO } from "./pr-timeline.ts";

const NOW = new Date("2026-12-15T12:00:00Z");
const OTHER = "acme/firmware";

const check = (name: string, conclusion: string, status = "COMPLETED") => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
  detailsUrl: `https://github.com/${RELEASE_REPO}/actions/runs/${name}`,
  completedAt: status === "COMPLETED" ? "2026-12-10T10:05:00Z" : "0001-01-01T00:00:00Z",
});

const pull = (number: number, fields: Record<string, unknown>) => ({
  number,
  title: `feat: change ${number}`,
  url: `https://github.com/x/y/pull/${number}`,
  isDraft: false,
  state: "MERGED",
  createdAt: "2026-12-05T09:00:00Z",
  mergedAt: null,
  statusCheckRollup: [check("check", "SUCCESS")],
  reviewDecision: "",
  mergeable: "MERGEABLE",
  ...fields,
});

/** gh's answers, as `gh … --json` prints them, by the command's first words and repository. */
const FIXTURES: Record<string, unknown> = {
  search: [{ repository: { nameWithOwner: OTHER } }, { repository: { nameWithOwner: RELEASE_REPO } }],
  [`pr list ${RELEASE_REPO} release`]: [
    {
      number: 80,
      title: "chore: release 0.4.1",
      url: "u80",
      state: "OPEN",
      mergedAt: null,
      mergeCommit: null,
    },
    {
      number: 78,
      title: "chore: release 0.4.0",
      url: "u78",
      state: "MERGED",
      mergedAt: "2026-12-12T08:00:00Z",
      mergeCommit: { oid: "sha78" },
    },
    {
      number: 74,
      title: "chore: release 0.3.2",
      url: "u74",
      state: "MERGED",
      mergedAt: "2026-12-08T08:00:00Z",
      mergeCommit: { oid: "sha74" },
    },
    {
      number: 70,
      title: "chore: release 0.3.1",
      url: "u70",
      state: "CLOSED",
      mergedAt: null,
      mergeCommit: null,
    },
  ],
  [`release list ${RELEASE_REPO}`]: [
    { tagName: "v0.4.0", publishedAt: "2026-12-12T08:01:00Z", isDraft: false },
    { tagName: "v0.3.2", publishedAt: "2026-12-08T08:01:00Z", isDraft: false },
  ],
  [`run list ${RELEASE_REPO}`]: [
    {
      headSha: "sha78",
      status: "completed",
      conclusion: "failure",
      url: "run78",
      updatedAt: "2026-12-12T08:30:00Z",
    },
    {
      headSha: "sha74",
      status: "completed",
      conclusion: "success",
      url: "run74",
      updatedAt: "2026-12-08T08:25:00Z",
    },
  ],
  [`pr list ${RELEASE_REPO} mine`]: [
    // In 0.3.2, which this computer runs.
    pull(71, { mergedAt: "2026-12-07T10:00:00Z" }),
    // In 0.4.0: tagged, its installer failed.
    pull(75, { mergedAt: "2026-12-10T10:00:00Z" }),
    // After 0.4.0: carried by the open release pull request.
    pull(79, { mergedAt: "2026-12-13T10:00:00Z" }),
    pull(81, { state: "OPEN", statusCheckRollup: [check("check", "FAILURE"), check("title", "SUCCESS")] }),
    pull(82, { state: "OPEN", statusCheckRollup: [check("check", "", "WAITING")], mergeable: "CONFLICTING" }),
    pull(83, { state: "OPEN", isDraft: true, statusCheckRollup: [check("check", "", "IN_PROGRESS")] }),
    pull(84, { state: "CLOSED", mergedAt: null }),
  ],
  [`pr list ${OTHER} mine`]: [pull(5, { mergedAt: "2026-12-11T10:00:00Z" })],
};

function fixtureGh(calls: string[][], answers = FIXTURES): Gh {
  return async (args) => {
    calls.push(args);
    const repo = args[args.indexOf("--repo") + 1];
    const key =
      args[0] === "search"
        ? "search"
        : args[0] === "pr"
          ? `pr list ${repo} ${args.includes("--head") ? "release" : "mine"}`
          : `${args[0]} list ${repo}`;
    const answer = answers[key];
    if (answer === undefined) throw new Error(`no access to ${repo}`);
    return JSON.stringify(answer);
  };
}

let db: ServiceDatabase;
beforeEach(() => {
  db = openDatabase(":memory:");
  // This computer ran 0.3.2 from the day it came out.
  db.setGithubState("prs:installs", JSON.stringify({ "0.3.2": "2026-12-08T09:00:00Z" }));
});
afterEach(() => db.close());

const timeline = (gh: Gh, projectRepos: string[] = []) =>
  new PrTimeline({ db, version: "0.3.2", gh, projectRepos: async () => projectRepos, now: () => NOW });

test("each pull request lands in the stage of its way to the installed app", async () => {
  const view = await timeline(fixtureGh([])).view();
  const stages = Object.fromEntries(view.pulls.map((p) => [`${p.repo}#${p.number}`, [p.stage, p.needs]]));
  expect(stages).toEqual({
    [`${RELEASE_REPO}#71`]: ["installed", []],
    [`${RELEASE_REPO}#75`]: ["needs_you", ["installer"]],
    [`${RELEASE_REPO}#79`]: ["merged", []],
    [`${RELEASE_REPO}#81`]: ["needs_you", ["failing"]],
    [`${RELEASE_REPO}#82`]: ["needs_you", ["approval", "conflict"]],
    [`${RELEASE_REPO}#83`]: ["open", []],
    [`${OTHER}#5`]: ["done", []],
  });
  expect(view.repos).toEqual([RELEASE_REPO, OTHER]);
});

test("a merged pull request goes into the first release merged after it", async () => {
  const view = await timeline(fixtureGh([])).view();
  const release = Object.fromEntries(view.pulls.map((p) => [p.number, p.release]));
  expect(release).toMatchObject({ 71: "0.3.2", 75: "0.4.0", 79: "0.4.1", 81: undefined, 5: undefined });
  expect(view.releases.map((r) => r.version)).toEqual(["0.4.1", "0.4.0", "0.3.2"]);
  const [open, failed, installed] = view.releases;
  expect(open).toMatchObject({ number: 80, installed: false });
  expect(open?.mergedAt).toBeUndefined();
  expect(failed).toMatchObject({
    tag: "v0.4.0",
    installer: "failed",
    installerUrl: "run78",
    installed: false,
  });
  expect(installed).toMatchObject({
    tag: "v0.3.2",
    installer: "passed",
    builtAt: "2026-12-08T08:25:00.000Z",
    installed: true,
    installedAt: "2026-12-08T09:00:00Z",
  });
});

test("a release that built is waiting to be installed until the service runs it", async () => {
  const answers = {
    ...FIXTURES,
    [`run list ${RELEASE_REPO}`]: [
      {
        headSha: "sha78",
        status: "completed",
        conclusion: "success",
        url: "run78",
        updatedAt: "2026-12-12T08:30:00Z",
      },
    ],
  };
  const before = await timeline(fixtureGh([], answers)).view();
  expect(before.pulls.find((p) => p.number === 75)?.stage).toBe("released");
  const after = await new PrTimeline({
    db,
    version: "0.4.0",
    gh: fixtureGh([], answers),
    projectRepos: async () => [],
    now: () => NOW,
  }).view();
  expect(after.pulls.find((p) => p.number === 75)?.stage).toBe("installed");
  // Started on 0.4.0 now: that is when 0.4.0 arrived here.
  expect(after.releases.find((r) => r.version === "0.4.0")?.installedAt).toBe(NOW.toISOString());
});

test("the version running when the timeline first looked has no known install time", async () => {
  const fresh = openDatabase(":memory:");
  try {
    const view = await new PrTimeline({
      db: fresh,
      version: "0.3.2",
      gh: fixtureGh([]),
      projectRepos: async () => [],
      now: () => NOW,
    }).view();
    const release = view.releases.find((r) => r.version === "0.3.2");
    expect(release?.installed).toBe(true);
    expect(release?.installedAt).toBeUndefined();
  } finally {
    fresh.close();
  }
});

test("checks keep their state and a held run counts as waiting", async () => {
  const view = await timeline(fixtureGh([])).view();
  const checks = Object.fromEntries(view.pulls.map((p) => [p.number, p.checks.map((c) => c.state)]));
  expect(checks[81]).toEqual(["failed", "passed"]);
  expect(checks[82]).toEqual(["waiting"]);
  expect(checks[83]).toEqual(["pending"]);
  expect(view.pulls.find((p) => p.number === 83)?.checks[0]?.completedAt).toBeUndefined();
});

test("a repository gh cannot read is named, and the rest still shows", async () => {
  const view = await timeline(fixtureGh([]), ["acme/secret"]).view();
  expect(view.failed).toEqual(["acme/secret"]);
  expect(view.pulls.length).toBe(7);
});

test("without gh the view says so and is empty", async () => {
  const view = await timeline(async () => {
    throw new GhMissing("gh is not installed");
  }).view();
  expect(view.noGh).toBe(true);
  expect(view.pulls).toEqual([]);
  expect(view.failed).toBeUndefined();
});

test("a reading is reused for two minutes unless refreshed, and never writes to GitHub", async () => {
  const calls: string[][] = [];
  let now = NOW;
  const prs = new PrTimeline({
    db,
    version: "0.3.2",
    gh: fixtureGh(calls),
    projectRepos: async () => [],
    now: () => now,
  });
  await Promise.all([prs.view(), prs.view()]);
  const once = calls.length;
  now = new Date(NOW.getTime() + 60_000);
  await prs.view();
  expect(calls.length).toBe(once);
  await prs.view(true);
  expect(calls.length).toBe(once * 2);
  now = new Date(NOW.getTime() + 200_000);
  await prs.view();
  expect(calls.length).toBe(once * 3);
  expect(new Set(calls.map((args) => args.slice(0, 2).join(" ")))).toEqual(
    new Set(["search prs", "pr list", "release list", "run list"]),
  );
});
