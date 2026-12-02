import { isBusy, type RunSummary } from "@vidar/protocol";
import { plural, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { type Request, useStore } from "./store.tsx";
import {
  ENGINE_LABEL,
  formatCost,
  formatTokens,
  isTeam,
  needsYou,
  runPlace,
  ScopeFilter,
  STATUS_LABEL,
  StatusMark,
  timeAgo,
  useAction,
  userName,
  useScope,
} from "./ui.tsx";

/** Allow / Deny for one pending approval, answered in place; `answer` builds the run's or chat's request. */
export function ApprovalButtons({ answer }: { answer: (allow: boolean) => Request }) {
  const { request } = useStore();
  const send = useAction((allow: boolean) => request(answer(allow)));
  return (
    <div className="approval-actions">
      <button
        type="button"
        className="button button-primary button-small"
        disabled={send.busy}
        onClick={() => send.trigger(true)}
      >
        {t("Allow")}
      </button>
      <button
        type="button"
        className="button button-secondary button-small"
        disabled={send.busy}
        onClick={() => send.trigger(false)}
      >
        {t("Deny")}
      </button>
      {send.error && (
        <span className="inline-error" role="alert">
          {send.error}
        </span>
      )}
    </div>
  );
}

export function RunRow({ run }: { run: RunSummary }) {
  const { workspace } = useStore();
  const { open } = useNav();
  const approval = run.pendingApprovals[0];
  // Approvals are answered by whoever started the run; the owner may answer any.
  const mayAnswer = workspace?.team.me.role === "owner" || run.ownerUserId === workspace?.team.me.userId;
  return (
    <li className="run-row">
      <button
        type="button"
        className="run-row-main"
        onClick={(event) => open({ page: "run", runId: run.id }, event)}
      >
        <StatusMark status={run.status} />
        <span className="run-row-text">
          <span className="run-title">{run.title}</span>
          <span className="run-meta">
            <span title={run.cwd}>{runPlace(run, workspace)}</span> · {ENGINE_LABEL[run.engine]}
            {run.model ? ` · ${run.model}` : ""} ·{" "}
            {t("{count} tokens", {
              count: formatTokens(run.inputTokens - (run.cacheReadTokens ?? 0) + run.outputTokens),
            })}
            {run.cacheReadTokens
              ? ` ${t("(+{count} from the cache)", { count: formatTokens(run.cacheReadTokens) })}`
              : ""}{" "}
            · {formatCost(run)}
            {isTeam(workspace) ? ` · ${userName(run.ownerUserId, workspace)}` : ""}
          </span>
        </span>
        <span className="run-row-side">
          <span className="run-status-text" data-status={run.status}>
            {t(STATUS_LABEL[run.status])}
          </span>
          <span className="muted">{timeAgo(run.updatedAt)}</span>
        </span>
      </button>
      {approval && mayAnswer && (
        <div className="run-row-approval">
          <span className="approval-line">
            <strong>{approval.tool}</strong> <code>{approval.summary.split("\n", 1)[0]}</code>
          </span>
          <ApprovalButtons
            answer={(allow) => ({
              type: "run_answer",
              runId: run.id,
              approvalId: approval.approvalId,
              allow,
            })}
          />
        </div>
      )}
    </li>
  );
}

function Group({ title, runs, empty }: { title: string; runs: RunSummary[]; empty?: string }) {
  if (runs.length === 0 && !empty) return null;
  return (
    <section className="panel" aria-label={title}>
      <div className="panel-head">
        <h2 className="panel-title">{title}</h2>
        <span className="pill">{runs.length}</span>
      </div>
      {runs.length === 0 ? (
        <p className="muted empty-line">{empty}</p>
      ) : (
        <ul className="run-list">
          {runs.map((run) => (
            <RunRow key={run.id} run={run} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function RunsPage() {
  const { workspace } = useStore();
  const { newRun } = useNav();
  const [scope, setScope] = useScope("runs");
  const me = workspace?.team.me.userId;
  const runs = (workspace?.runs ?? []).filter(
    (r) => scope === "all" || !isTeam(workspace) || r.ownerUserId === me,
  );
  const waiting = runs.filter(needsYou);
  const working = runs.filter((r) => isBusy(r.status) && !needsYou(r));
  // Runs never end: every run at rest takes the next message.
  const recent = runs.filter((r) => !isBusy(r.status));

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Runs")}</h1>
          <p className="title-line">
            {waiting.length > 0
              ? plural(
                  waiting.length,
                  "{count} run waiting for you, {working} working.",
                  "{count} runs waiting for you, {working} working.",
                  { working: working.length },
                )
              : working.length > 0
                ? t("{count} working, nothing waiting for you.", { count: working.length })
                : t("No agent is working.")}
          </p>
        </div>
        <div className="title-actions">
          <ScopeFilter workspace={workspace} scope={scope} onChange={setScope} />
          {workspace?.team.me.role !== "viewer" && (
            <button type="button" className="button button-primary" onClick={() => newRun()}>
              {t("New run")}
              <kbd className="kbd-on-primary">Ctrl N</kbd>
            </button>
          )}
        </div>
      </div>
      <Group title={t("Waiting for you")} runs={waiting} empty={t("No run is waiting for you.")} />
      <Group title={t("Working")} runs={working} />
      <Group title={t("Recent")} runs={recent} />
    </div>
  );
}
