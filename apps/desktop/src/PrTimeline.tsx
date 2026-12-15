/**
 * My pull requests: the owner's pull requests of the last 14 days on their way to the installed app
 * (`github_prs`, read through their own gh). Grouped by stage, one row each with a bar on a time axis from
 * opened through merged and released to installed; the selected one opens beside the list (under its row
 * at phone width, where the axis is left out). Read again every two minutes while open.
 */
import type { GithubPrsView, MyPull, PrCheck, PrNeed, PrRelease, PrStage } from "@vidar/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { locale, msg, plural, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { timeAgo } from "./ui.tsx";

const POLL_MS = 120_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Below this width the axis is left out and the selected pull request opens under its row. */
const AXIS_MIN_WIDTH = 720;

const GROUPS: readonly { stage: PrStage; label: string }[] = [
  { stage: "needs_you", label: msg("Needs you") },
  { stage: "open", label: msg("Still open") },
  { stage: "merged", label: msg("Merged, not in a release") },
  { stage: "released", label: msg("In a release, not installed") },
  { stage: "installed", label: msg("Installed here") },
  { stage: "done", label: msg("Merged") },
];

const NEED_LABEL: Record<PrNeed, string> = {
  failing: msg("Check failed"),
  approval: msg("Run waits for approval"),
  changes: msg("Changes requested"),
  conflict: msg("Conflict"),
  installer: msg("Installer failed"),
};

const CHECK_LABEL: Record<PrCheck["state"], string> = {
  pending: msg("Running"),
  waiting: msg("Waits for approval"),
  passed: msg("Passed"),
  failed: msg("Failed"),
  skipped: msg("Skipped"),
};

const repoName = (repo: string) => repo.split("/")[1] ?? repo;
const when = (iso: string) =>
  new Date(iso).toLocaleString(locale(), {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const keyOf = (pull: MyPull) => `${pull.repo}#${pull.number}`;

/** The link that answers what the pull request needs: the failed check, the held run, the failed build. */
function needLink(pull: MyPull, release: PrRelease | undefined): { label: string; url: string } | undefined {
  const need = pull.needs[0];
  if (need === "failing") {
    const url = pull.checks.find((check) => check.state === "failed")?.url;
    return { label: t("See the check"), url: url ?? pull.url };
  }
  if (need === "approval") {
    const url = pull.checks.find((check) => check.state === "waiting")?.url;
    return { label: t("Approve on GitHub"), url: url ?? pull.url };
  }
  if (need === "installer" && release?.installerUrl)
    return { label: t("See the build"), url: release.installerUrl };
  if (need) return { label: t("Open on GitHub"), url: pull.url };
  return undefined;
}

/** The short state chips of a row. */
function Chips({ pull, release }: { pull: MyPull; release: PrRelease | undefined }) {
  const running = pull.stage === "open" && pull.checks.some((check) => check.state === "pending");
  return (
    <span className="prt-chips">
      {pull.needs.map((need) => (
        <span
          key={need}
          className={`prt-chip ${need === "failing" || need === "installer" ? "bad" : "wait"}`}
        >
          {t(NEED_LABEL[need])}
        </span>
      ))}
      {pull.draft && <span className="prt-chip">{t("Draft")}</span>}
      {running && <span className="prt-chip live">{t("Checks running")}</span>}
      {pull.stage === "merged" && release && (
        <span className="prt-chip">{t("Goes into {version}", { version: release.version })}</span>
      )}
      {pull.stage === "released" && release && (
        <span className="prt-chip wait">
          {t("{version} waits to be installed", { version: release.version })}
        </span>
      )}
      {pull.stage === "installed" && <span className="prt-chip ok">{t("Arrived")}</span>}
    </span>
  );
}

/** The bar on the time axis: open, merged, released, installed, each its own stretch. */
function Bar({
  pull,
  release,
  from,
  span,
  now,
}: {
  pull: MyPull;
  release: PrRelease | undefined;
  from: number;
  span: number;
  now: number;
}) {
  const x = (iso: string | undefined) =>
    iso === undefined ? undefined : Math.min(100, Math.max(0, ((Date.parse(iso) - from) / span) * 100));
  const end = ((now - from) / span) * 100;
  const opened = x(pull.createdAt) ?? 0;
  const merged = x(pull.mergedAt);
  const released = x(release?.mergedAt ? (release.publishedAt ?? release.mergedAt) : undefined);
  const installed = pull.stage === "installed" ? (x(release?.installedAt) ?? released) : undefined;
  const openTone =
    pull.stage === "needs_you" && !pull.mergedAt
      ? pull.needs.includes("failing")
        ? "bad"
        : "wait"
      : pull.stage === "done"
        ? "ok"
        : "live";
  const parts: { from: number; to: number; tone: string }[] = [
    { from: opened, to: merged ?? end, tone: openTone },
  ];
  if (merged !== undefined && pull.stage !== "done") {
    parts.push({ from: merged, to: released ?? end, tone: "merged" });
    if (released !== undefined)
      parts.push({
        from: released,
        to: installed ?? end,
        tone: pull.needs.includes("installer") ? "bad" : "released",
      });
    if (installed !== undefined) parts.push({ from: installed, to: end, tone: "installed" });
  }
  return (
    <div className="prt-track" aria-hidden="true">
      {parts
        .filter((part) => part.to > part.from)
        .map((part) => (
          <span
            key={`${part.tone}-${part.from}`}
            className={`prt-seg ${part.tone}`}
            style={{ left: `${part.from}%`, width: `${part.to - part.from}%` }}
          />
        ))}
      {[merged, released, installed].map(
        (at, index) =>
          at !== undefined && (
            <span key={["m", "r", "i"][index]} className={`prt-mark m${index}`} style={{ left: `${at}%` }} />
          ),
      )}
    </div>
  );
}

function Step({ done, tone, label, at }: { done: boolean; tone?: string; label: string; at?: string }) {
  return (
    <li className={`prt-step ${done ? "done" : ""} ${tone ?? ""}`}>
      <span className="prt-step-dot" />
      <span className="prt-step-label">{label}</span>
      {at && <span className="prt-step-at num">{at}</span>}
    </li>
  );
}

/** The selected pull request: its way so far, its checks, the release it went into. */
function Detail({
  pull,
  release,
  releaseRepo,
  onClose,
}: {
  pull: MyPull;
  release: PrRelease | undefined;
  releaseRepo: string;
  onClose: () => void;
}) {
  const passed = pull.checks.filter((check) => check.state === "passed" || check.state === "skipped").length;
  const followed = pull.repo === releaseRepo;
  const link = needLink(pull, release);
  return (
    <aside className="prt-detail" aria-label={pull.title}>
      <div className="prt-detail-head">
        <div className="prt-detail-title">
          <strong className="prt-detail-name">{pull.title}</strong>
          <span className="prt-meta num">
            #{pull.number} · {pull.repo}
          </span>
        </div>
        <button type="button" className="prt-close" aria-label={t("Close")} onClick={onClose}>
          ×
        </button>
      </div>
      <ol className="prt-steps">
        <Step done label={t("Opened")} at={when(pull.createdAt)} />
        <Step
          done={pull.checks.length > 0 && passed === pull.checks.length}
          tone={pull.needs.includes("failing") ? "bad" : pull.needs.includes("approval") ? "wait" : undefined}
          label={
            pull.checks.length === 0
              ? t("No checks")
              : t("Checks: {passed} of {total} passed", { passed, total: pull.checks.length })
          }
        />
        <Step
          done={pull.mergedAt !== undefined}
          label={t("Merged into main")}
          {...(pull.mergedAt ? { at: when(pull.mergedAt) } : {})}
        />
        {followed && (
          <>
            <Step
              done={release?.mergedAt !== undefined}
              label={
                release ? t("Release {version}", { version: release.version }) : t("In the next release")
              }
              {...(release?.mergedAt ? { at: when(release.publishedAt ?? release.mergedAt) } : {})}
            />
            <Step
              done={release?.installer === "passed"}
              tone={
                release?.installer === "failed"
                  ? "bad"
                  : release?.installer === "waiting"
                    ? "wait"
                    : undefined
              }
              label={
                release?.installer === "failed"
                  ? t("Installer build failed")
                  : release?.installer === "passed"
                    ? t("Installer built")
                    : release?.mergedAt
                      ? t("Installer being built")
                      : t("Installer")
              }
              {...(release?.builtAt ? { at: when(release.builtAt) } : {})}
            />
            <Step
              done={pull.stage === "installed"}
              tone={pull.stage === "released" ? "wait" : undefined}
              label={
                pull.stage === "installed"
                  ? t("Arrived on this computer")
                  : pull.stage === "released"
                    ? t("Waits: update Vidar to get it")
                    : t("On this computer")
              }
              {...(pull.stage === "installed" && release?.installedAt
                ? { at: when(release.installedAt) }
                : {})}
            />
          </>
        )}
      </ol>
      {pull.checks.length > 0 && (
        <ul className="prt-checks">
          {pull.checks.map((check) => (
            <li key={check.name} className="prt-check">
              <span className={`prt-check-dot ${check.state}`} />
              {check.url ? (
                <a className="prt-check-name" href={check.url} target="_blank" rel="noreferrer">
                  {check.name}
                </a>
              ) : (
                <span className="prt-check-name">{check.name}</span>
              )}
              <span className="prt-meta">{t(CHECK_LABEL[check.state])}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="prt-links">
        {link && link.url !== pull.url && (
          <a className="prt-act" href={link.url} target="_blank" rel="noreferrer">
            {link.label}
          </a>
        )}
        <a className="button button-secondary button-small" href={pull.url} target="_blank" rel="noreferrer">
          {t("Open on GitHub")}
        </a>
        {release && (
          <a
            className="button button-secondary button-small"
            href={release.url}
            target="_blank"
            rel="noreferrer"
          >
            {t("Release pull request #{number}", { number: release.number })}
          </a>
        )}
      </div>
    </aside>
  );
}

function Row({
  pull,
  release,
  selected,
  axis,
  onSelect,
}: {
  pull: MyPull;
  release: PrRelease | undefined;
  selected: boolean;
  axis: { from: number; span: number; now: number };
  onSelect: () => void;
}) {
  const link = needLink(pull, release);
  return (
    <div
      className={`prt-row ${pull.stage === "needs_you" ? "needs" : ""}`}
      data-selected={selected || undefined}
    >
      <button type="button" className="prt-row-main" aria-expanded={selected} onClick={onSelect}>
        <span className="prt-title">{pull.title}</span>
        <span className="prt-line">
          <span className="prt-meta num">
            #{pull.number} · {repoName(pull.repo)}
          </span>
          <Chips pull={pull} release={release} />
        </span>
      </button>
      <div className="prt-axis-cell">
        <Bar pull={pull} release={release} {...axis} />
      </div>
      {link && (
        <a className="prt-act" href={link.url} target="_blank" rel="noreferrer">
          {link.label}
        </a>
      )}
    </div>
  );
}

/**
 * The axis: from a little before the oldest pull request shown (at most the 14-day window) to a little
 * after now, so a day's work is as readable as two weeks'.
 */
function axisRange(view: GithubPrsView | undefined, now: number): { from: number; span: number } {
  const since = view ? Date.parse(view.since) : now - 14 * DAY_MS;
  const oldest = Math.min(now - HOUR_MS, ...(view?.pulls ?? []).map((pull) => Date.parse(pull.createdAt)));
  const from = Math.max(since, oldest - Math.max(HOUR_MS / 2, (now - oldest) * 0.04));
  return { from, span: (now - from) * 1.04 };
}

/** Lines on the axis: hours over a short range, days over a long one, about eight of them labelled. */
function axisTicks(from: number, span: number, now: number): { at: number; label: string; key: string }[] {
  const range = now - from;
  const hourly = range <= 2 * DAY_MS;
  const step = hourly
    ? ([1, 2, 3, 6, 12].find((hours) => range / (hours * HOUR_MS) <= 8) ?? 12) * HOUR_MS
    : (Math.ceil(range / DAY_MS / 8) || 1) * DAY_MS;
  const start = new Date(from);
  if (hourly) start.setMinutes(0, 0, 0);
  else start.setHours(0, 0, 0, 0);
  const ticks: { at: number; label: string; key: string }[] = [];
  for (let at = start.getTime(); at <= now; at += step) {
    if (at < from) continue;
    const date = new Date(at);
    ticks.push({
      at: ((at - from) / span) * 100,
      label: hourly
        ? date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
        : date.toLocaleDateString(locale(), { day: "numeric", month: "short" }),
      key: String(at),
    });
  }
  return ticks;
}

export function PrTimeline() {
  const { request } = useStore();
  const [view, setView] = useState<GithubPrsView>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [, setTick] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const picked = useRef(false);

  const load = useCallback(
    async (refresh: boolean) => {
      setBusy(true);
      const ack = await request({ type: "github_prs", ...(refresh ? { refresh: true as const } : {}) });
      setBusy(false);
      if (!ack.ok || !ack.githubPrs) {
        setError(ack.error ?? t("The request failed."));
        return;
      }
      setError(undefined);
      const next = ack.githubPrs;
      setView(next);
      // On a wide page the first pull request that needs the owner (else the newest) opens beside the list.
      if (!picked.current) {
        picked.current = true;
        const first = next.pulls.find((pull) => pull.stage === "needs_you") ?? next.pulls[0];
        if (first && (root.current?.clientWidth ?? 0) >= AXIS_MIN_WIDTH) setSelected(keyOf(first));
      }
    },
    [request],
  );

  useEffect(() => {
    void load(false);
    const timer = setInterval(() => {
      if (!document.hidden) void load(false);
      setTick((n) => n + 1);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const now = Date.now();
  const { from, span } = axisRange(view, now);
  const axis = { from, span, now };
  const nowAt = ((now - from) / span) * 100;
  const ticks = axisTicks(from, span, now);
  const releases = new Map((view?.releases ?? []).map((release) => [release.version, release]));
  const releaseOf = (pull: MyPull) => (pull.release ? releases.get(pull.release) : undefined);
  const groups = GROUPS.map((group) => ({
    ...group,
    pulls: (view?.pulls ?? []).filter((pull) => pull.stage === group.stage),
  })).filter((group) => group.pulls.length > 0);
  const current = view?.pulls.find((pull) => keyOf(pull) === selected);
  const waiting = groups.find((group) => group.stage === "needs_you")?.pulls.length ?? 0;
  const detail = (pull: MyPull) =>
    view && (
      <Detail
        pull={pull}
        release={releaseOf(pull)}
        releaseRepo={view.releaseRepo}
        onClose={() => setSelected(undefined)}
      />
    );

  return (
    <div className="prt" ref={root}>
      <div className="prt-top">
        {waiting > 0 && (
          <span className="prt-chip wait strong">
            {plural(waiting, "{count} needs you", "{count} need you")}
          </span>
        )}
        {groups
          .filter((group) => group.stage !== "needs_you")
          .map((group) => (
            <span key={group.stage} className="prt-chip">
              {t(group.label)} <span className="num">{group.pulls.length}</span>
            </span>
          ))}
        <span className="prt-top-meta">
          {view && (
            <>
              {t("Vidar {version} here", { version: view.version })}
              {" · "}
              {t("read {time}", { time: timeAgo(view.at, now) })}
            </>
          )}
        </span>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={busy}
          onClick={() => void load(true)}
        >
          {busy ? t("Reading…") : t("Refresh")}
        </button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {view?.noGh && (
        <p className="prt-note">
          {t("Install GitHub's gh on this computer and sign in to see your pull requests.")}
        </p>
      )}
      {view?.failed && (
        <p className="prt-note">{t("Could not read: {repos}", { repos: view.failed.join(", ") })}</p>
      )}
      {view && !view.noGh && view.pulls.length === 0 && (
        <p className="muted empty-line">{t("No pull requests of yours in the last 14 days.")}</p>
      )}
      {groups.length > 0 && (
        <div className={`prt-body ${current ? "has-detail" : ""}`}>
          <div className="prt-board">
            <div className="prt-head" aria-hidden="true">
              <span />
              <div className="prt-days">
                {ticks
                  .filter((tick) => tick.label && nowAt - tick.at > 5)
                  .map((tick) => (
                    <span key={tick.key} className="prt-day" style={{ left: `${tick.at}%` }}>
                      {tick.label}
                    </span>
                  ))}
                <span className="prt-now-label" style={{ left: `${nowAt}%` }}>
                  {t("Now")}
                </span>
              </div>
            </div>
            <div className="prt-grid" aria-hidden="true">
              {ticks.map((tick) => (
                <span key={tick.key} className="prt-gridline" style={{ left: `${tick.at}%` }} />
              ))}
              <span className="prt-now" style={{ left: `${nowAt}%` }} />
            </div>
            {groups.map((group) => (
              <section key={group.stage} className={`prt-group ${group.stage}`}>
                <h2 className="prt-group-title">
                  {t(group.label)} <span className="num">{group.pulls.length}</span>
                </h2>
                {group.pulls.map((pull) => (
                  <div key={keyOf(pull)}>
                    <Row
                      pull={pull}
                      release={releaseOf(pull)}
                      selected={keyOf(pull) === selected}
                      axis={axis}
                      onSelect={() => setSelected(keyOf(pull) === selected ? undefined : keyOf(pull))}
                    />
                    {keyOf(pull) === selected && <div className="prt-inline">{detail(pull)}</div>}
                  </div>
                ))}
              </section>
            ))}
          </div>
          {current && <div className="prt-side">{detail(current)}</div>}
        </div>
      )}
    </div>
  );
}
