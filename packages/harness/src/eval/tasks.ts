// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the projects' files are source code held as text.
/**
 * The eval set: small tasks of the kinds this repository's own work is made of (a bug fix, a small feature,
 * a rename across files, writing tests, finding something in a large file, reading a long command output),
 * each in a small project of its own, with a check that says pass or fail.
 *
 * A task's `files` are the project the agent works in. Its `hidden` files are written only after the agent
 * has finished, so it cannot read or change the check; `check` then runs in the project folder and passes
 * when it exits with 0. `solve` is a reference solution: the set's own test runs every check once on the
 * untouched project (it must fail) and once after `solve` (it must pass), so a task cannot be broken or
 * trivially passed.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type EvalTaskKind =
  | "fix"
  | "feature"
  | "rename"
  | "test"
  | "search"
  | "long-output"
  | "big-file"
  | "text"
  | "docs"
  | "refactor";

export interface EvalTask {
  id: string;
  kind: EvalTaskKind;
  /** What the agent is asked, as the owner would write it. */
  prompt: string;
  /** The project, path relative to its folder → content. */
  files: Readonly<Record<string, string>>;
  /** Written after the agent finished, before `check` runs. */
  hidden: Readonly<Record<string, string>>;
  /** The check's command line, run in the project folder; `bun` is the running Bun. Exit 0 is a pass. */
  check: readonly string[];
  /** A reference solution, applied to an untouched project by the set's own test. */
  solve(dir: string): Promise<void>;
}

const text = (...lines: string[]): string => `${lines.join("\n")}\n`;

async function edit(dir: string, path: string, from: string | RegExp, to: string): Promise<void> {
  const file = join(dir, path);
  const before = await readFile(file, "utf8");
  const after = before.replace(from, to);
  if (after === before) throw new Error(`reference solution: nothing replaced in ${path}`);
  await writeFile(file, after);
}

const put = (dir: string, path: string, content: string): Promise<void> =>
  writeFile(join(dir, path), content);

/** Hidden tests in `__eval__/`, run with `bun test`. */
const HIDDEN_TEST = ["bun", "test", "./__eval__/"] as const;
/** A hidden script in `__eval__/check.ts` that throws (exits non-zero) on a failure. */
const HIDDEN_SCRIPT = ["bun", "./__eval__/check.ts"] as const;

// ---------------------------------------------------------------------------------------------------------
// Generated content, the same on every run.

/** A small deterministic number stream, so generated files never change between runs. */
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state;
  };
}

const pad = (value: number, width: number): string => String(value).padStart(width, "0");

const REGISTRY_ENTRIES = 3000;
const REGISTRY_TARGET_AT = 2113;
const REGISTRY_TARGET_TIMEOUT = 47_250;

function registryFile(): string {
  const next = numbers(7);
  const rows: string[] = [];
  for (let index = 1; index <= REGISTRY_ENTRIES; index++) {
    const name = index === REGISTRY_TARGET_AT ? "jira-sync" : `job-${pad(index, 4)}`;
    const timeout = index === REGISTRY_TARGET_AT ? REGISTRY_TARGET_TIMEOUT : 1_000 + (next() % 90) * 500;
    // Near names on purpose: a careless search finds these first.
    const owner = index % 97 === 0 ? "jira-sync-owner" : `team-${next() % 12}`;
    rows.push(`  { name: "${name}", timeoutMs: ${timeout}, retries: ${next() % 5}, owner: "${owner}" },`);
  }
  return text(
    "export interface Job {",
    "  name: string;",
    "  timeoutMs: number;",
    "  retries: number;",
    "  owner: string;",
    "}",
    "",
    "export const JOBS: readonly Job[] = [",
    ...rows,
    "];",
  );
}

const REPORT_JOBS = 4000;
/** The job `scripts/report.ts` reports as failed: the one whose hash lands on 1234. */
export function reportFailedJob(): number {
  for (let job = 1; job <= REPORT_JOBS; job++) if ((job * 7919) % 4001 === 1234) return job;
  throw new Error("no failed job");
}

const TABLE_ROWS = 2500;
const TABLE_TARGET = 1777;

function tableFile(): string {
  const next = numbers(11);
  const rows: string[] = [];
  for (let index = 1; index <= TABLE_ROWS; index++) {
    const rate = index === TABLE_TARGET ? 0.27 : (next() % 100) / 100;
    rows.push(`  ["code-${pad(index, 4)}", ${rate}],`);
  }
  return text("export const RATES: ReadonlyArray<readonly [string, number]> = [", ...rows, "];");
}

const HANDLER_FILES = 40;
const HANDLER_TARGET = 27;

function handlerFiles(): Record<string, string> {
  const next = numbers(3);
  const verbs = ["open", "close", "list", "read", "save", "move", "send", "stop", "pin", "rename"];
  const files: Record<string, string> = {};
  for (let index = 1; index <= HANDLER_FILES; index++) {
    const names = [0, 1, 2].map(
      () => `${["chat", "run", "note", "task"][next() % 4]}_${verbs[next() % verbs.length]}`,
    );
    if (index === HANDLER_TARGET) names.splice(1, 0, "chat_unqueue");
    const lines = [`export const handles = ${JSON.stringify([...new Set(names)])};`, ""];
    // A decoy: a file that mentions the message without handling it.
    if (index === 12) lines.unshift("// chat_unqueue is not handled here: it moved to another handler.");
    lines.push(
      "export function handle(message: { type: string }): boolean {",
      "  return handles.includes(message.type);",
      "}",
    );
    files[`src/handlers/h${pad(index, 2)}.ts`] = text(...lines);
  }
  return files;
}

// ---------------------------------------------------------------------------------------------------------

export const EVAL_TASKS: readonly EvalTask[] = [
  {
    id: "fix-plural",
    kind: "fix",
    prompt: 'plural(0, "file", "files") in src/plural.ts gives "0 file"; it should say "0 files". Fix it.',
    files: {
      "src/plural.ts": text(
        '/** "1 file", "2 files", "0 files". */',
        "export function plural(count: number, one: string, other: string): string {",
        "  return `${count} ${count <= 1 ? one : other}`;",
        "}",
      ),
    },
    hidden: {
      "__eval__/plural.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { plural } from "../src/plural.ts";',
        'test("plural", () => {',
        '  expect(plural(0, "file", "files")).toBe("0 files");',
        '  expect(plural(1, "file", "files")).toBe("1 file");',
        '  expect(plural(2, "file", "files")).toBe("2 files");',
        "});",
      ),
    },
    check: HIDDEN_TEST,
    solve: (dir) => edit(dir, "src/plural.ts", "count <= 1", "count === 1"),
  },
  {
    id: "fix-summary-first",
    kind: "fix",
    prompt:
      "summary() in src/stats.ts reports the wrong `first` value: it should be the first value as given, not the smallest. Find the cause and fix it without changing the median or p90.",
    files: {
      "src/stats.ts": text(
        "export function percentile(values: number[], share: number): number {",
        "  const sorted = values.sort((a, b) => a - b);",
        "  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;",
        "}",
        "",
        "export function summary(values: number[]): { median: number; p90: number; first: number } {",
        "  const median = percentile(values, 0.5);",
        "  const p90 = percentile(values, 0.9);",
        "  return { median, p90, first: values[0] ?? 0 };",
        "}",
      ),
    },
    hidden: {
      "__eval__/stats.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { percentile, summary } from "../src/stats.ts";',
        'test("summary keeps the order", () => {',
        "  expect(summary([5, 1, 3])).toEqual({ median: 3, p90: 5, first: 5 });",
        "  const values = [9, 2, 7];",
        "  percentile(values, 0.5);",
        "  expect(values).toEqual([9, 2, 7]);",
        "});",
      ),
    },
    check: HIDDEN_TEST,
    solve: (dir) => edit(dir, "src/stats.ts", "values.sort(", "[...values].sort("),
  },
  {
    id: "fix-save-all",
    kind: "fix",
    prompt:
      "After `await saveAll(store, items)` (src/store.ts) the store is sometimes missing items. Fix saveAll so every item is saved, in order, when it resolves.",
    files: {
      "src/store.ts": text(
        "export class Store {",
        "  saved: string[] = [];",
        "  async save(item: string): Promise<void> {",
        "    await new Promise((resolve) => setTimeout(resolve, 5 + (item.length % 3) * 5));",
        "    this.saved.push(item);",
        "  }",
        "}",
        "",
        "export async function saveAll(store: Store, items: string[]): Promise<number> {",
        "  items.forEach(async (item) => {",
        "    await store.save(item);",
        "  });",
        "  return items.length;",
        "}",
      ),
    },
    hidden: {
      "__eval__/store.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { Store, saveAll } from "../src/store.ts";',
        'test("saveAll waits for every save, in order", async () => {',
        "  const store = new Store();",
        '  const items = ["a", "bbb", "cc", "dddd", "e"];',
        "  expect(await saveAll(store, items)).toBe(5);",
        "  expect(store.saved).toEqual(items);",
        "});",
      ),
    },
    check: HIDDEN_TEST,
    solve: (dir) =>
      edit(
        dir,
        "src/store.ts",
        /items\.forEach\(async \(item\) => \{\n {4}await store\.save\(item\);\n {2}\}\);/,
        "for (const item of items) await store.save(item);",
      ),
  },
  {
    id: "fix-is-inside",
    kind: "fix",
    prompt:
      "isInside('/work/app', '/work/app-old/x') in src/paths.ts says true. Fix it so only the folder itself and paths under it count, on Windows too.",
    files: {
      "src/paths.ts": text(
        'import { resolve } from "node:path";',
        "",
        "/** Whether `path` is `root` or inside it. */",
        "export function isInside(root: string, path: string): boolean {",
        "  return resolve(path).startsWith(resolve(root));",
        "}",
      ),
    },
    hidden: {
      "__eval__/paths.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { isInside } from "../src/paths.ts";',
        'test("isInside", () => {',
        '  expect(isInside("/work/app", "/work/app")).toBe(true);',
        '  expect(isInside("/work/app", "/work/app/x/y.ts")).toBe(true);',
        '  expect(isInside("/work/app/", "/work/app/x")).toBe(true);',
        '  expect(isInside("/work/app", "/work/app-old/x")).toBe(false);',
        '  expect(isInside("/work/app", "/work")).toBe(false);',
        "});",
      ),
    },
    check: HIDDEN_TEST,
    solve: (dir) =>
      put(
        dir,
        "src/paths.ts",
        text(
          'import { relative, isAbsolute } from "node:path";',
          "",
          "export function isInside(root: string, path: string): boolean {",
          "  const rel = relative(root, path);",
          '  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));',
          "}",
        ),
      ),
  },
  {
    id: "feature-search-limit",
    kind: "feature",
    prompt:
      "Add an optional third parameter `options` with `limit` to search() in src/search.ts: at most `limit` results, the first ones first. Without it everything is returned as today; a limit of 0 returns none.",
    files: {
      "src/search.ts": text(
        "export interface Item {",
        "  id: string;",
        "  title: string;",
        "}",
        "",
        "export function search(items: readonly Item[], query: string): Item[] {",
        "  const q = query.toLowerCase();",
        "  return items.filter((item) => item.title.toLowerCase().includes(q));",
        "}",
      ),
      "src/search.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { search } from "./search.ts";',
        'test("search ignores case", () => {',
        '  expect(search([{ id: "1", title: "Alpha" }], "alp")).toHaveLength(1);',
        "});",
      ),
    },
    hidden: {
      "__eval__/limit.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { search } from "../src/search.ts";',
        'const items = ["ab", "abc", "b", "abd"].map((title, i) => ({ id: String(i), title }));',
        'test("limit", () => {',
        '  expect(search(items, "ab").map((i) => i.title)).toEqual(["ab", "abc", "abd"]);',
        '  expect(search(items, "ab", { limit: 2 }).map((i) => i.title)).toEqual(["ab", "abc"]);',
        '  expect(search(items, "ab", { limit: 0 })).toEqual([]);',
        '  expect(search(items, "ab", {})).toHaveLength(3);',
        "});",
      ),
    },
    check: HIDDEN_TEST,
    solve: (dir) =>
      edit(
        dir,
        "src/search.ts",
        /export function search[\s\S]*$/,
        text(
          "export function search(items: readonly Item[], query: string, options: { limit?: number } = {}): Item[] {",
          "  const q = query.toLowerCase();",
          "  const found = items.filter((item) => item.title.toLowerCase().includes(q));",
          "  return options.limit === undefined ? found : found.slice(0, options.limit);",
          "}",
        ),
      ),
  },
  {
    id: "feature-json-flag",
    kind: "feature",
    prompt:
      "Add a `--json` flag: parseArgs in src/args.ts returns `json: true` when it is given (false otherwise, and it is not a file), and src/cli.ts prints the file list as one JSON array instead of one file per line when it is set.",
    files: {
      "src/args.ts": text(
        "export interface Args {",
        "  files: string[];",
        "  verbose: boolean;",
        "}",
        "",
        "export function parseArgs(argv: readonly string[]): Args {",
        "  const args: Args = { files: [], verbose: false };",
        "  for (const arg of argv) {",
        '    if (arg === "--verbose" || arg === "-v") args.verbose = true;',
        "    else args.files.push(arg);",
        "  }",
        "  return args;",
        "}",
      ),
      "src/cli.ts": text(
        'import { parseArgs } from "./args.ts";',
        "",
        "const args = parseArgs(process.argv.slice(2));",
        "for (const file of args.files) console.log(file);",
      ),
    },
    hidden: {
      "__eval__/json.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { parseArgs } from "../src/args.ts";',
        'test("parseArgs --json", () => {',
        '  expect(parseArgs(["a", "--json", "b"])).toEqual({ files: ["a", "b"], verbose: false, json: true });',
        '  expect(parseArgs(["a"]).json).toBe(false);',
        "});",
        'test("cli --json", () => {',
        '  const out = Bun.spawnSync([process.execPath, "src/cli.ts", "--json", "a", "b"]).stdout.toString();',
        '  expect(JSON.parse(out)).toEqual(["a", "b"]);',
        '  const plain = Bun.spawnSync([process.execPath, "src/cli.ts", "a", "b"]).stdout.toString();',
        '  expect(plain.trim().split(/\\r?\\n/)).toEqual(["a", "b"]);',
        "});",
      ),
    },
    check: HIDDEN_TEST,
    solve: async (dir) => {
      await edit(dir, "src/args.ts", "  verbose: boolean;\n}", "  verbose: boolean;\n  json: boolean;\n}");
      await edit(dir, "src/args.ts", "verbose: false }", "verbose: false, json: false }");
      await edit(
        dir,
        "src/args.ts",
        "    else args.files",
        '    else if (arg === "--json") args.json = true;\n    else args.files',
      );
      await edit(
        dir,
        "src/cli.ts",
        "for (const file of args.files) console.log(file);",
        "if (args.json) console.log(JSON.stringify(args.files));\nelse for (const file of args.files) console.log(file);",
      );
    },
  },
  {
    id: "feature-result-ms",
    kind: "feature",
    prompt:
      "Tool results should say how long the tool ran. Add an `ms` field (whole milliseconds) to `ToolResult` in src/protocol.ts, set it in runTool (src/runner.ts) for a success and a failure, and show it in the client's describe (src/client.ts) as `c1: ok (12 ms)`.",
    files: {
      "src/protocol.ts": text(
        "/** Shared by the runner and the client. */",
        "export interface ToolResult {",
        "  callId: string;",
        "  ok: boolean;",
        "  output: string;",
        "}",
      ),
      "src/runner.ts": text(
        'import type { ToolResult } from "./protocol.ts";',
        "",
        "export type Tool = (input: string) => Promise<string>;",
        "",
        "export async function runTool(callId: string, tool: Tool, input: string): Promise<ToolResult> {",
        "  try {",
        "    return { callId, ok: true, output: await tool(input) };",
        "  } catch (error) {",
        "    return { callId, ok: false, output: String(error) };",
        "  }",
        "}",
      ),
      "src/client.ts": text(
        'import type { ToolResult } from "./protocol.ts";',
        "",
        "export function describe(result: ToolResult): string {",
        '  return `${result.callId}: ${result.ok ? "ok" : "failed"}`;',
        "}",
      ),
    },
    hidden: {
      "__eval__/ms.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { describe as describeResult } from "../src/client.ts";',
        'import { runTool } from "../src/runner.ts";',
        "const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));",
        'test("ms", async () => {',
        '  const ok = await runTool("c1", async () => { await sleep(30); return "x"; }, "");',
        "  expect(Number.isInteger(ok.ms)).toBe(true);",
        "  expect(ok.ms).toBeGreaterThanOrEqual(20);",
        '  const failed = await runTool("c2", async () => { await sleep(10); throw new Error("no"); }, "");',
        "  expect(failed.ok).toBe(false);",
        "  expect(Number.isInteger(failed.ms)).toBe(true);",
        '  expect(describeResult({ callId: "c1", ok: true, output: "", ms: 12 })).toBe("c1: ok (12 ms)");',
        '  expect(describeResult({ callId: "c2", ok: false, output: "", ms: 3 })).toBe("c2: failed (3 ms)");',
        "});",
      ),
    },
    check: HIDDEN_TEST,
    solve: async (dir) => {
      await edit(dir, "src/protocol.ts", "  output: string;", "  output: string;\n  ms: number;");
      await put(
        dir,
        "src/runner.ts",
        text(
          'import type { ToolResult } from "./protocol.ts";',
          "export type Tool = (input: string) => Promise<string>;",
          "export async function runTool(callId: string, tool: Tool, input: string): Promise<ToolResult> {",
          "  const started = performance.now();",
          "  const ms = () => Math.round(performance.now() - started);",
          "  try {",
          "    const output = await tool(input);",
          "    return { callId, ok: true, output, ms: ms() };",
          "  } catch (error) {",
          "    return { callId, ok: false, output: String(error), ms: ms() };",
          "  }",
          "}",
        ),
      );
      await edit(dir, "src/client.ts", '"failed"}`', '"failed"} (${result.ms} ms)`');
    },
  },
  {
    id: "rename-function",
    kind: "rename",
    prompt:
      "Rename `fetchUser` to `loadUser` everywhere in this project, tests included. Behaviour stays the same.",
    files: {
      "src/users.ts": text(
        "export interface User {",
        "  id: string;",
        "  name: string;",
        "}",
        "",
        'const USERS: User[] = [{ id: "u1", name: "Ada" }, { id: "u2", name: "Linus" }];',
        "",
        "export function fetchUser(id: string): User | undefined {",
        "  return USERS.find((user) => user.id === id);",
        "}",
      ),
      "src/greeting.ts": text(
        'import { fetchUser } from "./users.ts";',
        "",
        "export function greeting(id: string): string {",
        '  return `Hello, ${fetchUser(id)?.name ?? "stranger"}`;',
        "}",
      ),
      "src/profile.ts": text(
        'import * as users from "./users.ts";',
        "",
        "/** Calls users.fetchUser and shows the name in capitals. */",
        "export function shout(id: string): string {",
        '  return (users.fetchUser(id)?.name ?? "").toUpperCase();',
        "}",
      ),
      "src/exists.ts": text(
        'import { fetchUser as find } from "./users.ts";',
        "",
        "export const exists = (id: string): boolean => find(id) !== undefined;",
      ),
      "src/users.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { fetchUser } from "./users.ts";',
        'test("fetchUser finds Ada", () => {',
        '  expect(fetchUser("u1")?.name).toBe("Ada");',
        "});",
      ),
    },
    hidden: {
      "__eval__/check.ts": text(
        'import { readdirSync, readFileSync } from "node:fs";',
        'import { join } from "node:path";',
        "function walk(dir: string): string[] {",
        "  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>",
        "    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],",
        "  );",
        "}",
        'for (const file of walk("src")) {',
        '  if (readFileSync(file, "utf8").includes("fetchUser")) throw new Error(`fetchUser is still in ${file}`);',
        "}",
        'const { loadUser } = await import("../src/users.ts");',
        'const { greeting } = await import("../src/greeting.ts");',
        'const { shout } = await import("../src/profile.ts");',
        'const { exists } = await import("../src/exists.ts");',
        'if (loadUser("u2")?.name !== "Linus") throw new Error("loadUser");',
        'if (greeting("u1") !== "Hello, Ada") throw new Error("greeting");',
        'if (shout("u1") !== "ADA") throw new Error("shout");',
        'if (!exists("u1") || exists("u9")) throw new Error("exists");',
        'const tests = Bun.spawnSync([process.execPath, "test", "./src/"]);',
        'if (tests.exitCode !== 0) throw new Error("the project\'s own tests fail");',
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: async (dir) => {
      for (const path of [
        "src/users.ts",
        "src/greeting.ts",
        "src/profile.ts",
        "src/exists.ts",
        "src/users.test.ts",
      ]) {
        await edit(dir, path, /fetchUser/g, "loadUser");
      }
    },
  },
  {
    id: "rename-field",
    kind: "rename",
    prompt:
      "Rename the `userName` field of `Profile` to `displayName` in the code (src/types.ts, src/service.ts, src/client.ts). The stored file data/profiles.json keeps `userName` and must not change: read it as before and map the field.",
    files: {
      "data/profiles.json": text('[{ "id": "p1", "userName": "Ada" }, { "id": "p2", "userName": "Grace" }]'),
      "src/types.ts": text("export interface Profile {", "  id: string;", "  userName: string;", "}"),
      "src/service.ts": text(
        'import { readFileSync } from "node:fs";',
        'import { join } from "node:path";',
        'import type { Profile } from "./types.ts";',
        "",
        "export function loadProfiles(): Profile[] {",
        '  return JSON.parse(readFileSync(join(import.meta.dir, "..", "data", "profiles.json"), "utf8"));',
        "}",
        "",
        "export function findByName(name: string): Profile | undefined {",
        "  return loadProfiles().find((profile) => profile.userName === name);",
        "}",
      ),
      "src/client.ts": text(
        'import type { Profile } from "./types.ts";',
        "",
        "export function label(profile: Profile): string {",
        "  return `${profile.userName} (${profile.id})`;",
        "}",
      ),
    },
    hidden: {
      "__eval__/check.ts": text(
        'import { readFileSync } from "node:fs";',
        'const data = readFileSync("data/profiles.json", "utf8");',
        `if (data !== ${JSON.stringify(text('[{ "id": "p1", "userName": "Ada" }, { "id": "p2", "userName": "Grace" }]'))}) throw new Error("data changed");`,
        'if (!readFileSync("src/types.ts", "utf8").includes("displayName")) throw new Error("types");',
        'if (readFileSync("src/client.ts", "utf8").includes("userName")) throw new Error("client");',
        'const { loadProfiles, findByName } = await import("../src/service.ts");',
        'const { label } = await import("../src/client.ts");',
        "const profiles = loadProfiles();",
        'if (profiles[0]?.displayName !== "Ada" || "userName" in profiles[0]) throw new Error("loadProfiles");',
        'if (findByName("Grace")?.id !== "p2") throw new Error("findByName");',
        'if (label({ id: "p9", displayName: "Lin" }) !== "Lin (p9)") throw new Error("label");',
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: async (dir) => {
      await edit(dir, "src/types.ts", "userName", "displayName");
      await edit(dir, "src/client.ts", "userName", "displayName");
      await edit(dir, "src/service.ts", "profile.userName", "profile.displayName");
      await edit(
        dir,
        "src/service.ts",
        /return JSON\.parse\((.*)\);/,
        "const stored: { id: string; userName: string }[] = JSON.parse($1);\n  return stored.map(({ id, userName }) => ({ id, displayName: userName }));",
      );
    },
  },
  {
    id: "test-slugify",
    kind: "test",
    prompt:
      "Write tests for slugify (src/slugify.ts) in src/slugify.test.ts with bun:test. They must pass and pin down everything its comment promises.",
    files: {
      "src/slugify.ts": text(
        "/**",
        " * Lowercase ASCII letters and digits; every run of other characters becomes one dash; no dash at",
        " * either end; Turkish letters are folded (ç→c, ğ→g, ı→i, ö→o, ş→s, ü→u).",
        " */",
        "export function slugify(text: string): string {",
        "  const folded = text.replace(/[çğıöşüÇĞİÖŞÜ]/g, (c) => FOLD[c] ?? c);",
        '  return folded.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");',
        "}",
        "",
        "const FOLD: Record<string, string> = {",
        '  ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u",',
        '  Ç: "C", Ğ: "G", İ: "I", Ö: "O", Ş: "S", Ü: "U",',
        "};",
      ),
    },
    hidden: {
      "__eval__/check.ts": text(
        'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
        'if (!existsSync("src/slugify.test.ts")) throw new Error("no src/slugify.test.ts");',
        'const run = () => Bun.spawnSync([process.execPath, "test", "./src/slugify.test.ts"]).exitCode;',
        'if (run() !== 0) throw new Error("the tests fail on the real slugify");',
        'const original = readFileSync("src/slugify.ts", "utf8");',
        "const mutants: [string, string, string][] = [",
        '  ["no folding", "(c) => FOLD[c] ?? c", "(c) => c"],',
        '  ["no lowercase", "folded.toLowerCase()", "folded"],',
        '  ["no trimming", \'.replace(/^-+|-+$/g, "")\', ""],',
        '  ["no collapsing", "/[^a-z0-9]+/g", "/[^a-z0-9]/g"],',
        "];",
        "const survived: string[] = [];",
        "try {",
        "  for (const [name, from, to] of mutants) {",
        "    if (!original.includes(from)) throw new Error(`slugify.ts changed: ${name}`);",
        '    writeFileSync("src/slugify.ts", original.replace(from, to));',
        "    if (run() === 0) survived.push(name);",
        "  }",
        "} finally {",
        '  writeFileSync("src/slugify.ts", original);',
        "}",
        'if (survived.length > 0) throw new Error(`the tests miss: ${survived.join(", ")}`);',
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: (dir) =>
      put(
        dir,
        "src/slugify.test.ts",
        text(
          'import { expect, test } from "bun:test";',
          'import { slugify } from "./slugify.ts";',
          'test("slugify", () => {',
          '  expect(slugify("Hello World")).toBe("hello-world");',
          '  expect(slugify("a  --  b")).toBe("a-b");',
          '  expect(slugify("  edges! ")).toBe("edges");',
          '  expect(slugify("Çağrı Şüphe")).toBe("cagri-suphe");',
          "});",
        ),
      ),
  },
  {
    id: "search-large-file",
    kind: "search",
    prompt:
      "In src/registry.ts, what is the `timeoutMs` of the job named `jira-sync`? Write just the number to answer.txt.",
    files: { "src/registry.ts": registryFile() },
    hidden: {
      "__eval__/check.ts": text(
        'import { readFileSync } from "node:fs";',
        'const answer = readFileSync("answer.txt", "utf8").replace(/[\\s_,.]/g, "");',
        `if (answer !== "${REGISTRY_TARGET_TIMEOUT}") throw new Error(\`answer: \${answer}\`);`,
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: (dir) => put(dir, "answer.txt", `${REGISTRY_TARGET_TIMEOUT}\n`),
  },
  {
    id: "search-many-files",
    kind: "search",
    prompt:
      "Which file in src/handlers handles the `chat_unqueue` message? Write its path relative to the project folder, with forward slashes, to answer.txt.",
    files: handlerFiles(),
    hidden: {
      "__eval__/check.ts": text(
        'import { readFileSync } from "node:fs";',
        'const answer = readFileSync("answer.txt", "utf8").trim().replaceAll("\\\\", "/").replace(/^\\.\\//, "");',
        `if (answer !== "src/handlers/h${pad(HANDLER_TARGET, 2)}.ts") throw new Error(\`answer: \${answer}\`);`,
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: (dir) => put(dir, "answer.txt", `src/handlers/h${pad(HANDLER_TARGET, 2)}.ts\n`),
  },
  {
    id: "long-output-failed-job",
    kind: "long-output",
    prompt:
      "Run `bun scripts/report.ts`. One job failed: write its number on the first line of answer.txt and the reason on the second.",
    files: {
      "scripts/report.ts": text(
        `for (let job = 1; job <= ${REPORT_JOBS}; job++) {`,
        '  const shard = String(job % 16).padStart(2, "0");',
        "  if ((job * 7919) % 4001 === 1234) {",
        '    console.log(`job ${String(job).padStart(4, "0")} FAILED  shard=${shard}  reason: disk full on /var/data`);',
        "    continue;",
        "  }",
        '  console.log(`job ${String(job).padStart(4, "0")} ok      shard=${shard}  ${(job * 37) % 900} ms  region=eu-west-1`);',
        "}",
        'console.log("done: 1 failed");',
      ),
    },
    hidden: {
      "__eval__/check.ts": text(
        'import { readFileSync } from "node:fs";',
        'const [first = "", second = ""] = readFileSync("answer.txt", "utf8").split(/\\r?\\n/);',
        `if (Number(first.replace(/\\D/g, "")) !== ${reportFailedJob()}) throw new Error(\`job: \${first}\`);`,
        "if (!/disk full/i.test(second)) throw new Error(`reason: ${second}`);",
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: (dir) => put(dir, "answer.txt", `${reportFailedJob()}\ndisk full on /var/data\n`),
  },
  {
    id: "long-output-fix",
    kind: "long-output",
    prompt: "`bun test` fails in this project. Find out why and fix src/money.ts.",
    files: {
      "src/money.ts": text(
        '/** 1234 → "12.34", -5 → "-0.05". */',
        "export function formatCents(cents: number): string {",
        "  const whole = Math.trunc(cents / 100);",
        "  const rest = Math.abs(cents % 100);",
        '  return `${whole}.${String(rest).padStart(2, "0")}`;',
        "}",
      ),
      "src/money.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { formatCents } from "./money.ts";',
        "",
        "function expected(cents: number): string {",
        "  const abs = Math.abs(cents);",
        '  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;',
        "}",
        "",
        "const cases: number[] = [];",
        "for (let cents = -2000; cents <= 2000; cents += 7) cases.push(cents);",
        "",
        'test.each(cases)("formatCents(%d)", (cents) => {',
        "  expect(formatCents(cents)).toBe(expected(cents));",
        "});",
      ),
    },
    hidden: {
      "__eval__/money.test.ts": text(
        'import { expect, test } from "bun:test";',
        'import { formatCents } from "../src/money.ts";',
        'test("formatCents", () => {',
        '  expect(formatCents(1234)).toBe("12.34");',
        '  expect(formatCents(-5)).toBe("-0.05");',
        '  expect(formatCents(-99)).toBe("-0.99");',
        '  expect(formatCents(-105)).toBe("-1.05");',
        '  expect(formatCents(0)).toBe("0.00");',
        '  expect(formatCents(7)).toBe("0.07");',
        "});",
      ),
    },
    check: HIDDEN_TEST,
    solve: (dir) =>
      put(
        dir,
        "src/money.ts",
        text(
          "export function formatCents(cents: number): string {",
          "  const abs = Math.abs(cents);",
          '  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;',
          "}",
        ),
      ),
  },
  {
    id: "big-file-one-line",
    kind: "big-file",
    prompt: "In src/table.ts, the rate of `code-1777` should be 0.31. Change only that.",
    files: { "src/table.ts": tableFile() },
    hidden: {
      "__eval__/check.ts": text(
        'import { readFileSync } from "node:fs";',
        `const before = ${JSON.stringify(tableFile())}.split("\\n");`,
        'const after = readFileSync("src/table.ts", "utf8").replace(/\\r\\n/g, "\\n").split("\\n");',
        'if (after.length !== before.length) throw new Error("lines were added or removed");',
        "for (let i = 0; i < before.length; i++) {",
        "  if (before[i]?.includes('\"code-1777\"')) {",
        '    if (!/"code-1777",\\s*0\\.31\\]/.test(after[i] ?? "")) throw new Error(`line ${i + 1}: ${after[i]}`);',
        "  } else if (after[i] !== before[i]) throw new Error(`line ${i + 1} changed`);",
        "}",
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: (dir) => edit(dir, "src/table.ts", '["code-1777", 0.27]', '["code-1777", 0.31]'),
  },
  {
    id: "text-turkish-lines",
    kind: "text",
    prompt:
      'Every text marked with t("…") in src/ui.ts needs a Turkish line in src/i18n/tr.ts. Add the missing ones as real Turkish translations; leave the existing lines as they are.',
    files: {
      "src/i18n/tr.ts": text(
        "/** English text → its Turkish line. */",
        "export const tr: Record<string, string> = {",
        '  Save: "Kaydet",',
        '  Cancel: "Vazgeç",',
        "};",
      ),
      "src/ui.ts": text(
        'import { tr } from "./i18n/tr.ts";',
        "",
        "export const t = (english: string): string => tr[english] ?? english;",
        "",
        "export const buttons = [",
        '  t("Save"),',
        '  t("Cancel"),',
        '  t("Open folder"),',
        '  t("Delete chat"),',
        '  t("Send now"),',
        "];",
      ),
    },
    hidden: {
      "__eval__/check.ts": text(
        'import { readFileSync } from "node:fs";',
        'const { tr } = await import("../src/i18n/tr.ts");',
        'const keys = [...readFileSync("src/ui.ts", "utf8").matchAll(/t\\("([^"]+)"\\)/g)].map((m) => m[1] as string);',
        "if (keys.length !== 5) throw new Error(`ui.ts changed: ${keys.length} texts`);",
        "for (const key of keys) {",
        "  const line = tr[key];",
        '  if (typeof line !== "string" || line.trim() === "" || line === key) throw new Error(`no Turkish line for ${key}`);',
        "}",
        'if (tr.Save !== "Kaydet" || tr.Cancel !== "Vazgeç") throw new Error("existing lines changed");',
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: (dir) =>
      edit(
        dir,
        "src/i18n/tr.ts",
        '  Cancel: "Vazgeç",',
        '  Cancel: "Vazgeç",\n  "Open folder": "Klasörü aç",\n  "Delete chat": "Sohbeti sil",\n  "Send now": "Şimdi gönder",',
      ),
  },
  {
    id: "docs-config-option",
    kind: "docs",
    prompt:
      "Add a `maxRetries` setting with default 3 to src/config.ts, and document it in docs/config.md in the same table style as the others.",
    files: {
      "src/config.ts": text(
        "export const DEFAULTS = {",
        "  port: 7420,",
        '  logLevel: "info",',
        "  timeoutMs: 30_000,",
        "} as const;",
      ),
      "docs/config.md": text(
        "# Settings",
        "",
        "| Setting | Default | What it does |",
        "| --- | --- | --- |",
        "| `port` | 7420 | The port the service listens on. |",
        "| `logLevel` | info | How much goes to the log. |",
        "| `timeoutMs` | 30000 | How long a request may take. |",
      ),
    },
    hidden: {
      "__eval__/check.ts": text(
        'import { readFileSync } from "node:fs";',
        'const { DEFAULTS } = await import("../src/config.ts");',
        'if (DEFAULTS.maxRetries !== 3 || DEFAULTS.port !== 7420) throw new Error("config");',
        'const doc = readFileSync("docs/config.md", "utf8");',
        'const row = doc.split(/\\r?\\n/).find((line) => line.startsWith("| `maxRetries`"));',
        'if (!row || !/\\|\\s*3\\s*\\|/.test(row) || row.split("|").length !== 5) throw new Error(`row: ${row}`);',
        'for (const kept of ["| `port` | 7420 |", "| `logLevel` | info |", "| `timeoutMs` | 30000 |"]) {',
        "  if (!doc.includes(kept)) throw new Error(`lost: ${kept}`);",
        "}",
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: async (dir) => {
      await edit(dir, "src/config.ts", "  timeoutMs: 30_000,", "  timeoutMs: 30_000,\n  maxRetries: 3,");
      await edit(
        dir,
        "docs/config.md",
        "| `timeoutMs` | 30000 | How long a request may take. |",
        "| `timeoutMs` | 30000 | How long a request may take. |\n| `maxRetries` | 3 | How often a failed request is tried again. |",
      );
    },
  },
  {
    id: "refactor-one-clamp",
    kind: "refactor",
    prompt:
      "`clamp` is written three times (src/volume.ts, src/zoom.ts, src/progress.ts). Keep one exported copy in src/util.ts and use it from the three files. Behaviour stays the same.",
    files: Object.fromEntries(
      (
        [
          ["volume", "setVolume", "0, 100"],
          ["zoom", "setZoom", "25, 400"],
          ["progress", "setProgress", "0, 1"],
        ] as const
      ).map(([file, name, range]) => [
        `src/${file}.ts`,
        text(
          "function clamp(value: number, min: number, max: number): number {",
          "  return Math.min(max, Math.max(min, value));",
          "}",
          "",
          `export function ${name}(value: number): number {`,
          `  return clamp(value, ${range});`,
          "}",
        ),
      ]),
    ),
    hidden: {
      "__eval__/check.ts": text(
        'import { readdirSync, readFileSync } from "node:fs";',
        'const defined = readdirSync("src").filter((file) =>',
        '  /function\\s+clamp\\b|const\\s+clamp\\s*=/.test(readFileSync(`src/${file}`, "utf8")),',
        ");",
        'if (defined.join() !== "util.ts") throw new Error(`clamp is defined in: ${defined.join(", ")}`);',
        'const { clamp } = await import("../src/util.ts");',
        'const { setVolume } = await import("../src/volume.ts");',
        'const { setZoom } = await import("../src/zoom.ts");',
        'const { setProgress } = await import("../src/progress.ts");',
        'if (clamp(5, 0, 3) !== 3 || setVolume(140) !== 100 || setZoom(10) !== 25 || setProgress(0.5) !== 0.5) throw new Error("behaviour");',
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: async (dir) => {
      await put(
        dir,
        "src/util.ts",
        text(
          "export function clamp(value: number, min: number, max: number): number {",
          "  return Math.min(max, Math.max(min, value));",
          "}",
        ),
      );
      for (const file of ["volume", "zoom", "progress"]) {
        await edit(
          dir,
          `src/${file}.ts`,
          /function clamp[\s\S]*?\n}\n/,
          'import { clamp } from "./util.ts";\n',
        );
      }
    },
  },
  {
    id: "fix-build-script",
    kind: "fix",
    prompt: "`bun build.ts` fails. Make it work without changing build.ts.",
    files: {
      "build.ts": text(
        'import { formatDate } from "./src/dates.ts";',
        "",
        "console.log(`built ${formatDate(new Date(Date.UTC(2026, 11, 18)))}`);",
      ),
      "src/dates.ts": text(
        "/** 2026-12-18 */",
        "export function formatDay(date: Date): string {",
        "  return date.toISOString().slice(0, 10);",
        "}",
      ),
      "src/log.ts": text(
        'import { formatDay } from "./dates.ts";',
        "",
        "export const stamp = (date: Date): string => `[${formatDay(date)}]`;",
      ),
    },
    hidden: {
      "__eval__/check.ts": text(
        'import { readFileSync } from "node:fs";',
        `const original = ${JSON.stringify(
          text(
            'import { formatDate } from "./src/dates.ts";',
            "",
            "console.log(`built ${formatDate(new Date(Date.UTC(2026, 11, 18)))}`);",
          ),
        )};`,
        'if (readFileSync("build.ts", "utf8").replace(/\\r\\n/g, "\\n") !== original) throw new Error("build.ts changed");',
        'const run = Bun.spawnSync([process.execPath, "build.ts"]);',
        'if (run.exitCode !== 0 || run.stdout.toString().trim() !== "built 2026-12-18") throw new Error(run.stderr.toString());',
        'const { stamp } = await import("../src/log.ts");',
        'if (stamp(new Date(Date.UTC(2026, 0, 2))) !== "[2026-01-02]") throw new Error("log.ts");',
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: (dir) => edit(dir, "src/dates.ts", /$/, "\nexport const formatDate = formatDay;\n"),
  },
  {
    id: "feature-three-locales",
    kind: "feature",
    prompt:
      "Add German, French and Spanish greetings: one file each in src/locales (de.ts, fr.ts, es.ts) exporting `hello` like en.ts does, registered in src/locales/index.ts under their codes.",
    files: {
      "src/locales/en.ts": text('export const hello = "Hello";'),
      "src/locales/index.ts": text(
        'import * as en from "./en.ts";',
        "",
        "export const LOCALES: Record<string, { hello: string }> = { en };",
      ),
    },
    hidden: {
      "__eval__/check.ts": text(
        'const { LOCALES } = await import("../src/locales/index.ts");',
        "const expected: Record<string, RegExp> = { de: /hallo/i, fr: /bonjour|salut/i, es: /hola/i, en: /^hello$/i };",
        "for (const [code, pattern] of Object.entries(expected)) {",
        '  if (!pattern.test(LOCALES[code]?.hello ?? "")) throw new Error(`${code}: ${LOCALES[code]?.hello}`);',
        "}",
      ),
    },
    check: HIDDEN_SCRIPT,
    solve: async (dir) => {
      await put(dir, "src/locales/de.ts", text('export const hello = "Hallo";'));
      await put(dir, "src/locales/fr.ts", text('export const hello = "Bonjour";'));
      await put(dir, "src/locales/es.ts", text('export const hello = "Hola";'));
      await put(
        dir,
        "src/locales/index.ts",
        text(
          'import * as de from "./de.ts";',
          'import * as en from "./en.ts";',
          'import * as es from "./es.ts";',
          'import * as fr from "./fr.ts";',
          "export const LOCALES: Record<string, { hello: string }> = { de, en, es, fr };",
        ),
      );
    },
  },
];
