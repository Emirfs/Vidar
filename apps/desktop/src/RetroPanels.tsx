/**
 * The retro (ADR 0050) in the owner's app: a retro finding's card ("From your use": what went wrong in the
 * owner's own conversations, the fix the retro suggests, and the owner's decision), and the retro's panel in
 * the memory page's Info panel (waiting signals, the last retro, "Run the retro now" and the open findings).
 */
import type { RetroArea, RetroEvidence, RetroFindingView, RetroLayer } from "@vidar/protocol";
import { useState } from "react";
import { money } from "./Budgets.tsx";
import { locale, msg, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { FINDING_STATE_LABEL } from "./TesterPanels.tsx";
import { timeAgo, useAction } from "./ui.tsx";

const AREA_LABEL: Record<RetroArea, string> = {
  behavior: msg("The agent's behaviour"),
  tools: msg("Tools"),
  engine: msg("Engine"),
  ui: msg("The app"),
  speed: msg("Speed"),
  cost: msg("Cost"),
  other: msg("Other"),
};

const LAYER_LABEL: Record<RetroLayer, string> = {
  memory: msg("Memory card"),
  code: msg("Code change"),
};

/** Where a signal came from: a chat or a run opens; a Claude Code session is only named. */
function EvidenceSource({ evidence }: { evidence: RetroEvidence }) {
  const { workspace } = useStore();
  const { open } = useNav();
  const colon = evidence.ref.indexOf(":");
  const kind = evidence.ref.slice(0, colon);
  const id = evidence.ref.slice(colon + 1);
  if (kind === "chat") {
    const title = workspace?.chats.find((c) => c.id === id)?.title;
    return (
      <button
        type="button"
        className="link-button"
        onClick={(event) => open({ page: "chat", chatId: id }, event)}
      >
        {title ?? t("the chat")}
      </button>
    );
  }
  if (kind === "run") {
    const title = workspace?.runs.find((r) => r.id === id)?.title;
    return (
      <button
        type="button"
        className="link-button"
        onClick={(event) => open({ page: "run", runId: id }, event)}
      >
        {title ?? t("the run")}
      </button>
    );
  }
  return <span>{t("a Claude Code session")}</span>;
}

/** A retro finding's card: what went wrong in the owner's use, the suggested fix, and the owner's decision. */
export function RetroFindingPanel({ findingId }: { findingId: string }) {
  const { workspace, request } = useStore();
  const { open } = useNav();
  const [note, setNote] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const decide = useAction(
    (decision: "approve" | "reject" | "fixed") =>
      request({
        type: "retro_finding_decide",
        findingId,
        decision,
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    (ack) => {
      setNote("");
      setRejecting(false);
      // An approved code fix: its run opens beside the card.
      if (ack.createdId) open({ page: "run", runId: ack.createdId }, "right");
    },
  );
  const finding = workspace?.retroFindings?.find((f) => f.id === findingId);
  if (!finding) return null;
  const memory = finding.layer === "memory";
  return (
    <section className="panel finding-panel" aria-label={t("Retro finding")}>
      <div className="panel-head">
        <h2 className="panel-title">{t("From your use")}</h2>
        <span className="finding-state" data-state={finding.state}>
          {t(FINDING_STATE_LABEL[finding.state])}
        </span>
      </div>
      <dl className="details">
        <dt>{t("What went wrong")}</dt>
        <dd>{finding.what}</dd>
        <dt>{t("Expected")}</dt>
        <dd>{finding.expected}</dd>
        <dt>{t("About")}</dt>
        <dd>
          {t(AREA_LABEL[finding.area])} · {t(LAYER_LABEL[finding.layer])}
        </dd>
        <dt>{memory ? t("The card") : t("The change")}</dt>
        <dd className="retro-suggestion">{finding.suggestion}</dd>
        <dt>{t("Seen")}</dt>
        <dd title={new Date(finding.firstSeen).toLocaleString(locale())}>
          {finding.count > 1
            ? t("{count} times, last {time}", { count: finding.count, time: timeAgo(finding.lastSeen) })
            : timeAgo(finding.lastSeen)}
        </dd>
        {finding.evidence.length > 0 && (
          <>
            <dt>{t("In your words")}</dt>
            <dd>
              <ul className="retro-evidence">
                {finding.evidence.map((evidence) => (
                  <li key={`${evidence.ref}-${evidence.at}`}>
                    <q>{evidence.quote}</q>
                    <span className="muted retro-evidence-meta">
                      <EvidenceSource evidence={evidence} /> ·{" "}
                      <span title={new Date(evidence.at).toLocaleString(locale())}>
                        {timeAgo(evidence.at)}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {(finding.branch || finding.runId) && (
          <>
            <dt>{t("Fix")}</dt>
            <dd>
              {finding.branch && <span className="num">{finding.branch}</span>}
              {finding.pr && <span className="num"> · #{finding.pr}</span>}
              {finding.runId && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="link-button"
                    onClick={(event) => open({ page: "run", runId: finding.runId as string }, event)}
                  >
                    {t("Open its run")}
                  </button>
                </>
              )}
            </dd>
          </>
        )}
        {finding.memoryId && (
          <>
            <dt>{t("Fix")}</dt>
            <dd>
              {t("Written as a pinned memory card.")}{" "}
              <button
                type="button"
                className="link-button"
                onClick={(event) => open({ page: "memory" }, event)}
              >
                {t("Open memory")}
              </button>
            </dd>
          </>
        )}
        {finding.note && (
          <>
            <dt>{t("Note")}</dt>
            <dd>{finding.note}</dd>
          </>
        )}
      </dl>
      {finding.state === "open" && (
        <div className="finding-decide">
          {rejecting && (
            <label className="field">
              <span className="field-label">{t("Why it is not a problem (the retro learns this)")}</span>
              <input value={note} onChange={(event) => setNote(event.target.value)} />
            </label>
          )}
          <div className="row-actions">
            {rejecting ? (
              <>
                <button
                  type="button"
                  className="button button-primary"
                  disabled={decide.busy}
                  onClick={() => void decide.trigger("reject")}
                >
                  {t("Not a problem")}
                </button>
                <button type="button" className="button button-secondary" onClick={() => setRejecting(false)}>
                  {t("Cancel")}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="button button-primary"
                  disabled={decide.busy}
                  onClick={() => void decide.trigger("approve")}
                >
                  {memory
                    ? decide.busy
                      ? t("Adding to memory…")
                      : t("Add to memory")
                    : decide.busy
                      ? t("Starting the fix…")
                      : t("Approve the fix")}
                </button>
                <button type="button" className="button button-secondary" onClick={() => setRejecting(true)}>
                  {t("Not a problem…")}
                </button>
                <button
                  type="button"
                  className="button button-secondary"
                  disabled={decide.busy}
                  onClick={() => void decide.trigger("fixed")}
                >
                  {t("Fixed by hand")}
                </button>
              </>
            )}
          </div>
          {!rejecting && (
            <p className="field-hint">
              {memory
                ? t(
                    "Adding it writes the card above as a pinned memory card, which every session reads from then on. Undo it on the memory page.",
                  )
                : t(
                    "Approving starts Vidar's agent on a branch of its own; it opens a pull request, and Vidar merges it as its GitHub App once CI is green. The fix reaches you with the next release.",
                  )}{" "}
              {t(
                "Fixed it another way? Mark it fixed by hand: if it shows up in your conversations again, it opens again.",
              )}
            </p>
          )}
        </div>
      )}
      {decide.error && (
        <p className="inline-error" role="alert">
          {decide.error}
        </p>
      )}
    </section>
  );
}

function RetroRow({ finding }: { finding: RetroFindingView }) {
  const { open } = useNav();
  return (
    <li className="finding-row" data-state={finding.state}>
      <button
        type="button"
        className="finding-row-main"
        disabled={!finding.taskId}
        onClick={(event) => finding.taskId && open({ page: "task", taskId: finding.taskId }, event)}
      >
        <span className="finding-state">{t(FINDING_STATE_LABEL[finding.state])}</span>
        <span className="finding-title">{finding.title}</span>
        <span className="muted finding-meta">
          {t(LAYER_LABEL[finding.layer])}
          {finding.count > 1 ? ` · ${t("seen {count} times", { count: finding.count })}` : ""} ·{" "}
          {timeAgo(finding.lastSeen)}
        </span>
      </button>
    </li>
  );
}

/** The retro on the memory page (owner only): what waits, the last retro, running it now, its open findings. */
export function RetroPanel() {
  const { workspace, request } = useStore();
  const run = useAction(() => request({ type: "retro_run" }));
  const retro = workspace?.retro;
  if (!retro) return null;
  const findings = (workspace.retroFindings ?? []).filter(
    (f) => f.state !== "verified" && f.state !== "rejected",
  );
  return (
    <section className="retro-panel" aria-labelledby="retro-title">
      <h4 id="retro-title">{t("Retro")}</h4>
      <p className="field-hint">
        {t(
          "Once a week the retro groups what bothered you in your conversations into findings; you decide each one on its card.",
        )}
      </p>
      <dl className="notes-facts">
        <dt>{t("Waiting signals")}</dt>
        <dd>{retro.pending}</dd>
        {retro.last && (
          <>
            <dt>{t("Last retro")}</dt>
            <dd title={new Date(retro.last.at).toLocaleString(locale())}>{timeAgo(retro.last.at)}</dd>
            <dt>{t("Signals read")}</dt>
            <dd>{retro.last.signals}</dd>
            <dt>{t("New findings")}</dt>
            <dd>{retro.last.opened}</dd>
            <dt>{t("Seen again")}</dt>
            <dd>{retro.last.again}</dd>
            <dt>{t("Cost")}</dt>
            <dd>{money(retro.last.costUsd)}</dd>
          </>
        )}
      </dl>
      {retro.error && (
        <p className="inline-error" role="alert">
          {retro.error}
        </p>
      )}
      <div className="row-actions">
        <button
          type="button"
          className="button button-secondary"
          disabled={run.busy || retro.running || retro.pending === 0}
          title={retro.pending === 0 && !retro.running ? t("No signal waits") : undefined}
          onClick={() => void run.trigger()}
        >
          {retro.running ? t("The retro is running…") : t("Run the retro now")}
        </button>
      </div>
      {run.error && (
        <p className="inline-error" role="alert">
          {run.error}
        </p>
      )}
      {findings.length > 0 && (
        <ul className="finding-list" aria-label={t("Retro findings")}>
          {findings.map((finding) => (
            <RetroRow key={finding.id} finding={finding} />
          ))}
        </ul>
      )}
    </section>
  );
}
