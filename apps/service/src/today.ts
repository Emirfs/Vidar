/**
 * The Today page. For any local day (midnight to midnight) the collector gathers what happened from what
 * Vidar already keeps: the owner's prompts and the answers in runs and chats, agents' messages to each
 * other, the commits in the folders worked in (`git log` once per repository), every box's events but
 * heartbeats, incidents opened or resolved, the device homes' journals, Jira issues that changed and the
 * comments and moves posted through Vidar, the owner's pull requests (`gh search prs`, read only) and the
 * reports made.
 *
 * The summary is the lead bot's, as reports are (`reach.ts`): it is woken with the day's material and
 * publishes the words with the `report` tool (`id day:<day>`). Without a lead, or when it has not written
 * it after `LEAD_WAIT_MS`, a counted list is stored so the day is never empty; a day with nothing in it
 * writes nothing. Summaries are made on demand and by themselves once a day at `autoTime`, and the morning
 * report can carry the previous day's.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { localDay } from "@vidar/ledger";
import {
  type DayItem,
  type DaySummary,
  DEFAULT_TODAY_SETTINGS,
  OWNER_USER_ID,
  type TodaySettings,
  type TodayView,
} from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";
import { gitArgs, spawnText } from "./git-process.ts";
import type { NewInboxItem } from "./inbox.ts";
import { clockMinutes, LEAD_WAIT_MS } from "./reach.ts";
import { RequestError } from "./runs.ts";

/** Items a day shows at most (the newest). */
export const MAX_ITEMS = 1_500;
/** Prompts and answers read for a day at most. */
const MAX_MESSAGES = 1_000;
const MAX_AGENT_MESSAGES = 300;
const MAX_BOX_EVENTS = 300;
/** The material the lead gets, at most (characters); sections past it are cut to a count. */
export const MAX_MATERIAL = 24_000;
/** Longest summary kept. */
const SUMMARY_CHARS = 12_000;
/** How long a day's collected items are reused for a page view. */
const ITEMS_TTL_MS = 60_000;
const MINUTE = 60_000;
/** The report tool's id for a day's summary: `day:YYYY-MM-DD`. */
export const DAY_REPORT_PREFIX = "day:";
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface Commit {
  at: string;
  hash: string;
  author: string;
  subject: string;
}

export interface TodayDeps {
  db: ServiceDatabase;
  /** Every box, for its label and its home's journal. */
  boxes(): readonly { id: string; label: string }[];
  journal(deviceId: string, day: string): { text: string; at: Date } | undefined;
  /** The lead bot, when it is on and not paused. */
  lead(): { id: string; handle: string } | undefined;
  /** Wakes a bot with a job (as reports do). */
  wake(botId: string, text: string): void;
  inbox: { add(item: NewInboxItem, userId: string): unknown };
  /** A day's page changed (its summary is being made, or was): every owner window gets it. */
  changed(view: TodayView): void;
  /** A folder's repository root; `git rev-parse` by default. */
  repoOf?(folder: string): Promise<string | undefined>;
  /** A repository's commits in a time range; `git log --all` by default. */
  commits?(repo: string, from: Date, to: Date): Promise<Commit[]>;
  /** The owner's pull requests touched in a time range; `gh search prs` by default (none without gh). */
  pulls?(from: Date, to: Date): Promise<DayItem[]>;
  now?: () => number;
}

/** The local day's start and end (the next midnight); throws on anything but `YYYY-MM-DD`. */
export function dayRange(day: string): { from: Date; to: Date } {
  const m = DAY.exec(day);
  const from = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : undefined;
  if (!from || localDay(from) !== day) throw new RequestError(`Not a day: ${day}`);
  return { from, to: new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1) };
}

/** The day `by` days after `day`. */
export function shiftDay(day: string, by: number): string {
  const { from } = dayRange(day);
  return localDay(new Date(from.getFullYear(), from.getMonth(), from.getDate() + by));
}

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
const oneLine = (text: string, max = 300) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
/**
 * Blocks an app or a harness wraps around the owner's words (`<artifact-view-context …>`,
 * `<system-reminder>`, `<command-name>`): tags with a hyphen in their name, which HTML's own never have.
 */
const WRAPPER =
  /<([a-z][a-z0-9]*-[a-z0-9-]*)\b[^>]*>[\s\S]*?<\/\1\s*>|<[a-z][a-z0-9]*-[a-z0-9-]*\b[^>]*\/>/gi;
const inRange = (iso: string | undefined, from: string, to: string) =>
  iso !== undefined && iso >= from && iso < to;
const isoOf = (value: string) => {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
};

// The default sources: the owner's own git and gh, read only, each with a time limit.

async function run(program: "git" | "gh", args: string[], timeoutMs: number): Promise<string | undefined> {
  try {
    const done = await spawnText(program, args, { signal: AbortSignal.timeout(timeoutMs) });
    return done.code === 0 && !done.cancelled ? done.stdout : undefined;
  } catch {
    // Not installed: the day goes without it.
    return undefined;
  }
}

export async function gitRepoOf(folder: string): Promise<string | undefined> {
  if (!existsSync(folder)) return undefined;
  const top = (await run("git", gitArgs(folder, ["rev-parse", "--show-toplevel"]), 10_000))?.trim();
  return top ? resolve(top) : undefined;
}

export async function gitCommits(repo: string, from: Date, to: Date): Promise<Commit[]> {
  const out = await run(
    "git",
    gitArgs(repo, [
      "log",
      "--all",
      `--since=${from.toISOString()}`,
      `--until=${to.toISOString()}`,
      "--pretty=format:%h%x09%aI%x09%an%x09%s",
    ]),
    15_000,
  );
  return (out ?? "").split("\n").flatMap((line) => {
    const [hash, at, author, ...subject] = line.split("\t");
    const iso = at ? isoOf(at) : undefined;
    return hash && iso && author !== undefined
      ? [{ hash, at: iso, author, subject: subject.join("\t") }]
      : [];
  });
}

/** The owner's pull requests touched between `from` and `to`, through their own `gh` (read only). */
export async function ghPulls(from: Date, to: Date): Promise<DayItem[]> {
  const fromIso = from.toISOString();
  const toIso = to.toISOString();
  // GitHub's search takes whole UTC days: ask a day around it and keep what falls inside.
  const out = await run(
    "gh",
    [
      "search",
      "prs",
      "--author",
      "@me",
      "--updated",
      `${localDay(new Date(from.getTime() - 86_400_000))}..${localDay(new Date(to.getTime() + 86_400_000))}`,
      "--limit",
      "50",
      "--json",
      "number,title,url,repository,state,createdAt,updatedAt,closedAt",
    ],
    20_000,
  );
  if (!out) return [];
  try {
    const list = JSON.parse(out) as {
      number: number;
      title: string;
      url: string;
      repository: { nameWithOwner: string };
      state: string;
      createdAt: string;
      updatedAt: string;
      closedAt?: string | null;
    }[];
    return list.flatMap((pr): DayItem[] => {
      const created = isoOf(pr.createdAt);
      const updated = isoOf(pr.updatedAt);
      const closed = pr.closedAt ? isoOf(pr.closedAt) : undefined;
      const [action, at] = inRange(closed, fromIso, toIso)
        ? [pr.state.toLowerCase() === "merged" ? "merged" : "closed", closed]
        : inRange(created, fromIso, toIso)
          ? ["opened", created]
          : ["updated", updated];
      if (!at || !inRange(at, fromIso, toIso)) return [];
      return [
        {
          at,
          kind: "github",
          action,
          title: `${pr.repository.nameWithOwner}#${pr.number} ${pr.title}`,
          url: pr.url,
          who: "you",
        },
      ];
    });
  } catch {
    return [];
  }
}

// Words.

/** The day's material, grouped by folder, box, Jira, GitHub, agents' messages and reports. */
export function material(items: readonly DayItem[]): string {
  const sections = new Map<string, string[]>();
  const add = (section: string, line: string) => {
    const lines = sections.get(section);
    if (lines) lines.push(line);
    else sections.set(section, [line]);
  };
  for (const item of items) {
    const time = new Date(item.at).toTimeString().slice(0, 5);
    const place = item.folder ? `Folder ${folderName(item.folder)}` : `Conversation "${item.who ?? "?"}"`;
    const rest = `${item.title}${item.detail ? ` — ${oneLine(item.detail, 300)}` : ""}`;
    switch (item.kind) {
      case "prompt":
        add(place, `${time} the owner asked: ${oneLine(item.detail ?? item.title, 400)}`);
        break;
      case "answer":
        add(place, `${time} the agent answered: ${oneLine(item.detail ?? item.title, 500)}`);
        break;
      case "commit":
        add(`Folder ${folderName(item.folder ?? "?")}`, `${time} commit: ${item.title}`);
        break;
      case "message":
        add("Agents writing to each other", `${time} ${item.title}: ${oneLine(item.detail ?? "", 300)}`);
        break;
      case "jira":
        add("Jira", `${time} ${item.action ?? ""} ${oneLine(rest, 400)}`.replace(/\s+/g, " "));
        break;
      case "github":
        add("GitHub", `${time} ${item.action ?? ""} ${item.title}`.replace(/\s+/g, " "));
        break;
      case "report":
        add("Reports", `${time} ${item.action ?? ""} report: ${oneLine(item.detail ?? item.title, 600)}`);
        break;
      default:
        add(
          `Box ${item.box ?? "?"}`,
          `${time} ${item.kind}${item.action ? ` ${item.action}` : ""}: ${oneLine(rest, 500)}`,
        );
    }
  }
  let text = "";
  for (const [title, lines] of sections) {
    const block = `### ${title}\n${lines.map((line) => `- ${line}`).join("\n")}\n\n`;
    text +=
      text.length + block.length > MAX_MATERIAL
        ? `### ${title}\n- (${lines.length} items, cut for length)\n\n`
        : block;
  }
  return text.trim();
}

/** What the lead is woken with: the day's material and how to hand the summary in. */
export function leadPrompt(day: string, items: readonly DayItem[]): string {
  return [
    `Time for the day summary of ${day}.`,
    "Write the owner's summary of that day in Turkish, for a person, not an engineer: plain, friendly, short. Use only the material below; never guess beyond it. Markdown:",
    "- One or two sentences on the day as a whole.",
    '- One "## " heading per project or folder worked in (its folder name), with "- " bullets: what was done, what is left open. Merge related turns; skip trivial ones.',
    '- One "## " heading per box that had something happen, the same way.',
    '- Then "## Jira", "## GitHub" and one heading for the agents\' messages to each other, each only when there is something for it. Every heading in Turkish except names.',
    "No greeting, no sign-off, no code blocks.",
    `Publish it with the report tool: op publish, id ${DAY_REPORT_PREFIX}${day}, text the summary. If you do not within ${LEAD_WAIT_MS / MINUTE} minutes, a counted list is kept instead.`,
    "",
    "Material:",
    material(items),
  ].join("\n");
}

const count = (n: number, word: string) => `${n} ${word}`;

/** Without the lead: what was recorded, counted and grouped, in Turkish like the lead's words. */
export function plainSummary(items: readonly DayItem[]): string {
  if (items.length === 0) return "";
  const groups = new Map<string, DayItem[]>();
  const add = (key: string, item: DayItem) => {
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  };
  for (const item of items) {
    if (item.kind === "message") add("message", item);
    else if (item.folder) add(`folder:${item.folder}`, item);
    else if (item.box) add(`box:${item.box}`, item);
    else if (item.kind === "prompt" || item.kind === "answer") add("chats", item);
    else add(item.kind, item);
  }
  // Projects first, then loose chats, boxes, and the rest in a fixed order.
  const rank = (key: string) =>
    key.startsWith("folder:")
      ? 0
      : key === "chats"
        ? 1
        : key.startsWith("box:")
          ? 2
          : 3 + ["incident", "jira", "github", "message", "report"].indexOf(key);
  const ordered = [...groups].sort(([a], [b]) => rank(a) - rank(b));
  const of = (list: readonly DayItem[], kind: DayItem["kind"]) => list.filter((i) => i.kind === kind);
  const conversations = new Set<string>();
  for (const item of items) {
    const id = item.chatId ?? item.runId;
    if (id) conversations.add(id);
  }
  const commits = of(items, "commit").length;
  const counted = [
    conversations.size > 0 ? count(conversations.size, "konuşma") : "",
    commits > 0 ? count(commits, "commit") : "",
    count(items.length, "kayıt"),
  ].filter(Boolean);
  const parts = [`Lider bot bu günün özetini yazmadı; kayıtlar sayıldı: ${counted.join(", ")}.`];
  const promptLines = (list: DayItem[], max: number) =>
    of(list, "prompt")
      .slice(0, max)
      .map((p) => `- ${oneLine(p.detail ?? p.title, 160)}`);
  for (const [key, list] of ordered) {
    if (key.startsWith("folder:")) {
      const prompts = of(list, "prompt");
      const done = of(list, "commit");
      const head = [
        prompts.length > 0 ? count(prompts.length, "istem") : "",
        of(list, "answer").length > 0 ? count(of(list, "answer").length, "yanıt") : "",
        done.length > 0 ? count(done.length, "commit") : "",
      ].filter(Boolean);
      parts.push(
        [
          `## ${folderName(key.slice("folder:".length))}`,
          ...(head.length > 0 ? [`- ${head.join(", ")}`] : []),
          ...promptLines(list, 6),
          ...done.slice(0, 10).map((c) => `- Commit: ${c.title}`),
        ].join("\n"),
      );
    } else if (key.startsWith("box:")) {
      const incidents = of(list, "incident");
      parts.push(
        [
          `## ${key.slice("box:".length)}`,
          `- ${[count(of(list, "box").length, "olay"), incidents.length > 0 ? count(incidents.length, "arıza kaydı") : ""].filter(Boolean).join(", ")}`,
          ...incidents
            .slice(0, 5)
            .map((i) => `- Arıza ${i.action === "resolved" ? "çözüldü" : "açıldı"}: ${i.title}`),
          ...of(list, "box")
            .slice(0, 6)
            .map((e) => `- ${oneLine(e.title, 120)}`),
        ].join("\n"),
      );
    } else if (key === "chats") {
      parts.push(["## Sohbetler", ...promptLines(list, 8)].join("\n"));
    } else {
      const heading =
        key === "jira"
          ? "Jira"
          : key === "github"
            ? "GitHub"
            : key === "message"
              ? "Ajanların birbirine yazdıkları"
              : key === "report"
                ? "Raporlar"
                : "Arızalar";
      parts.push(
        [
          `## ${heading}`,
          ...list
            .slice(0, 10)
            .map(
              (i) =>
                `- ${oneLine(`${i.title}${i.kind === "message" && i.detail ? `: ${i.detail}` : ""}`, 160)}`,
            ),
          ...(list.length > 10 ? [`- … ve ${list.length - 10} kayıt daha`] : []),
        ].join("\n"),
      );
    }
  }
  return parts.join("\n\n");
}

// The manager.

export class TodayManager {
  readonly #d: TodayDeps;
  readonly #now: () => number;
  /** Days being collected for a summary right now. */
  readonly #collecting = new Set<string>();
  readonly #errors = new Map<string, string>();
  readonly #items = new Map<string, { at: number; items: DayItem[] }>();
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(deps: TodayDeps) {
    this.#d = deps;
    this.#now = deps.now ?? Date.now;
  }

  start(): void {
    this.#timer ??= setInterval(() => void this.tick(), MINUTE);
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  settings(): TodaySettings {
    const { autoOn, autoTime, morningInclude } = this.#d.db.day.state();
    return {
      ...DEFAULT_TODAY_SETTINGS,
      ...(autoOn === undefined ? {} : { autoOn }),
      ...(autoTime === undefined ? {} : { autoTime }),
      ...(morningInclude === undefined ? {} : { morningInclude }),
    };
  }

  setSettings(change: Partial<TodaySettings>): void {
    this.#d.db.day.saveState({ ...this.#d.db.day.state(), ...this.settings(), ...change });
  }

  #today(): string {
    return localDay(new Date(this.#now()));
  }

  #pending(): Record<string, string> {
    return this.#d.db.day.state().pending ?? {};
  }

  #setPending(day: string, askedAt: string | undefined): void {
    const state = this.#d.db.day.state();
    const pending = { ...state.pending };
    if (askedAt === undefined) delete pending[day];
    else pending[day] = askedAt;
    this.#d.db.day.saveState({ ...state, pending });
  }

  /** Everything recorded on a day, oldest first, at most `MAX_ITEMS` (the newest). */
  async collect(day: string): Promise<DayItem[]> {
    const { from, to } = dayRange(day);
    const fromIso = from.toISOString();
    const toIso = to.toISOString();
    const db = this.#d.db;
    const items: DayItem[] = [];

    // Runs and chats: the owner's words and the answers, and the folders they were in.
    const folders = new Set(db.day.usageFolders(day));
    for (const m of db.day.messages(fromIso, toIso, MAX_MESSAGES)) {
      if (m.cwd) folders.add(m.cwd);
      const text = m.text.replace(WRAPPER, " ").trim();
      if (!text) continue;
      items.push({
        at: m.at,
        kind: m.role === "user" ? "prompt" : "answer",
        title: oneLine(text, 240),
        ...(text.length > 240 ? { detail: text } : {}),
        ...(m.cwd ? { folder: m.cwd } : {}),
        who: m.title,
        ...(m.source === "chat" ? { chatId: m.id } : { runId: m.id }),
      });
    }
    for (const m of db.day.agentMessages(fromIso, toIso, MAX_AGENT_MESSAGES))
      items.push({
        at: m.at,
        kind: "message",
        title: `${m.title} → ${m.peer}`,
        detail: m.text,
        ...(m.cwd ? { folder: m.cwd } : {}),
        who: m.title,
        ...(m.source === "chat" ? { chatId: m.id } : { runId: m.id }),
      });

    // Commits, once per repository; items in a repository's folders are put under its root.
    const repoOf = this.#d.repoOf ?? gitRepoOf;
    const commitsOf = this.#d.commits ?? gitCommits;
    const repoByFolder = new Map<string, string>();
    const repos = new Map<string, string>();
    for (const folder of folders) {
      const repo = await repoOf(folder).catch(() => undefined);
      if (!repo) continue;
      repoByFolder.set(folder, repo);
      const key = process.platform === "win32" ? repo.toLowerCase() : repo;
      if (!repos.has(key)) repos.set(key, repo);
    }
    for (const item of items) {
      const repo = item.folder ? repoByFolder.get(item.folder) : undefined;
      if (repo) item.folder = repo;
    }
    const lists = await Promise.all(
      [...repos.values()].map(async (repo) => ({
        repo,
        commits: await commitsOf(repo, from, to).catch((): Commit[] => []),
      })),
    );
    for (const { repo, commits } of lists)
      for (const c of commits)
        if (inRange(c.at, fromIso, toIso))
          items.push({
            at: c.at,
            kind: "commit",
            title: c.subject,
            detail: c.hash,
            folder: repo,
            who: c.author,
          });

    // Boxes: events but heartbeats, incidents, journals.
    const boxes = this.#d.boxes();
    const label = (deviceId: string | undefined) =>
      deviceId === undefined ? undefined : (boxes.find((b) => b.id === deviceId)?.label ?? deviceId);
    for (const e of db.day.deviceEvents(fromIso, toIso, MAX_BOX_EVENTS)) {
      const data = JSON.stringify(e.data);
      items.push({
        at: e.at,
        kind: "box",
        title: e.name,
        ...(data !== "{}" ? { detail: oneLine(data, 300) } : {}),
        box: label(e.deviceId) ?? e.deviceId,
      });
    }
    for (const incident of db.listIncidents(fromIso)) {
      const box = label(incident.deviceId);
      const where = box ? { box } : {};
      if (inRange(incident.openedAt, fromIso, toIso))
        items.push({
          at: incident.openedAt,
          kind: "incident",
          action: "opened",
          title: incident.title,
          ...(incident.evidence ? { detail: oneLine(incident.evidence, 400) } : {}),
          ...where,
        });
      if (incident.resolvedAt && inRange(incident.resolvedAt, fromIso, toIso)) {
        const last = incident.steps.at(-1);
        items.push({
          at: incident.resolvedAt,
          kind: "incident",
          action: "resolved",
          title: incident.title,
          ...(last ? { detail: oneLine(last.text, 400), who: last.by } : {}),
          ...where,
        });
      }
    }
    for (const box of boxes) {
      const journal = this.#d.journal(box.id, day);
      if (!journal) continue;
      const at = Math.min(to.getTime() - 1, Math.max(from.getTime(), journal.at.getTime()));
      items.push({
        at: new Date(at).toISOString(),
        kind: "journal",
        title: oneLine(journal.text.replace(/^#.*$/m, ""), 200),
        detail: journal.text.slice(0, 4_000),
        box: box.label,
      });
    }

    // Jira: issues that changed, and what was posted through Vidar.
    for (const link of db.listJiraLinks())
      if (inRange(link.jira.updated, fromIso, toIso))
        items.push({
          at: link.jira.updated,
          kind: "jira",
          action: "changed",
          title: `${link.jira.key} ${db.getTask(link.taskId)?.task.title ?? ""}`.trim(),
          detail: link.jira.status,
          url: link.jira.url,
        });
    for (const a of db.day.jiraActivity(fromIso, toIso))
      items.push({
        at: a.at,
        kind: "jira",
        action: a.kind,
        title: a.kind === "move" || a.kind === "assign" ? `${a.key} → ${a.text}` : a.key,
        ...(a.kind === "comment" || a.kind === "edit" ? { detail: a.text } : {}),
        who: a.by,
      });

    // The owner's pull requests.
    for (const pr of await (this.#d.pulls ?? ghPulls)(from, to).catch((): DayItem[] => []))
      if (inRange(pr.at, fromIso, toIso)) items.push(pr);

    // Reports made.
    for (const report of db.day.reports(fromIso, toIso))
      items.push({
        at: report.createdAt,
        kind: "report",
        action: report.kind,
        title: oneLine(report.text, 200),
        detail: report.text,
        who: report.by,
      });

    return items.sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX_ITEMS);
  }

  async #itemsOf(day: string, fresh: boolean): Promise<DayItem[]> {
    const cached = this.#items.get(day);
    if (!fresh && cached && this.#now() - cached.at < ITEMS_TTL_MS) return cached.items;
    const items = await this.collect(day);
    this.#items.set(day, { at: this.#now(), items });
    // Only a few days stay in memory.
    for (const key of [...this.#items.keys()].slice(0, -4)) this.#items.delete(key);
    return items;
  }

  summary(day: string): DaySummary | undefined {
    return this.#d.db.day.summary(day);
  }

  async view(day: string, fresh = false): Promise<TodayView> {
    dayRange(day);
    const items = await this.#itemsOf(day, fresh);
    const summary = this.summary(day);
    const error = this.#errors.get(day);
    return {
      day,
      ...(summary ? { summary } : {}),
      items,
      making: this.#collecting.has(day) || this.#pending()[day] !== undefined,
      ...(error ? { error } : {}),
      ...this.settings(),
      days: this.#d.db.day.summaryDays(90),
    };
  }

  async #push(day: string, fresh = false): Promise<void> {
    try {
      this.#d.changed(await this.view(day, fresh));
    } catch (error) {
      console.error(`Today: the page of ${day} could not be read:`, error);
    }
  }

  /**
   * Makes a day's summary (again): the lead is asked to write it, or the counted list is kept at once.
   * Every owner window sees it being made and the result.
   */
  async make(day: string): Promise<void> {
    dayRange(day);
    if (this.#collecting.has(day) || this.#pending()[day] !== undefined) return;
    this.#collecting.add(day);
    this.#errors.delete(day);
    try {
      void this.#push(day);
      const items = await this.#itemsOf(day, true);
      if (items.length === 0) {
        this.#errors.set(day, "Nothing was recorded on this day.");
        return;
      }
      const lead = this.#d.lead();
      if (lead) {
        this.#setPending(day, new Date(this.#now()).toISOString());
        this.#d.wake(lead.id, leadPrompt(day, items));
      } else this.#store(day, plainSummary(items), "vidar");
    } catch (error) {
      this.#errors.set(day, error instanceof Error ? error.message : String(error));
    } finally {
      this.#collecting.delete(day);
      await this.#push(day);
    }
  }

  /** The lead's words for a day (the `report` tool with `id day:<day>`). */
  publish(day: string, text: string, by: string): DaySummary {
    dayRange(day);
    const words = text.trim();
    if (!words) throw new RequestError("The summary is empty.");
    const summary = this.#store(day, words, by);
    void this.#push(day);
    return summary;
  }

  #store(day: string, text: string, by: string): DaySummary {
    const summary: DaySummary = {
      day,
      text: text.slice(0, SUMMARY_CHARS),
      madeAt: new Date(this.#now()).toISOString(),
      by,
    };
    this.#d.db.day.saveSummary(summary);
    this.#setPending(day, undefined);
    this.#errors.delete(day);
    if (day === this.#today())
      this.#d.inbox.add(
        { kind: "day", tone: "ok", title: "Today's summary is ready", detail: summary.text, day },
        OWNER_USER_ID,
      );
    return summary;
  }

  /** The previous day's summary for the morning report, when the owner wants it there. */
  morningPart(): string | undefined {
    if (!this.settings().morningInclude) return undefined;
    const yesterday = shiftDay(this.#today(), -1);
    const summary = this.summary(yesterday);
    return summary ? `**Day summary, ${yesterday}:**\n\n${summary.text}` : undefined;
  }

  /** Runs every minute: today's summary at its time, and the counted list for asks the lead left. */
  async tick(): Promise<void> {
    try {
      await this.#overdue();
      await this.#auto();
    } catch (error) {
      console.error("Today: the daily summary failed:", error);
    }
  }

  async #overdue(): Promise<void> {
    for (const [day, askedAt] of Object.entries(this.#pending())) {
      if (this.#now() - Date.parse(askedAt) < LEAD_WAIT_MS) continue;
      const items = await this.#itemsOf(day, true);
      if (items.length > 0) this.#store(day, plainSummary(items), "vidar");
      else this.#setPending(day, undefined);
      await this.#push(day);
    }
  }

  async #auto(): Promise<void> {
    const settings = this.settings();
    if (!settings.autoOn) return;
    const now = new Date(this.#now());
    if (now.getHours() * 60 + now.getMinutes() < clockMinutes(settings.autoTime)) return;
    const today = localDay(now);
    const state = this.#d.db.day.state();
    if (state.lastAuto === today) return;
    this.#d.db.day.saveState({ ...state, lastAuto: today });
    await this.make(today);
  }
}
