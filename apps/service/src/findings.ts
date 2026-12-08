/**
 * The tester's findings (ADR 0042 §5–6): what it saw wrong in Vidar's interface, with pictures at each width.
 * Each finding gets one board card; the same problem seen again (same fingerprint) only counts and gets a
 * fresh picture. The owner approves a finding (a run of Vidar's agent fixes it) or rejects it (the tester
 * learns it is not a problem). Once the fix is merged the tester plays the journey again and verifies it.
 * Pictures live in the tester's folder and are served under a token, like a device camera's.
 */
import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FindingInput, FindingPictureData } from "@vidar/harness";
import type { FindingPicture, FindingState, FindingView, Task, TaskStatus } from "@vidar/protocol";
import { RequestError } from "./runs.ts";

export const FINDINGS_MIGRATION = `CREATE TABLE IF NOT EXISTS ui_findings (
     id TEXT PRIMARY KEY,
     fingerprint TEXT NOT NULL,
     finding TEXT NOT NULL,
     updated_at TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE INDEX IF NOT EXISTS ui_findings_by_fingerprint ON ui_findings(fingerprint);`;

/** A finding as stored: the view without picture addresses, which depend on the service's token. */
export type Finding = Omit<FindingView, "pictures"> & {
  fingerprint: string;
  pictures: Omit<FindingPicture, "url">[];
};

export interface FindingStore {
  all(): Finding[];
  get(id: string): Finding | undefined;
  byFingerprint(fingerprint: string): Finding | undefined;
  put(finding: Finding): void;
}

export function findingStore(db: Database): FindingStore {
  const all = db.query<{ finding: string }, []>("SELECT finding FROM ui_findings ORDER BY updated_at DESC");
  const get = db.query<{ finding: string }, [string]>("SELECT finding FROM ui_findings WHERE id = ?");
  const byPrint = db.query<{ finding: string }, [string]>(
    "SELECT finding FROM ui_findings WHERE fingerprint = ? ORDER BY updated_at DESC LIMIT 1",
  );
  const put = db.query(
    `INSERT INTO ui_findings (id, fingerprint, finding, updated_at) VALUES ($id, $fingerprint, $finding, $at)
     ON CONFLICT(id) DO UPDATE SET fingerprint = excluded.fingerprint, finding = excluded.finding,
       updated_at = excluded.updated_at`,
  );
  const parse = (row: { finding: string } | null) => (row ? (JSON.parse(row.finding) as Finding) : undefined);
  return {
    all: () => all.all().map((row) => JSON.parse(row.finding) as Finding),
    get: (id) => parse(get.get(id)),
    byFingerprint: (fingerprint) => parse(byPrint.get(fingerprint)),
    put(finding) {
      put.run({
        $id: finding.id,
        $fingerprint: finding.fingerprint,
        $finding: JSON.stringify(finding),
        $at: finding.lastSeen,
      });
    },
  };
}

/** The same problem, whatever words the tester used: its kind, where, the page's path and the element (or title). */
export function fingerprintOf(
  input: Pick<FindingInput, "kind" | "place" | "page" | "selector" | "title">,
): string {
  let path = input.page;
  try {
    const url = new URL(input.page);
    path = `${url.pathname}${url.hash}`;
  } catch {
    // Not an address: the text as given.
  }
  const what = input.selector?.trim() || input.title.trim().toLowerCase().replace(/\s+/g, " ");
  return createHash("sha256")
    .update([input.kind, input.place, path, what].join("\n"))
    .digest("hex")
    .slice(0, 24);
}

export const FINDING_PATH = "/findings/";

export interface FindingsDeps {
  store: FindingStore;
  /** Where the pictures go: `<folder>/<finding id>/`. */
  folder: string;
  tasks: {
    set(task: Task, scheduleId: undefined, ownerUserId: string): void;
    get(taskId: string): Task | undefined;
    move(taskId: string, status: TaskStatus): void;
  };
  inbox(item: { title: string; detail: string; taskId: string }): void;
  /** The tester bot: its model for the card, and where its lessons go. */
  tester(): { id: string; model: string; accountId?: string; chatId?: string } | undefined;
  learn(botId: string, text: string): void;
  /** Starts the run that fixes an approved finding (ADR 0042 §6); returns its id and branch. */
  startFix(finding: Finding): Promise<{ runId: string; branch: string }>;
  changed(): void;
  /** The folder the cards' runs work in: the repository, when it is set. */
  repo(): string | undefined;
  ownerUserId: string;
  now?: () => Date;
}

/** One line per finding, for the tester. */
const line = (f: Finding) =>
  `- ${f.id} [${f.state}] ${f.title} (${f.kind}, ${f.place}, ${f.widths.join("/")} px, seen ${f.count}×)${f.journey ? ` journey "${f.journey}"` : ""}${f.note ? ` — ${f.note}` : ""}`;

export class Findings {
  readonly #deps: FindingsDeps;
  readonly #token = randomUUID();

  constructor(deps: FindingsDeps) {
    this.#deps = deps;
  }

  #now(): string {
    return (this.#deps.now?.() ?? new Date()).toISOString();
  }

  #save(finding: Finding): void {
    this.#deps.store.put(finding);
    this.#deps.changed();
  }

  /** Writes the pictures, replacing older ones of the same width and moment. */
  #store(id: string, when: "before" | "after", pictures: readonly FindingPictureData[]): Finding["pictures"] {
    const dir = join(this.#deps.folder, id);
    mkdirSync(dir, { recursive: true });
    return pictures.map((picture) => {
      const ext = picture.mimeType === "image/png" ? "png" : "jpg";
      writeFileSync(join(dir, `${when}-${picture.width}.${ext}`), Buffer.from(picture.data, "base64"));
      return { width: picture.width, when };
    });
  }

  #merge(old: Finding["pictures"], fresh: Finding["pictures"]): Finding["pictures"] {
    const key = (p: Omit<FindingPicture, "url">) => `${p.when}-${p.width}`;
    const keys = new Set(fresh.map(key));
    return [...old.filter((p) => !keys.has(key(p))), ...fresh];
  }

  #description(f: Finding): string {
    return [
      `**What is wrong:** ${f.what}`,
      "",
      `**What the owner would expect:** ${f.expected}`,
      "",
      `- Where: ${f.place === "test" ? "the test Vidar" : "the real Vidar, look-only"}, ${f.page}`,
      `- Widths: ${f.widths.map((w) => `${w} px`).join(", ")}`,
      ...(f.journey ? [`- Journey: ${f.journey} (a recorded flow in the tester's conversation)`] : []),
      `- Kind: ${f.kind}`,
      "",
      "Filed by @tester. Approve it on this card to have Vidar's agent fix it, or reject it.",
    ].join("\n");
  }

  /** The tester files a finding: a new one gets a card; the same one seen again only counts. */
  file(input: FindingInput, pictures: readonly FindingPictureData[]): string {
    const fingerprint = fingerprintOf(input);
    const now = this.#now();
    const known = this.#deps.store.byFingerprint(fingerprint);
    if (known?.state === "rejected")
      return `Not filed: the owner rejected this as not a problem${known.note ? ` (${known.note})` : ""}.`;
    if (known && known.state !== "verified") {
      const back = known.state === "fixed";
      const seen: Finding = {
        ...known,
        count: known.count + 1,
        lastSeen: now,
        widths: [...new Set([...known.widths, ...input.widths])],
        pictures: this.#merge(known.pictures, this.#store(known.id, "before", pictures)),
        // Seen again after its fix merged: the fix did not hold.
        ...(back ? { state: "open" as const, note: "Seen again after the fix was merged." } : {}),
      };
      this.#save(seen);
      if (back && seen.taskId) this.#deps.tasks.move(seen.taskId, "backlog");
      return `Seen again: ${seen.id} (${seen.count}×, ${seen.state}). No new card.`;
    }
    const tester = this.#deps.tester();
    const id = `f-${randomUUID().slice(0, 8)}`;
    const finding: Finding = {
      id,
      fingerprint,
      title: input.title,
      what: input.what,
      expected: input.expected,
      kind: input.kind,
      place: input.place,
      page: input.page,
      widths: input.widths,
      ...(input.journey ? { journey: input.journey } : {}),
      ...(tester?.chatId ? { conversation: `chat:${tester.chatId}` } : {}),
      state: "open",
      count: known ? known.count + 1 : 1,
      firstSeen: now,
      lastSeen: now,
      pictures: this.#store(id, "before", pictures),
      // A verified finding that shows up again is a new regression with a card of its own.
      ...(known ? { note: `Came back after ${known.id} was verified.` } : {}),
    };
    if (tester) {
      const taskId = randomUUID();
      const repo = this.#deps.repo();
      this.#deps.tasks.set(
        {
          id: taskId,
          title: input.title,
          description: this.#description(finding),
          ...(repo ? { cwd: repo } : {}),
          engine: "vidar",
          model: tester.model,
          ...(tester.accountId ? { accountId: tester.accountId } : {}),
          assigneeId: this.#deps.ownerUserId,
          findingId: id,
          status: "backlog",
          priority: input.kind === "error" ? "high" : "normal",
          labels: ["finding", input.kind],
        },
        undefined,
        this.#deps.ownerUserId,
      );
      finding.taskId = taskId;
      this.#deps.inbox({ title: `New finding: ${input.title}`, detail: input.what, taskId });
    }
    this.#save(finding);
    return `Filed ${id}${finding.taskId ? " with a card on the board" : ""}.`;
  }

  list(state?: FindingState): string {
    const found = this.#deps.store.all().filter((f) => state === undefined || f.state === state);
    return found.length === 0 ? "No findings." : found.map(line).join("\n");
  }

  /** The tester played a fixed finding again: verified closes its card; not fixed puts it back. */
  verify(id: string, fixed: boolean, note: string, pictures: readonly FindingPictureData[]): string {
    const finding = this.#deps.store.get(id);
    if (!finding) throw new RequestError(`There is no finding ${id}.`);
    const after = this.#merge(finding.pictures, this.#store(id, "after", pictures));
    const next: Finding = fixed
      ? { ...finding, state: "verified", note, pictures: after, lastSeen: this.#now() }
      : { ...finding, state: "open", note: `Not fixed: ${note}`, pictures: after, lastSeen: this.#now() };
    this.#save(next);
    if (finding.taskId) this.#deps.tasks.move(finding.taskId, fixed ? "done" : "backlog");
    return fixed
      ? `${id} verified; its card is done.`
      : `${id} is open again; its card is back in the backlog.`;
  }

  /** The owner's decision. */
  async decide(id: string, decision: "approve" | "reject" | "fixed", note?: string): Promise<void> {
    const finding = this.#deps.store.get(id);
    if (!finding) throw new RequestError("This finding no longer exists.");
    if (decision === "fixed") {
      // Fixed outside the fix loop: the tester checks it as it would a merged fix.
      if (finding.state !== "open" && finding.state !== "approved")
        throw new RequestError(`This finding is ${finding.state}; only an open one can be marked fixed.`);
      // The note is the owner's own words, if any: the state says the rest, in the app's language.
      const { note: _earlier, ...rest } = finding;
      this.#save({ ...rest, state: "fixed", ...(note ? { note } : {}) });
      if (finding.taskId) this.#deps.tasks.move(finding.taskId, "review");
      return;
    }
    if (decision === "reject") {
      this.#save({ ...finding, state: "rejected", ...(note ? { note } : {}) });
      if (finding.taskId) this.#deps.tasks.move(finding.taskId, "done");
      const tester = this.#deps.tester();
      if (tester)
        this.#deps.learn(
          tester.id,
          `Not a problem: "${finding.title}"${note ? ` — ${note}` : ""}. Do not file it again.`,
        );
      return;
    }
    if (finding.state !== "open")
      throw new RequestError(`This finding is ${finding.state}; only an open one can be approved.`);
    this.#save({ ...finding, state: "approved", ...(note ? { note } : {}) });
    const { runId, branch } = await this.#deps.startFix(finding).catch((error: unknown) => {
      // The run could not start: the finding is open again, with why, for the owner to try again.
      this.#save({
        ...finding,
        state: "open",
        note: `The fix could not start: ${error instanceof Error ? error.message : String(error)}`,
      });
      throw error;
    });
    this.#save({ ...this.#deps.store.get(id)!, state: "fixing", runId, branch });
  }

  /** The run fixing a finding, while one is. */
  runOf(id: string): string | undefined {
    return this.#deps.store.get(id)?.runId;
  }

  /** A card moved by hand: to To do is approving its open finding (ADR 0042 §6). */
  cardMoved(task: Task, before: Task | undefined): void {
    if (!task.findingId || task.status !== "todo" || before?.status === "todo") return;
    const finding = this.#deps.store.get(task.findingId);
    if (finding?.state === "open") void this.decide(finding.id, "approve").catch(() => undefined);
  }

  /** Findings whose fix is being made, with their branches, for the merge watch. */
  fixing(): Finding[] {
    return this.#deps.store.all().filter((f) => f.state === "fixing" && f.branch);
  }

  /** The fix's pull request merged: the tester verifies it next. */
  merged(id: string): void {
    const finding = this.#deps.store.get(id);
    if (!finding || finding.state !== "fixing") return;
    this.#save({ ...finding, state: "fixed", note: "The fix was merged; the tester checks it next." });
    if (finding.taskId) this.#deps.tasks.move(finding.taskId, "review");
  }

  views(): FindingView[] {
    return this.#deps.store.all().map(({ fingerprint: _f, ...finding }) => ({
      ...finding,
      pictures: finding.pictures.map((p) => ({ ...p, url: this.#url(finding.id, p) })),
    }));
  }

  #url(id: string, picture: Omit<FindingPicture, "url">): string {
    const dir = join(this.#deps.folder, id);
    const name =
      (existsSync(dir) ? readdirSync(dir) : []).find((file) =>
        file.startsWith(`${picture.when}-${picture.width}.`),
      ) ?? `${picture.when}-${picture.width}.jpg`;
    return `${FINDING_PATH}${this.#token}/${id}/${name}`;
  }

  /** A finding's picture for the app's <img>: a picture load carries no Origin, and the token is the key. */
  serve(pathname: string): Response | undefined {
    if (!pathname.startsWith(FINDING_PATH)) return undefined;
    const [token, id, name] = pathname.slice(FINDING_PATH.length).split("/");
    if (
      token !== this.#token ||
      !id ||
      !name ||
      !/^f-[0-9a-f]{8}$/.test(id) ||
      !/^(before|after)-\d+\.(png|jpg)$/.test(name)
    )
      return new Response("Not found.", { status: 404 });
    const path = join(this.#deps.folder, id, name);
    if (!existsSync(path)) return new Response("Not found.", { status: 404 });
    const file = Bun.file(path);
    return new Response(file, {
      headers: { "content-type": file.type, "cache-control": "private, max-age=60" },
    });
  }
}
