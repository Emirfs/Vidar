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
  [`pr list ${RELEASE_REPO} pulls`]: [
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
    // The release pull requests: the open one, and 0.4.0's.
    pull(80, {
      state: "OPEN",
      title: "chore: release 0.4.1",
      headRefName: "release-please--branches--main--components--vidar",
    }),
    pull(78, { title: "chore: release 0.4.0", mergedAt: "2026-12-12T08:00:00Z" }),
  ],
  [`pr list ${OTHER} pulls`]: [pull(5, { mergedAt: "2026-12-11T10:00:00Z" })],
  "api user": "octo\n",
};

function fixtureGh(calls: string[][], answers = FIXTURES): Gh {
  return async (args) => {
    calls.push(args);
    const repo = args[args.indexOf("--repo") + 1];
    const key =
      args[0] === "search"
        ? "search"
        : args[0] === "api"
          ? "api user"
          : args[0] === "pr"
            ? `pr list ${repo} ${args.includes("--head") ? "release" : "pulls"}`
            : `${args[0]} list ${repo}`;
    const answer = answers[key];
    if (answer === undefined) throw new Error(`no access to ${repo}`);
    return typeof answer === "string" ? answer : JSON.stringify(answer);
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
  const stages = Object.fromEntries(view.pulls.map((p) => [p.number, [p.stage, p.needs]]));
  expect(stages).toEqual({
    71: ["installed", []],
    75: ["needs_you", ["installer"]],
    78: ["needs_you", ["installer"]],
    79: ["merged", []],
    80: ["open", []],
    81: ["needs_you", ["failing"]],
    82: ["needs_you", ["approval", "conflict"]],
    83: ["open", []],
  });
  expect(view.repo).toBe(RELEASE_REPO);
  expect(view.login).toBe("octo");
  expect(view.repos).toEqual([RELEASE_REPO, OTHER]);
});

test("another repository's merged pull requests are done, and Vidar's releases are not read for it", async () => {
  const calls: string[][] = [];
  const view = await timeline(fixtureGh(calls)).view(OTHER);
  expect(view.pulls.map((p) => [p.number, p.stage, p.release])).toEqual([[5, "done", undefined]]);
  expect(view.releases).toEqual([]);
  expect(calls.some((args) => args[0] === "release" || args.includes("--head"))).toBe(false);
});

test("a merged pull request goes into the first release merged after it, a release pull request its own", async () => {
  const view = await timeline(fixtureGh([])).view();
  const release = Object.fromEntries(view.pulls.map((p) => [p.number, p.release]));
  expect(release).toMatchObject({ 71: "0.3.2", 75: "0.4.0", 78: "0.4.0", 79: "0.4.1", 80: "0.4.1" });
  expect(release[81]).toBeUndefined();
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

test("a pull request names its author, branch, most changed files and latest reviews", async () => {
  const answers = {
    ...FIXTURES,
    [`pr list ${RELEASE_REPO} pulls`]: [
      pull(90, {
        state: "OPEN",
        author: { login: "app/dependabot", is_bot: true },
        headRefName: "vidar/engineer/usage",
        headRefOid: "a".repeat(40),
        additions: 60,
        deletions: 9,
        changedFiles: 4,
        files: [
          { path: "a.ts", additions: 1, deletions: 0 },
          { path: "b.ts", additions: 40, deletions: 2 },
          { path: "c.ts", additions: 9, deletions: 7 },
          { path: "d.ts", additions: 10, deletions: 0 },
        ],
        reviewDecision: "APPROVED",
        latestReviews: [
          { author: { login: "vidar-app[bot]" }, state: "APPROVED" },
          { author: null, state: "COMMENTED" },
        ],
      }),
    ],
  };
  const [pr] = (await timeline(fixtureGh([], answers)).view()).pulls;
  expect(pr).toMatchObject({
    author: "app/dependabot",
    authorBot: true,
    branch: "vidar/engineer/usage",
    head: "a".repeat(40),
    changedFiles: 4,
    review: "approved",
    reviews: [{ author: "vidar-app[bot]", state: "approved" }],
  });
  expect(pr?.files.map((file) => file.path)).toEqual(["b.ts", "c.ts", "d.ts"]);
});

test("checks keep their state and a held run counts as waiting", async () => {
  const view = await timeline(fixtureGh([])).view();
  const checks = Object.fromEntries(view.pulls.map((p) => [p.number, p.checks.map((c) => c.state)]));
  expect(checks[81]).toEqual(["failed", "passed"]);
  expect(checks[82]).toEqual(["waiting"]);
  expect(checks[83]).toEqual(["pending"]);
  expect(view.pulls.find((p) => p.number === 83)?.checks[0]?.completedAt).toBeUndefined();
});

test("a repository gh cannot read is named and still offered", async () => {
  const view = await timeline(fixtureGh([]), ["acme/secret"]).view("acme/secret");
  expect(view.failed).toEqual(["acme/secret"]);
  expect(view.pulls).toEqual([]);
  expect(view.repos).toContain("acme/secret");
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
  const reads = () => calls.filter((args) => args[0] === "pr" && !args.includes("--head")).length;
  await Promise.all([prs.view(), prs.view()]);
  expect(reads()).toBe(1);
  now = new Date(NOW.getTime() + 60_000);
  await prs.view();
  expect(reads()).toBe(1);
  await prs.view(RELEASE_REPO, true);
  expect(reads()).toBe(2);
  now = new Date(NOW.getTime() + 200_000);
  await prs.view();
  expect(reads()).toBe(3);
  // Each repository keeps its own reading.
  await prs.view(OTHER);
  expect(reads()).toBe(4);
  expect(new Set(calls.map((args) => args.slice(0, 2).join(" ")))).toEqual(
    new Set(["search prs", "api user", "pr list", "release list", "run list"]),
  );
  // The login is read once.
  expect(calls.filter((args) => args[0] === "api").length).toBe(1);
});
