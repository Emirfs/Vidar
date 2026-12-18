/**
 * The owner's rules for the loop (hooks), on top of the gates (ADR 0041): where the gates check fixed things
 * (read first, a plan step's check, proof), these check what the owner wrote down. Each rule is a Markdown
 * file in `.vidar/rules/` of the folder (project) or of the home folder (yours; a project rule hides yours of
 * the same name):
 *
 * ```markdown
 * ---
 * when: before
 * tools: [shell]
 * match: "git push.*--force"
 * action: deny
 * ---
 * Never force-push; open a pull request instead.
 * ```
 *
 * `when` is before, after, stream or path; `tools` (before/after) names the tools it is about, all when left
 * out; `match` is a regular expression, case-insensitive; `action` (before only) is deny, ask or note (the
 * default).
 *
 * - `before` a tool call: `match` is tested on the call's arguments as JSON. `deny` refuses the call with the
 *   rule's text, `ask` makes it wait for the owner's approval in every mode, `note` adds the text to its result.
 * - `after` a tool call: `match` is tested on its output; the text is added to the result.
 * - `stream`: `match` is tested on what the model is writing (its text and the arguments of its calls) while
 *   it writes. On a match the answer is stopped, thrown away and asked again with the rule's text in front,
 *   once per rule and turn.
 * - `path`: `paths` (globs relative to the working directory) name files; the first time a call touches one,
 *   the rule's text joins that call's result, and it stays with the conversation after a summary.
 *
 * Rules are enforced by the loop, not asked of the model: the model only reads their text where it applies.
 * They never change the system prompt or the tool list, so the prompt cache stays whole.
 */
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { frontMatter } from "./context.ts";

export type HookWhen = "before" | "after" | "stream" | "path";
export type HookAction = "deny" | "ask" | "note";

export interface HookRule {
  name: string;
  when: HookWhen;
  /** before/after: the tools it is about; empty for every tool. */
  tools: readonly string[];
  match?: RegExp;
  /** path: globs relative to the working directory. */
  paths: readonly string[];
  action: HookAction;
  /** What the model reads when the rule applies. */
  text: string;
  /** The file it came from. */
  path: string;
}

export interface HookProblem {
  path: string;
  error: string;
}

const WHEN: Record<string, HookWhen> = { before: "before", after: "after", stream: "stream", path: "path" };
const ACTION: Record<string, HookAction> = { deny: "deny", ask: "ask", note: "note" };
/** A rule's text is for the model to read where it applies; past this it is cut. */
const RULE_CHARS = 4_000;

export const hookFolder = (root: string): string => join(root, ".vidar", "rules");

/** `[a, b]` or `a, b` or `a` as a list. */
function list(value: string | undefined): string[] {
  if (value === undefined) return [];
  const inner = value.trim().replace(/^\[(.*)\]$/, "$1");
  return inner
    .split(",")
    .map((item) => item.trim().replace(/^(["'])(.*)\1$/, "$2"))
    .filter((item) => item !== "");
}

/** One rule file; throws a readable reason when it is not one. */
export function hookFrom(text: string, path: string): HookRule {
  const fields = frontMatter(text);
  const when = WHEN[fields.when?.trim() ?? ""];
  if (when === undefined)
    throw new Error(`"when" must be before, after, stream or path, not "${fields.when ?? ""}".`);
  const action = fields.action === undefined ? "note" : ACTION[fields.action.trim()];
  if (action === undefined) throw new Error(`"action" must be deny, ask or note, not "${fields.action}".`);
  if (action !== "note" && when !== "before")
    throw new Error(`"action: ${action}" only works with "when: before".`);
  let match: RegExp | undefined;
  if (fields.match !== undefined && fields.match.trim() !== "") {
    try {
      match = new RegExp(fields.match, "i");
    } catch (error) {
      throw new Error(`"match" is not a regular expression: ${(error as Error).message}`);
    }
  }
  const paths = list(fields.paths);
  if (when === "path" && paths.length === 0) throw new Error('"when: path" needs "paths".');
  if (when === "stream" && match === undefined) throw new Error('"when: stream" needs "match".');
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
  if (body === "") throw new Error("The rule has no text below its front matter.");
  return {
    name: fields.name?.trim() || basename(path).replace(/\.md$/i, ""),
    when,
    tools: list(fields.tools),
    ...(match === undefined ? {} : { match }),
    paths,
    action,
    text: body.length > RULE_CHARS ? `${body.slice(0, RULE_CHARS)}…` : body,
    path,
  };
}

async function readFolder(folder: string, problems: HookProblem[]): Promise<HookRule[]> {
  const names = (await readdir(folder).catch(() => [] as string[]))
    .filter((name) => /\.md$/i.test(name))
    .sort();
  const rules: HookRule[] = [];
  for (const name of names) {
    const path = join(folder, name);
    try {
      rules.push(hookFrom(await readFile(path, "utf8"), path));
    } catch (error) {
      problems.push({ path, error: (error as Error).message });
    }
  }
  return rules;
}

/** The rules for work in `cwd`: the folder's and yours, the folder's hiding yours of the same name. */
export async function loadHooks(
  cwd: string,
  home = homedir(),
): Promise<{ rules: HookRule[]; problems: HookProblem[] }> {
  const problems: HookProblem[] = [];
  const own = await readFolder(hookFolder(cwd), problems);
  const same = hookFolder(cwd).toLowerCase() === hookFolder(home).toLowerCase();
  const yours = same ? [] : await readFolder(hookFolder(home), problems);
  const names = new Set(own.map((rule) => rule.name));
  return { rules: [...own, ...yours.filter((rule) => !names.has(rule.name))], problems };
}

const about = (rule: HookRule, tool: string): boolean => rule.tools.length === 0 || rule.tools.includes(tool);

/** The `before` rules a call meets: the first `deny`, else the `ask`s and `note`s. */
export function beforeCall(
  rules: readonly HookRule[],
  tool: string,
  args: unknown,
): { deny?: HookRule; ask: HookRule[]; notes: HookRule[] } {
  const text = JSON.stringify(args ?? {});
  const met = rules.filter(
    (rule) => rule.when === "before" && about(rule, tool) && (rule.match?.test(text) ?? true),
  );
  const deny = met.find((rule) => rule.action === "deny");
  return {
    ...(deny === undefined ? {} : { deny }),
    ask: met.filter((rule) => rule.action === "ask"),
    notes: met.filter((rule) => rule.action === "note"),
  };
}

/** The `after` rules a finished call meets. */
export function afterCall(rules: readonly HookRule[], tool: string, output: string): HookRule[] {
  return rules.filter(
    (rule) => rule.when === "after" && about(rule, tool) && (rule.match?.test(output) ?? true),
  );
}

/** How a rule's text reads inside a tool result. */
export const ruleNote = (rule: HookRule): string => `[The owner's rule "${rule.name}"]\n${rule.text}`;

/** The paths a call names in its arguments: `path`, `from`, `to`, and a `path:range` read without its range. */
export function pathsOf(args: unknown): string[] {
  if (typeof args !== "object" || args === null) return [];
  const fields = args as Record<string, unknown>;
  return ["path", "from", "to"]
    .map((key) => fields[key])
    .filter((value): value is string => typeof value === "string" && value.trim() !== "")
    .map((value) => value.replace(/:\d+(-\d*)?$/, ""));
}

/** The `path` rules whose globs match a path a call touched, relative to `cwd`. */
export function pathRules(rules: readonly HookRule[], cwd: string, touched: readonly string[]): HookRule[] {
  const relatives = touched.map((path) => {
    const rel = isAbsolute(path) ? relative(cwd, path) : path;
    return rel.replaceAll("\\", "/").replace(/^\.\//, "");
  });
  return rules.filter(
    (rule) =>
      rule.when === "path" &&
      rule.paths.some((glob) => {
        const pattern = new Bun.Glob(glob);
        return relatives.some((rel) => !rel.startsWith("../") && pattern.match(rel));
      }),
  );
}
