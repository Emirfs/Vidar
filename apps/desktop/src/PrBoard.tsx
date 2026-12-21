/**
 * The GitHub page's board: one row per pull request of the picked repository (Vidar's by default) with the
 * face of the bot working its branch (else who opened it), its title and number, the stage track (open, CI,
 * merged, release, installed), the one thing that stands at its stage and how long since it last moved.
 * Grouped as Waiting (open), On the way (merged, not here yet) and Installed (folded); filters for the
 * owner's own, the open ones and this week's. j/k or the arrows move through the rows, Esc lets go; the
 * selected one opens in the right panel with its big track, what comes next, its checks, files and reviews.
 * Merging goes through Vidar's GitHub App where it is installed, else the pull request opens on GitHub.
 * Styled in `styles/github.css`; where a pull request stands comes from `prSteps.ts`.
 */
import type { BotView, MyPull, PrCheck, PrRelease } from "@vidar/protocol";
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { botHue, Face, type FaceSize, type Mood, moodOf } from "./Face.tsx";
import { loadPrs, pickPrRepo, useGithubPrs } from "./githubPrs.ts";
import { locale, msg, plural, t } from "./i18n.tsx";
import {
  BotIcon,
  BranchIcon,
  CheckIcon,
  ChevronIcon,
  ChipIcon,
  ExternalIcon,
  MergeIcon,
  PullRequestIcon,
  ReloadIcon,
  SettingsIcon,
  TruckIcon,
} from "./icons.tsx";
import { PaneFocusContext, useNav } from "./nav.tsx";
import { PageBack } from "./PageBack.tsx";
import { publishPanelViews, showPanelView } from "./panelViews.ts";
import {
  botOf,
  ciSpan,
  type Group,
  groupOf,
  isMine,
  isReleasePull,
  lastMove,
  releaseOf,
  STEP_AT,
  STEP_TONE,
  type Step,
  type StepTone,
  stepOf,
  waitingPulls,
} from "./prSteps.ts";
import { useStore } from "./store.tsx";
import { useRestartToUpdate } from "./UpdatePrompt.tsx";
import { timeAgo, useNow } from "./ui.tsx";
import { useUpdate } from "./updater.ts";

const WEEK_MS = 7 * 24 * 3_600_000;
const STAGES = [msg("PR open"), msg("CI"), msg("PR merged"), msg("In a release"), msg("Installed here")];

/** One pull request as the board shows it. */
interface Row {
  key: string;
  pull: MyPull;
  release?: PrRelease;
  step: Step;
  group: Group;
  mine: boolean;
  /** When it last moved. */
  at: string;
  bot?: BotView;
  /** A release pull request of Vidar's. */
  releasePull: boolean;
}

type Filter = "mine" | "open" | "week";
const FILTERS: readonly [Filter, string][] = [
  ["mine", msg("My own")],
  ["open", msg("Still open")],
  ["week", msg("This week")],
];

/** The order in the Waiting group: what waits for the owner first, drafts last. */
const OPEN_ORDER: Record<Step, number> = {
  ready: 0,
  approval: 1,
  checks: 2,
  failing: 3,
  conflict: 4,
  changes: 5,
  review: 6,
  draft: 7,
  release: 8,
  building: 8,
  installer: 8,
  update: 8,
  done: 8,
};

const TAB_ID = "github/pull";
const OWNER = "github";

const keyOf = (pull: MyPull) => `${pull.repo}#${pull.number}`;
/** A title as people say it: without its Conventional Commits type ("feat: ", "fix(ui)!: "). */
const plainTitle = (title: string) => title.replace(/^[a-z]+(\([^)]*\))?!?:\s+/, "");
const passes = (filter: Filter, row: Row, now: number) =>
  filter === "mine"
    ? row.mine
    : filter === "open"
      ? row.group === "open"
      : now - Date.parse(row.at) < WEEK_MS;

/** "now", "25 min", "2 h", "3 days": how long since it last moved. */
function age(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return t("now");
  if (minutes < 60) return t("{n} min", { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("{h} h", { h: hours });
  return t("{n} days", { n: Math.floor(hours / 24) });
}

/** "4 s", "3 min 45 s": how long CI took. */
function span(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60
    ? t("{n} s", { n: seconds })
    : t("{m} min {s} s", { m: Math.floor(seconds / 60), s: seconds % 60 });
}

/** A time of day today, else a date. */
function when(iso: string, now: number): string {
  const date = new Date(iso);
  return new Date(now).toDateString() === date.toDateString()
    ? date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(locale(), { day: "numeric", month: "short" });
}

/** The face of the bot working the branch, release-please's truck, a bot account's head, or a person's face. */
function Who({ row, size, mood }: { row: Row; size: FaceSize; mood?: Mood }) {
  const { workspace } = useStore();
  const { bot, pull } = row;
  if (row.releasePull || (pull.authorBot && !bot))
    return (
      <span className="ghb-robo" data-size={size} title={pull.author.replace(/^app\//, "")}>
        {row.releasePull ? <TruckIcon /> : <BotIcon />}
      </span>
    );
  return (
    <span className="ghb-who" title={bot?.name ?? pull.author}>
      {bot ? (
        <Face
          hue={botHue(bot, workspace?.devices.list ?? [])}
          mood={mood ?? (row.group === "open" ? moodOf(bot.state) : "awake")}
          seed={bot.id}
          size={size}
        />
      ) : (
        <Face mood={mood ?? "awake"} seed={pull.author} size={size} />
      )}
    </span>
  );
}

/** The stage track: a dot per stage joined by segments; what is done glows, the stage it is in shows how it goes. */
function Track({ row, stages, times }: { row: Row; stages: number; times?: readonly string[] }) {
  const at = row.step === "done" ? stages : STEP_AT[row.step];
  const tone: StepTone | undefined = row.step === "done" ? undefined : STEP_TONE[row.step];
  const parts: ReactNode[] = [];
  for (let i = 0; i < stages; i++) {
    parts.push(
      <span
        key={`d${i}`}
        className="ghb-dot"
        data-k={i}
        data-st={i < at ? "ok" : i === at ? "cur" : "todo"}
        data-tone={i === at ? tone : undefined}
      >
        {times && (
          <>
            <em>{t(STAGES[i] as string)}</em>
            <small>{times[i] || "—"}</small>
          </>
        )}
      </span>,
    );
    if (i < stages - 1)
      parts.push(
        <i
          key={`g${i}`}
          className="ghb-seg"
          data-k={i}
          data-st={i < at - 1 ? "ok" : i === at - 1 ? "in" : "todo"}
          data-tone={i === at - 1 ? tone : undefined}
        />,
      );
  }
  return (
    <div
      className="ghb-track"
      data-stages={stages}
      data-big={times ? "" : undefined}
      aria-hidden={times ? undefined : true}
    >
      {parts}
    </div>
  );
}

const counted = (checks: readonly PrCheck[]) =>
  checks.filter((check) => check.state === "passed" || check.state === "skipped").length;

/** The one thing that stands at a pull request's stage, at the row's end. */
function StateItem({ row, onMerge }: { row: Row; onMerge: (row: Row) => void }) {
  const { pull } = row;
  switch (row.step) {
    case "ready":
      return (
        <button
          type="button"
          className="ghb-merge"
          onClick={(event) => {
            event.stopPropagation();
            onMerge(row);
          }}
        >
          {t("Merge")}
        </button>
      );
    case "approval":
      return (
        <span className="ghb-chip" data-tone="you">
          {t("Waits for approval")}
        </span>
      );
    case "checks":
      return (
        <span className="ghb-chip" data-tone="run">
          <i className="ghb-spin" />
          {t("CI {done}/{total}", { done: counted(pull.checks), total: pull.checks.length })}
        </span>
      );
    case "failing":
      return (
        <span className="ghb-chip ghb-mono" data-tone="fail">
          ✕ {pull.checks.find((check) => check.state === "failed")?.name}
        </span>
      );
    case "conflict":
      return (
        <span className="ghb-chip" data-tone="fail">
          {t("Conflict")}
        </span>
      );
    case "changes":
      return (
        <span className="ghb-chip" data-tone="idle">
          {t("Changes requested")}
        </span>
      );
    case "review":
      return (
        <span className="ghb-chip" data-tone="idle">
          {t("Review")}
        </span>
      );
    case "draft":
      return (
        <span className="ghb-chip" data-tone="idle">
          {t("draft")}
        </span>
      );
    case "done":
      return pull.stage === "installed" && row.release ? (
        <span className="ghb-ver">{row.release.version}</span>
      ) : null;
    default:
      // On its way: the group's header says which release and how it goes.
      return null;
  }
}

/** What comes next for a pull request, in one sentence, and its tone. */
function nextStep(row: Row): [StepTone | "done", string] {
  const { pull, release, bot } = row;
  const version = release?.version ?? "";
  switch (row.step) {
    case "done":
      return [
        "done",
        pull.stage === "installed"
          ? t("Arrived on this computer with {version}", { version })
          : t("Merged into main"),
      ];
    case "update":
      return ["you", t("{version} is out · update Vidar to get it", { version })];
    case "building":
      return ["run", t("{version}'s installer is being built", { version })];
    case "installer":
      return ["fail", t("{version}'s installer failed to build", { version })];
    case "release":
      return [
        "idle",
        release
          ? t("Waits for release {version} · #{number}", { version, number: release.number })
          : t("Waits for the next release"),
      ];
    case "ready":
      return [
        "you",
        row.releasePull
          ? t("Merging it releases {version}", { version })
          : pull.review === "approved"
            ? t("Approved, CI passed · ready to merge")
            : t("CI passed · ready to merge"),
      ];
    case "checks":
      return ["run", t("CI is running")];
    case "approval":
      return ["you", t("A run waits for approval on GitHub")];
    case "failing":
      return [
        "fail",
        t("{check} failed", { check: pull.checks.find((check) => check.state === "failed")?.name ?? "" }),
      ];
    case "draft":
      return [
        "draft",
        bot && moodOf(bot.state) === "busy"
          ? t("Draft · {name} is writing it", { name: bot.name })
          : t("Draft"),
      ];
    case "conflict":
      return ["fail", t("Conflicts with main")];
    case "changes":
      return ["idle", t("Changes requested")];
    case "review":
      return ["idle", t("Waits for a review")];
  }
}

const CHECK_MARK: Record<PrCheck["state"], string> = {
  passed: "✓",
  skipped: "–",
  failed: "✕",
  pending: "",
  waiting: "⏸",
};

const CHECK_WORD: Record<PrCheck["state"], string> = {
  pending: msg("Running"),
  waiting: msg("Waits for approval"),
  passed: msg("Passed"),
  failed: msg("Failed"),
  skipped: msg("Skipped"),
};

const REVIEW_WORD = {
  approved: msg("Approved"),
  changes: msg("Asked for changes"),
  commented: msg("Commented"),
  dismissed: msg("Dismissed"),
  pending: msg("Reviewing"),
} as const;

/** The selected pull request in the right panel. */
function PrDetail({
  row,
  stages,
  note,
  onMerge,
}: {
  row: Row;
  stages: number;
  note: string | undefined;
  onMerge: (row: Row) => void;
}) {
  const now = useNow(1000);
  const { open } = useNav();
  const { pull, release, bot } = row;
  const ci = ciSpan(pull, now);
  const times = [
    when(pull.createdAt, now),
    ci === undefined ? "" : span(ci),
    pull.mergedAt ? when(pull.mergedAt, now) : "",
    release?.mergedAt ? release.version : "",
    pull.stage === "installed" && release?.installedAt ? when(release.installedAt, now) : "",
  ];
  const [tone, sentence] = nextStep(row);
  const passed = counted(pull.checks);
  const failing = pull.checks.some((check) => check.state === "failed");
  const total = pull.additions + pull.deletions;
  const reviewShown = !row.releasePull && pull.mergedAt === undefined;
  const author = pull.author.replace(/^app\//, "");
  return (
    <div className="ghd">
      <div className="ghd-body">
        <div className="ghd-head">
          <Who row={row} size="medium" />
          <div className="ghd-who">
            <span>
              #{pull.number} · {bot?.name ?? author}
            </span>
            <span className="ghd-branch">
              <BranchIcon />
              {pull.branch}
            </span>
          </div>
        </div>
        <h2 className="ghd-title">{plainTitle(pull.title)}</h2>
        <Track row={row} stages={stages} times={times} />
        <p className="ghd-next" data-tone={tone}>
          <i className="ghb-dot-mark" />
          {sentence}
        </p>
        <section className="ghd-block">
          <h3 className="ghd-block-head">
            {t("Checks")}
            {pull.checks.length > 0 && (
              <span data-bad={failing || undefined}>
                {passed}/{pull.checks.length}
              </span>
            )}
          </h3>
          {pull.checks.length === 0 ? (
            <div className="ghd-line" data-state="none">
              {pull.draft ? t("A draft: no checks ran") : t("No checks")}
            </div>
          ) : (
            pull.checks.map((check) => (
              <div key={check.name} className="ghd-line" data-state={check.state}>
                <span className="ghd-mark">
                  {check.state === "pending" ? <i className="ghb-spin" /> : CHECK_MARK[check.state]}
                </span>
                {check.url ? (
                  <a className="ghd-name" href={check.url} target="_blank" rel="noreferrer">
                    {check.name}
                  </a>
                ) : (
                  <b className="ghd-name">{check.name}</b>
                )}
                <span className="ghd-meta">{t(CHECK_WORD[check.state])}</span>
                <span className="ghd-end">
                  {check.startedAt && check.completedAt
                    ? span(Date.parse(check.completedAt) - Date.parse(check.startedAt))
                    : check.startedAt && check.state === "pending"
                      ? span(now - Date.parse(check.startedAt))
                      : ""}
                </span>
              </div>
            ))
          )}
        </section>
        <section className="ghd-block">
          <h3 className="ghd-block-head">
            {t("Files")}
            <span>
              {pull.changedFiles} · <b className="ghd-add">+{pull.additions}</b>{" "}
              <b className="ghd-del">−{pull.deletions}</b>
            </span>
          </h3>
          {total > 0 && (
            <span className="ghd-ratio" aria-hidden="true">
              <i style={{ flexGrow: pull.additions }} />
              <b style={{ flexGrow: pull.deletions }} />
            </span>
          )}
          {pull.files.map((file) => {
            const cut = file.path.lastIndexOf("/") + 1;
            return (
              <div key={file.path} className="ghd-line ghd-file">
                <span className="ghd-dir">{file.path.slice(0, cut)}</span>
                <span className="ghd-file-name">{file.path.slice(cut)}</span>
                <span className="ghd-end">
                  <span className="ghd-add">+{file.additions}</span>
                  {file.deletions > 0 && <span className="ghd-del"> −{file.deletions}</span>}
                </span>
              </div>
            );
          })}
        </section>
        {reviewShown && (
          <section className="ghd-block">
            <h3 className="ghd-block-head">{t("Reviews")}</h3>
            {pull.reviews.length === 0 ? (
              <div className="ghd-line" data-state="none">
                {pull.review === "required" ? t("Waits for a review") : t("No review yet")}
              </div>
            ) : (
              pull.reviews.map((review) => (
                <div key={review.author} className="ghd-line">
                  <Face
                    mood={review.state === "approved" ? "awake" : "busy"}
                    seed={review.author}
                    size="xs"
                  />
                  <b className="ghd-reviewer">{review.author}</b>
                  <span className="ghd-review" data-state={review.state}>
                    {t(REVIEW_WORD[review.state])}
                  </span>
                </div>
              ))
            )}
          </section>
        )}
      </div>
      {note && (
        <p className="ghd-note" role="status">
          {note}
        </p>
      )}
      <div className="ghd-bar">
        <a className="ghb-btn" href={pull.url} target="_blank" rel="noreferrer">
          <ExternalIcon />
          {t("Open on GitHub")}
        </a>
        {bot?.chatId && pull.mergedAt === undefined && (
          <button
            type="button"
            className="ghb-btn"
            onClick={(event) => open({ page: "chat", chatId: bot.chatId as string }, event)}
          >
            <Who row={row} size="xs" mood="awake" />
            {t("Go to the chat")}
          </button>
        )}
        {pull.mergedAt === undefined && (
          <button
            type="button"
            className="ghb-btn ghd-merge"
            data-ready={row.step === "ready" || undefined}
            disabled={row.step !== "ready"}
            title={row.step === "ready" ? undefined : t("Not ready to merge yet")}
            onClick={() => onMerge(row)}
          >
            <MergeIcon />
            {t("Merge")}
          </button>
        )}
      </div>
    </div>
  );
}

/** The release the road group's pull requests wait on, and how it goes. */
function RoadSummary({ rows, onPick }: { rows: readonly Row[]; onPick: (release: PrRelease) => void }) {
  const update = useUpdate();
  const restart = useRestartToUpdate();
  const lead =
    rows.find((row) => row.step === "update") ??
    rows.find((row) => row.step === "installer") ??
    rows.find((row) => row.step === "building") ??
    rows[0];
  if (!lead) return null;
  const release = lead.release;
  const version = release?.version ?? "";
  switch (lead.step) {
    case "update":
      return (
        <>
          {t("{version} is out", { version })}
          {update.phase === "ready" ? (
            <button type="button" className="ghb-update" onClick={restart}>
              {t("Update now")}
            </button>
          ) : (
            <span>· {t("update Vidar to get it")}</span>
          )}
        </>
      );
    case "installer":
      return (
        <>
          <span className="ghb-bad">{t("{version}'s installer failed to build", { version })}</span>
          {release?.installerUrl && (
            <a className="ghb-link" href={release.installerUrl} target="_blank" rel="noreferrer">
              {t("See the build")}
            </a>
          )}
        </>
      );
    case "building":
      return (
        <>
          {t("{version}'s installer is being built", { version })}
          <span className="ghb-busy" aria-hidden="true">
            <i />
          </span>
        </>
      );
    default:
      return release ? (
        <>
          {t("waits for release {version}", { version })}
          <button type="button" className="ghb-link ghb-mono" onClick={() => onPick(release)}>
            #{release.number}
          </button>
        </>
      ) : (
        t("waits for the next release")
      );
  }
}

export function PrBoard({ onSettings }: { onSettings: () => void }) {
  const { request, workspace } = useStore();
  const prs = useGithubPrs();
  const view = prs.view;
  const now = useNow(30_000);
  const focused = useContext(PaneFocusContext);
  const [filters, setFilters] = useState<Record<Filter, boolean>>({ mine: true, open: false, week: false });
  const [doneOpen, setDoneOpen] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [note, setNote] = useState<{ key: string; text: string; bad?: boolean }>();
  const list = useRef<HTMLDivElement>(null);
  const bots = workspace?.bots;
  const github = workspace?.github;
  const appLogin = github?.app?.botLogin;

  useEffect(() => {
    void loadPrs(request);
  }, [request]);

  const rows = useMemo<Row[]>(() => {
    if (!view) return [];
    return view.pulls.map((pull) => {
      const release = releaseOf(view, pull);
      const step = stepOf(pull, release);
      const bot = botOf(pull, bots ?? []);
      return {
        key: keyOf(pull),
        pull,
        ...(release ? { release } : {}),
        step,
        group: groupOf(pull, step),
        mine: isMine(view, pull, bots ?? [], appLogin),
        at: lastMove(pull, release, step),
        ...(bot ? { bot } : {}),
        releasePull: isReleasePull(view, pull),
      };
    });
  }, [view, bots, appLogin]);

  const { shown, open, road, done, order } = useMemo(() => {
    const shown = rows.filter((row) =>
      FILTERS.every(([filter]) => !filters[filter] || passes(filter, row, now)),
    );
    const open = shown
      .filter((row) => row.group === "open")
      .sort(
        (a, b) => OPEN_ORDER[a.step] - OPEN_ORDER[b.step] || b.pull.createdAt.localeCompare(a.pull.createdAt),
      );
    const road = shown.filter((row) => row.group === "road");
    const done = shown.filter((row) => row.group === "done").sort((a, b) => b.at.localeCompare(a.at));
    // The rows in the order j/k walks them: the installed ones only while unfolded.
    return { shown, open, road, done, order: [...open, ...road, ...(doneOpen ? done : [])] };
  }, [rows, filters, now, doneOpen]);
  const current = rows.find((row) => row.key === selected);
  const followed = view !== undefined && view.repo === view.releaseRepo;
  const stages = followed ? 5 : 3;
  const waiting = waitingPulls(view);
  const openWaiting = open.filter((row) => row.step === "ready" || row.step === "approval").length;

  const merge = useCallback(
    async (row: Row) => {
      const { pull } = row;
      const installed = github?.installations.some((installation) =>
        installation.repositories.some((repo) => repo.toLowerCase() === pull.repo.toLowerCase()),
      );
      if (!github?.app || !installed || !/^[0-9a-f]{40}$/.test(pull.head)) {
        void request({ type: "open_external", url: pull.url });
        setNote({
          key: row.key,
          text: t(
            "Vidar's GitHub App is not installed on {repo}: #{number} opened on GitHub, merge it there.",
            {
              repo: pull.repo,
              number: pull.number,
            },
          ),
        });
        return;
      }
      setNote({ key: row.key, text: t("Merging #{number}…", { number: pull.number }) });
      const ack = await request({
        type: "github_pr_merge",
        repo: pull.repo,
        number: pull.number,
        head: pull.head,
      });
      if (!ack.ok) {
        setNote({ key: row.key, text: ack.error ?? t("The request failed."), bad: true });
        return;
      }
      setNote({ key: row.key, text: t("#{number} merged.", { number: pull.number }) });
      void loadPrs(request, true);
    },
    [github, request],
  );

  const select = useCallback((key: string | undefined) => {
    setSelected(key);
    if (key === undefined) return;
    showPanelView(TAB_ID);
    requestAnimationFrame(() =>
      list.current?.querySelector(`[data-pr="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" }),
    );
  }, []);

  // The selected pull request shows in the right panel while the board is on screen.
  const noteText = note && note.key === current?.key ? note.text : undefined;
  useEffect(() => {
    if (!current) return;
    return publishPanelViews(OWNER, [
      {
        id: TAB_ID,
        label: `#${current.pull.number}`,
        icon: <BranchIcon />,
        body: <PrDetail row={current} stages={stages} note={noteText} onMerge={merge} />,
        onClose: () => setSelected(undefined),
      },
    ]);
  }, [current, stages, noteText, merge]);

  // j/k and the arrows move through the rows, Esc lets the selected one go.
  useEffect(() => {
    if (!focused) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if ((event.target as HTMLElement).closest("input, textarea, select, [contenteditable='true']")) return;
      if (event.key === "Escape") {
        if (selected === undefined) return;
        event.preventDefault();
        setSelected(undefined);
        return;
      }
      const step =
        event.key === "j" || event.key === "ArrowDown"
          ? 1
          : event.key === "k" || event.key === "ArrowUp"
            ? -1
            : 0;
      if (step === 0 || order.length === 0) return;
      event.preventDefault();
      const at = order.findIndex((row) => row.key === selected);
      const next =
        at < 0 ? (step > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, at + step));
      select(order[next]?.key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused, order, selected, select]);

  const pickRelease = (release: PrRelease) => {
    const row = rows.find((r) => r.releasePull && r.pull.number === release.number);
    if (row) select(row.key);
    else void request({ type: "open_external", url: release.url });
  };

  const counts = Object.fromEntries(
    FILTERS.map(([filter]) => [filter, rows.filter((row) => passes(filter, row, now)).length]),
  ) as Record<Filter, number>;
  const repo = view?.repo ?? prs.repo;
  const repos = view?.repos ?? (repo ? [repo] : []);
  const doneFaces = [...new Map(done.map((row) => [row.bot?.id ?? row.pull.author, row])).values()].slice(
    0,
    5,
  );

  const rowOf = (row: Row) => (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the board's own keys (j/k, the arrows) move through the rows.
    <div
      key={row.key}
      className="ghb-row"
      data-pr={row.key}
      data-group={row.group}
      data-you={(row.group === "open" && (row.step === "ready" || row.step === "approval")) || undefined}
      data-bad={
        (row.group === "open" && STEP_TONE[row.step as Exclude<Step, "done">] === "fail") || undefined
      }
      aria-selected={row.key === selected}
      role="option"
      tabIndex={-1}
      onClick={() => select(row.key)}
    >
      <Who row={row} size="small" />
      <span className="ghb-title">
        <b>{plainTitle(row.pull.title)}</b>
        <span className="ghb-num">#{row.pull.number}</span>
      </span>
      <Track row={row} stages={stages} />
      <span className="ghb-state">
        <StateItem row={row} onMerge={merge} />
      </span>
      <span className="ghb-age">{age(row.at, now)}</span>
    </div>
  );

  const head = (group: Group, icon: ReactNode, label: string, count: number, summary: ReactNode) => {
    const inner = (
      <>
        <span className="ghb-group-icon">{icon}</span>
        <b>{label}</b>
        <span className="ghb-count">{count}</span>
        <span className="ghb-sum">{summary}</span>
      </>
    );
    // The installed ones fold away under their header.
    return group === "done" ? (
      <button
        type="button"
        className="ghb-group"
        data-group={group}
        data-folded={!doneOpen || undefined}
        aria-expanded={doneOpen}
        onClick={() => setDoneOpen(!doneOpen)}
      >
        {inner}
        <span className="ghb-chev">
          <ChevronIcon />
        </span>
      </button>
    ) : (
      <div className="ghb-group" data-group={group}>
        {inner}
      </div>
    );
  };

  return (
    <div className="ghb">
      <div className="ghb-head">
        <PageBack />
        <span className="ghb-icon">
          <PullRequestIcon />
        </span>
        <h1 className="ghb-h1">{t("Pull requests")}</h1>
        <label className="ghb-repo">
          <span className="visually-hidden">{t("Repository")}</span>
          <select value={repo || ""} onChange={(event) => pickPrRepo(request, event.target.value)}>
            {!repo && <option value="">Vidar</option>}
            {repos.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <ChevronIcon />
        </label>
        <span className="ghb-head-end">
          {waiting > 0 && (
            <span className="ghb-pill">
              <i />
              {plural(waiting, "{count} needs you", "{count} need you")}
            </span>
          )}
          <button
            type="button"
            className="ghb-ib"
            title={t("Vidar's app")}
            aria-label={t("Vidar's app")}
            onClick={onSettings}
          >
            <SettingsIcon />
          </button>
        </span>
      </div>
      <div className="ghb-bar">
        <div className="ghb-filters">
          {FILTERS.map(([filter, label]) => (
            <button
              key={filter}
              type="button"
              aria-pressed={filters[filter]}
              onClick={() => setFilters((now) => ({ ...now, [filter]: !now[filter] }))}
            >
              {t(label)}
              <em>{counts[filter]}</em>
            </button>
          ))}
        </div>
        {view && (
          <span className="ghb-here" title={t("The version on this computer")}>
            <ChipIcon />
            {view.version}
          </span>
        )}
        <button
          type="button"
          className="ghb-ib"
          disabled={prs.busy}
          data-busy={prs.busy || undefined}
          title={view ? t("read {time}", { time: timeAgo(view.at, now) }) : t("Refresh")}
          aria-label={t("Refresh")}
          onClick={() => void loadPrs(request, true)}
        >
          <ReloadIcon />
        </button>
      </div>
      {(prs.error || view?.noGh || view?.failed || (note && !current)) && (
        <div className="ghb-notes">
          {prs.error && (
            <p className="ghb-note" data-bad="">
              {prs.error}
            </p>
          )}
          {view?.noGh && (
            <p className="ghb-note">
              {t("Install GitHub's gh on this computer and sign in to see the pull requests.")}
            </p>
          )}
          {view?.failed && (
            <p className="ghb-note">{t("Could not read: {repos}", { repos: view.failed.join(", ") })}</p>
          )}
          {note && !current && (
            <p className="ghb-note" data-bad={note.bad || undefined} role="status">
              {note.text}
            </p>
          )}
        </div>
      )}
      <div className="ghb-cols" aria-hidden="true">
        <span />
        <div className="ghb-track ghb-labels" data-stages={stages}>
          {STAGES.slice(0, stages).flatMap((label, i) => [
            ...(i > 0 ? [<i key={`g${label}`} />] : []),
            <span key={label}>{t(label)}</span>,
          ])}
        </div>
        <span />
      </div>
      <div className="ghb-list" ref={list} role="listbox" aria-label={t("Pull requests")}>
        {view && !view.noGh && shown.length === 0 && (
          <p className="ghb-empty">
            {rows.length === 0
              ? t("No pull requests in the last 14 days.")
              : t("None of them pass these filters.")}
          </p>
        )}
        {open.length > 0 && (
          <>
            {head(
              "open",
              <PullRequestIcon />,
              t("Pending"),
              open.length,
              openWaiting > 0 && (
                <span className="ghb-you">
                  {plural(openWaiting, "{count} needs you", "{count} need you")}
                </span>
              ),
            )}
            {open.map(rowOf)}
          </>
        )}
        {road.length > 0 && (
          <>
            {head(
              "road",
              <MergeIcon />,
              t("On the way"),
              road.length,
              <RoadSummary rows={road} onPick={pickRelease} />,
            )}
            {road.map(rowOf)}
          </>
        )}
        {done.length > 0 && !filters.open && (
          <>
            {head(
              "done",
              <CheckIcon />,
              followed ? t("Installed here") : t("Merged"),
              done.length,
              <>
                {!doneOpen && (
                  <span className="ghb-faces">
                    {doneFaces.map((row) => (
                      <Who key={row.key} row={row} size="xs" mood="asleep" />
                    ))}
                  </span>
                )}
                {followed && view && t("{version} on this computer", { version: view.version })}
              </>,
            )}
            {doneOpen && done.map(rowOf)}
          </>
        )}
      </div>
    </div>
  );
}
