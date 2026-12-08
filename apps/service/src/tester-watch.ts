/**
 * The tester's watch on main (ADR 0042 §6): every few minutes while the tester is on, the owner's repository
 * is fetched. When `origin/main` moved, fixes whose pull requests merged are marked fixed, and the tester is
 * woken with a `merge` wake naming the changed files and the fixes to verify. It uses the owner's `git` and
 * `gh` logins, as the engineering watcher does.
 */
import type { Finding } from "./findings.ts";
import type { TesterExec } from "./tester-env.ts";

export interface TesterWatchDeps {
  exec: TesterExec;
  /** The repository folder, when the tester's settings name one. */
  repo(): string | undefined;
  /** Whether the tester is on: the watch only works while it is. */
  active(): boolean;
  /** The last `origin/main` the watch saw; undefined before its first look. */
  seen(): string | undefined;
  remember(head: string): void;
  fixing(): Finding[];
  merged(findingId: string): void;
  /** Wakes the tester with a merge wake. */
  wake(text: string): void;
}

export const WATCH_MINUTES = 10;
const FILES_NAMED = 40;

/** Builds the merge wake's text. */
export function mergeText(changed: readonly string[], landed: readonly Finding[]): string {
  return [
    "main moved. Update your test Vidar (tester_env update) and look again at the pages these files touch:",
    ...changed.slice(0, FILES_NAMED).map((file) => `- ${file}`),
    ...(changed.length > FILES_NAMED ? [`… and ${changed.length - FILES_NAMED} more`] : []),
    ...(landed.length > 0
      ? [
          "",
          "Fixes merged, to verify:",
          ...landed.map((f) => `- ${f.id}: ${f.title}${f.journey ? ` (journey "${f.journey}")` : ""}`),
        ]
      : []),
  ].join("\n");
}

/** One look at main. Returns what it did, for tests and logs. */
export async function watchMain(deps: TesterWatchDeps): Promise<"idle" | "first" | "same" | "woke"> {
  const repo = deps.repo();
  if (!deps.active() || !repo) return "idle";
  await deps.exec(["git", "fetch", "origin"], { cwd: repo });
  const head = (await deps.exec(["git", "rev-parse", "origin/main"], { cwd: repo })).stdout.trim();
  if (!head) return "idle";
  const seen = deps.seen();
  if (head === seen) return "same";
  deps.remember(head);
  // The first look only remembers where main is: everything before it was there when the tester started.
  if (seen === undefined) return "first";
  const landed: Finding[] = [];
  for (const finding of deps.fixing()) {
    const prs = await deps.exec(
      ["gh", "pr", "list", "--head", finding.branch as string, "--state", "merged", "--json", "number"],
      { cwd: repo },
    );
    let merged = false;
    try {
      merged = prs.code === 0 && (JSON.parse(prs.stdout || "[]") as unknown[]).length > 0;
    } catch {
      merged = false;
    }
    if (merged) {
      deps.merged(finding.id);
      landed.push(finding);
    }
  }
  const diff = await deps.exec(["git", "diff", "--name-only", seen, head], { cwd: repo });
  const changed = diff.code === 0 ? diff.stdout.split(/\r?\n/).filter(Boolean) : [];
  deps.wake(mergeText(changed, landed));
  return "woke";
}

/** The prompt of the run that fixes an approved finding (ADR 0042 §6). */
export function fixPrompt(finding: Finding, branch: string, pictures: string): string {
  return [
    `Fix this problem the tester found in Vidar's interface (finding ${finding.id}).`,
    "",
    `Title: ${finding.title}`,
    `What is wrong: ${finding.what}`,
    `What the owner expects: ${finding.expected}`,
    `Where: ${finding.place === "test" ? "the test Vidar" : "the owner's real Vidar"}, ${finding.page}`,
    `Widths: ${finding.widths.map((w) => `${w} px`).join(", ")}`,
    ...(finding.journey
      ? [
          `Journey that reaches it: "${finding.journey}" (a recorded flow of the tester; reach the page from this description)`,
        ]
      : []),
    `Pictures of it: ${pictures} (before-<width>.jpg or .png)`,
    "",
    `This folder is a worktree of the Vidar repository on branch ${branch}, made from origin/main for this fix alone.`,
    "1. Run bun install, then read AGENTS.md and follow it.",
    "2. Find every place the problem shows up (desktop and phone width, English and Turkish text) and fix it there.",
    "3. Prove each step: run the tests you touch, and picture the page at the widths above in a dev server of this folder (ui_dev_server, ui_responsive).",
    `4. Commit on ${branch}, push it (git push -u origin ${branch}) and open a pull request with gh pr create, titled "Fix: ${finding.title}", whose body names finding ${finding.id}. Never merge it: the owner does.`,
  ].join("\n");
}
