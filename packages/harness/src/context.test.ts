import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findRules, findSkills, frontMatter, skillRoots, skillTool } from "./context.ts";
import { chatPrompt, contextReminder, systemPrompt } from "./prompt.ts";

let base: string | undefined;

afterEach(async () => {
  if (base !== undefined) await rm(base, { recursive: true, force: true });
  base = undefined;
});

const context = { root: "", signal: new AbortController().signal, beforeWrite: async () => {} };

test("rules come from the folder and every folder above it, nearest first, without repeats", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "vidar-context-")));
  base = dir;
  const project = join(dir, "project");
  await mkdir(project);
  await writeFile(join(dir, "AGENTS.md"), "Outer rule.\n");
  await writeFile(join(project, "AGENTS.md"), "Inner rule.\n");
  await writeFile(join(project, "CLAUDE.md"), "Inner rule.\n");

  const rules = (await findRules(project)).filter((rule) => rule.path.startsWith(dir));
  expect(rules).toEqual([
    { path: join(project, "AGENTS.md"), text: "Inner rule." },
    { path: join(dir, "AGENTS.md"), text: "Outer rule." },
  ]);

  const cut = (await findRules(project, 5)).filter((rule) => rule.path.startsWith(dir));
  expect(cut[0]?.text).toStartWith("Inner\n… [cut at 5 characters]");
  expect(cut[1]?.text).toContain("Not included");

  const prompt = systemPrompt({ rules, skills: [] });
  expect(prompt.indexOf("Inner rule.")).toBeLessThan(prompt.indexOf("Outer rule."));
});

test("front matter: quoted and folded values", () => {
  expect(
    frontMatter('---\nname: "review"\ndescription: >\n  Reviews a change\n  before merge.\n---\n# Body'),
  ).toEqual({ name: "review", description: "Reviews a change before merge." });
  expect(frontMatter("# No front matter")).toEqual({});
});

test("skills: the folder's own come first, a name is listed once, and the skill tool loads them", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "vidar-skills-")));
  base = dir;
  const project = join(dir, "project");
  const home = join(dir, "home");
  const write = async (folder: string, text: string) => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "SKILL.md"), text);
  };
  await write(
    join(project, ".claude", "skills", "review"),
    "---\nname: review\ndescription: Project review\n---\nSteps.",
  );
  await write(
    join(home, ".claude", "skills", "review"),
    "---\nname: review\ndescription: User review\n---\n",
  );
  await write(join(home, ".vidar", "skills", "deploy"), "---\ndescription: Ships it\n---\nDeploy steps.");
  await writeFile(join(home, ".vidar", "skills", "deploy", "notes.md"), "Extra notes.");

  const skills = await findSkills(skillRoots(project, home));
  expect(
    skills.filter((skill) => !skill.manual).map(({ name, description }) => ({ name, description })),
  ).toEqual([
    { name: "review", description: "Project review" },
    { name: "deploy", description: "Ships it" },
  ]);

  const tool = skillTool(() => skills);
  const loaded = await (await tool.prepare({ name: "review" }, context)).run();
  expect(loaded.ok).toBe(true);
  expect(loaded.output).toContain("Steps.");
  const notes = await (await tool.prepare({ name: "deploy", file: "notes.md" }, context)).run();
  expect(notes.output).toContain("Extra notes.");
  await expect(tool.prepare({ name: "deploy", file: "../../../project/AGENTS.md" }, context)).rejects.toThrow(
    "not a file inside",
  );
  await expect(tool.prepare({ name: "missing" }, context)).rejects.toThrow("Installed: review, deploy");
});

test("in plan mode the reminder says nothing changes until the plan is approved", () => {
  const planning = contextReminder({ mode: "plan" }) ?? "";
  expect(planning).toContain("The user chose plan mode");
  expect(planning).toContain("end your turn with a short summary of the plan");
  expect(planning).not.toContain("Do not ask questions or stop for confirmation");
});

test("in YOLO the reminder tells the agent to go on without asking; otherwise to wait for approval", () => {
  const yolo = contextReminder({ mode: "yolo" }) ?? "";
  expect(yolo).toContain("Do not ask questions or stop for confirmation");
  expect(yolo).not.toContain("wait for the user's approval");
  const supervised = contextReminder({ mode: "ask" }) ?? "";
  expect(supervised).toContain("wait for the user's approval");
  expect(supervised).toContain("ask with the ask tool before you build, instead of guessing");
  expect(supervised).not.toContain("Ask rarely");
  // The plan's rules reach every agent: one step per place, done only after checking; proof is a gate's ask.
  for (const prompt of [chatPrompt, systemPrompt]) {
    const text = prompt({ rules: [], skills: [] });
    expect(text).toContain("gets one step per place you found");
    expect(text).toContain("Mark a step done only when it is finished and you checked it");
    expect(text).not.toContain("proof");
    // The prompt holds nothing that changes during a conversation (ADR 0062).
    expect(text).not.toContain("Working directory:");
    expect(text).not.toContain("Today's date");
    expect(text).not.toContain("plan mode");
  }
});
