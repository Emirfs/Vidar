import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProfileSettings } from "@vidar/protocol";
import {
  findProfile,
  formatProfile,
  loadProfiles,
  PROFILE_MAX_BYTES,
  profileFileName,
  profileFrom,
  TOOL_NAMES,
} from "./profiles.ts";

let home: string;
let project: string;

const agents = (root: string) => join(root, ".vidar", "agents");

async function profile(root: string, file: string, text: string): Promise<string> {
  await mkdir(agents(root), { recursive: true });
  const path = join(agents(root), file);
  await writeFile(path, text);
  return path;
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "vidar-profiles-"));
  project = join(home, "work");
  await mkdir(project);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

test("front matter is read with inline and block lists, quotes and comments; the body is the instructions", async () => {
  await profile(
    project,
    "reviewer.md",
    [
      "---",
      "# What a reviewer may do",
      'description: "Reviews: never edits"',
      "model: anthropic/claude-sonnet-4-5",
      "approvals: always-ask",
      "thinking: high",
      "tools: [read, 'grep', glob]",
      "---",
      "",
      "Point out bugs first.",
      "",
    ].join("\r\n"),
  );
  await profile(
    project,
    "fixer.md",
    ["---", "name: Fixer", "tools:", "  - read", "  - edit", "advisor: openai/gpt-5", "---", "Fix it."].join(
      "\n",
    ),
  );
  await profile(project, "plain.md", "Only instructions, no front matter.");

  const { profiles, problems } = await loadProfiles(project, home);
  expect(problems).toEqual([]);
  expect(profiles).toEqual([
    {
      name: "Fixer",
      source: "project",
      path: join(agents(project), "fixer.md"),
      tools: ["read", "edit"],
      advisor: "openai/gpt-5",
      instructions: "Fix it.",
    },
    {
      name: "plain",
      source: "project",
      path: join(agents(project), "plain.md"),
      instructions: "Only instructions, no front matter.",
    },
    {
      name: "reviewer",
      description: "Reviews: never edits",
      source: "project",
      path: join(agents(project), "reviewer.md"),
      model: "anthropic/claude-sonnet-4-5",
      approvals: "always-ask",
      thinking: "high",
      tools: ["read", "grep", "glob"],
      instructions: "Point out bugs first.",
    },
  ]);
});

test("files that are not valid profiles become problems with a reason; the rest still load", async () => {
  const cases: Record<string, string> = {
    "mode.md": "---\napprovals: sometimes\n---\n",
    "model.md": "---\nmodel: gpt-5\n---\n",
    "unknown.md": "---\ncolor: blue\n---\n",
    "twice.md": "---\nmodel: a/b\nmodel: c/d\n---\n",
    "scalar-list.md": "---\nmodel: [a/b]\n---\n",
    "list-scalar.md": "---\ntools: read\n---\n",
    "orphan.md": "---\n- read\n---\n",
    "open.md": "---\nmodel: a/b\n",
    "tool.md": "---\ntools: [read, Read]\n---\n",
  };
  await Promise.all(Object.entries(cases).map(([file, text]) => profile(home, file, text)));
  await profile(home, "big.md", `---\n---\n${"x".repeat(PROFILE_MAX_BYTES)}`);
  await profile(home, "good.md", "---\ndescription: fine\n---\n");
  await profile(home, "notes.txt", "---\ncolor: blue\n---\n");

  const { profiles, problems } = await loadProfiles(project, home);
  expect(profiles.map((p) => p.name)).toEqual(["good"]);
  const byFile = Object.fromEntries(problems.map((p) => [p.path.split(/[\\/]/).at(-1), p.error]));
  expect(Object.keys(byFile).sort()).toEqual([...Object.keys(cases), "big.md"].sort());
  expect(byFile["mode.md"]).toContain("approvals");
  expect(byFile["model.md"]).toContain("model");
  expect(byFile["unknown.md"]).toBe('Line 2: unknown setting "color".');
  expect(byFile["twice.md"]).toBe('Line 3: "model" is set twice.');
  expect(byFile["open.md"]).toBe("The front matter has no closing --- line.");
  expect(byFile["big.md"]).toBe("The file is larger than 64 KB.");
  expect(byFile["tool.md"]).toStartWith('tools: no tool named "Read". Tools: ');
  expect(byFile["tool.md"]).toContain("grep");
});

test("end-of-line comments are dropped outside quotes, and a value in brackets is a list only when it ends in one", async () => {
  await profile(
    project,
    "wip.md",
    [
      "---",
      "description: [WIP] reviewer",
      "model: anthropic/claude-sonnet-4-5  # cheap enough",
      "approvals: write #  files only",
      'advisor: "openai/gpt-5" # the second opinion',
      "tools: [read, grep] # no edits",
      "---",
    ].join("\n"),
  );
  await profile(
    project,
    "hash.md",
    ["---", 'description: "Fixes # in titles" # quoted', "tools:", "  - read # main", "  - edit", "---"].join(
      "\n",
    ),
  );
  const { profiles, problems } = await loadProfiles(project, home);
  expect(problems).toEqual([]);
  expect(
    profiles.map(({ name, description, model, approvals, advisor, tools }) => ({
      name,
      description,
      model,
      approvals,
      advisor,
      tools,
    })),
  ).toEqual([
    {
      name: "hash",
      description: "Fixes # in titles",
      model: undefined,
      approvals: undefined,
      advisor: undefined,
      tools: ["read", "edit"],
    },
    {
      name: "wip",
      description: "[WIP] reviewer",
      model: "anthropic/claude-sonnet-4-5",
      approvals: "write",
      advisor: "openai/gpt-5",
      tools: ["read", "grep"],
    },
  ]);
});

test("profiles may name every tool the engine can offer", () => {
  for (const name of ["read", "edit", "shell", "ask", "task", "memory", "notes", "device_list", "jira_issue"])
    expect(TOOL_NAMES).toContain(name);
});

test("formatProfile writes what the parser reads back, field for field", () => {
  const settings: AgentProfileSettings[] = [
    {
      name: "Code Reviewer",
      description: '[WIP] checks # signs and "doubles"',
      model: "anthropic/claude-sonnet-4-5",
      approvals: "always-ask",
      thinking: "high",
      tools: ["read", "grep", "glob"],
      advisor: "openai/gpt-5",
      prewalk: "local/qwen3:8b",
      helpers: "anthropic/claude-haiku-4-5",
      summarizer: "google/gemini-2.5-flash",
      reviewer: "openai/gpt-5-mini",
      instructions: "First line.\r\n\n# A heading, not a comment\n---\n- not a list item\n  indented",
    },
    { name: "#hash", description: " padded ", tools: [], instructions: "" },
    { name: "[list]", description: "", instructions: "x" },
    { name: '"quoted"', description: "a # b", instructions: "" },
  ];
  for (const profile of settings) {
    const text = formatProfile(profile);
    const read = profileFrom(text, profileFileName(profile.name), "user");
    expect(read).toEqual({
      ...profile,
      instructions: profile.instructions.replace(/\r\n/g, "\n").trim(),
      source: "user",
      path: profileFileName(profile.name),
    });
  }
  expect(formatProfile(settings[0] as AgentProfileSettings)).toStartWith(
    "---\nname: Code Reviewer\ndescription: '[WIP] checks",
  );
});

test("formatProfile refuses what a saved file would show as a problem", () => {
  expect(() => formatProfile({ name: "a", tools: ["Read"], instructions: "" })).toThrow(
    'no tool named "Read"',
  );
  expect(() => formatProfile({ name: "a", model: "gpt-5", instructions: "" })).toThrow("model");
  expect(() => formatProfile({ name: "a", description: "two\nlines", instructions: "" })).toThrow(
    "description: one line only.",
  );
  expect(() => formatProfile({ name: "a", description: `it's "both" # x`, instructions: "" })).toThrow(
    "both kinds of quote marks",
  );
});

test("a profile's file name keeps to safe characters", () => {
  expect(profileFileName("Code Reviewer")).toBe("code-reviewer.md");
  expect(profileFileName("../../etc/passwd")).toBe("etc-passwd.md");
  expect(profileFileName("Çevirmen")).toBe("cevirmen.md");
  expect(profileFileName("CON")).toBe("con-profile.md");
  expect(profileFileName("***")).toBe("profile.md");
});

test("a project profile hides the user's of the same name; in the home folder the user's are read once", async () => {
  await profile(home, "review.md", "---\ndescription: mine\n---\nUser text.");
  await profile(home, "helper.md", "Helps.");
  await profile(project, "review.md", "---\ndescription: the project's\n---\nProject text.");

  const { profiles } = await loadProfiles(project, home);
  expect(profiles.map((p) => [p.name, p.source, p.description])).toEqual([
    ["helper", "user", undefined],
    ["review", "project", "the project's"],
  ]);
  expect((await findProfile(project, home, "review"))?.instructions).toBe("Project text.");
  expect(await findProfile(project, home, "missing")).toBeUndefined();

  const atHome = await loadProfiles(home, home);
  expect(atHome.profiles.map((p) => [p.name, p.source])).toEqual([
    ["helper", "user"],
    ["review", "user"],
  ]);
});

test("two files of one folder with the same name: the first by file name wins, the other is a problem", async () => {
  await profile(project, "a.md", "---\nname: same\n---\nA");
  await profile(project, "b.md", "---\nname: same\n---\nB");
  const { profiles, problems } = await loadProfiles(project, home);
  expect(profiles.map((p) => p.instructions)).toEqual(["A"]);
  expect(problems).toEqual([
    { path: join(agents(project), "b.md"), error: 'Another file in this folder is already named "same".' },
  ]);
});

test("profiles still in the old .cockpit/agents folder load, and one of the same name in .vidar/agents wins", async () => {
  const legacy = join(project, ".cockpit", "agents");
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, "old.md"), "---\nname: old\n---\nOld instructions.");
  await writeFile(join(legacy, "both.md"), "---\nname: both\n---\nLegacy.");
  await profile(project, "both.md", "---\nname: both\n---\nCurrent.");

  const { profiles } = await loadProfiles(project, home);
  expect(profiles.map((p) => [p.name, p.instructions])).toEqual([
    ["both", "Current."],
    ["old", "Old instructions."],
  ]);
});
