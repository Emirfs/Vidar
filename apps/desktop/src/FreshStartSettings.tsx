/**
 * Start fresh (owner only, ADR 0049): how many chats there are and how many are not in memory yet; distil
 * everything into memory under a cost cap, with a live bar (`fresh_start` events); then clear the chats
 * after a confirm that names what goes and what stays, keeping the bots ticked (a box's bot stays with its
 * box). The service backs the database up before it deletes anything and says where. Styled in
 * `styles/fresh-start.css`.
 */
import {
  FRESH_START_CAP_USD,
  type FreshStartClearReport,
  type FreshStartCounts,
  type FreshStartProgress,
} from "@vidar/protocol";
import { useCallback, useEffect, useState } from "react";
import { locale, plural, t } from "./i18n.tsx";
import { type Ack, useFreshStart, useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

const usd = (value: number) =>
  value.toLocaleString(locale(), { style: "currency", currency: "USD", minimumFractionDigits: 2 });

/** How distilling everything ended, in a few words. */
function ending(progress: FreshStartProgress): string | undefined {
  switch (progress.state) {
    case "finished":
      return progress.skipped > 0
        ? t("Done, but the model gave nothing readable for {count}: run it again for them.", {
            count: progress.skipped,
          })
        : t("Done: everything is in memory.");
    case "capped":
      return t("Stopped at the {cap} cap.", { cap: usd(progress.capUsd) });
    case "stopped":
      return t("Stopped.");
    case "failed":
      return progress.error ?? t("The request failed.");
    default:
      return undefined;
  }
}

export function FreshStartSettings() {
  const { workspace, request } = useStore();
  const live = useFreshStart();
  const [counts, setCounts] = useState<FreshStartCounts>();
  const [last, setLast] = useState<FreshStartProgress>();
  const [cap, setCap] = useState(String(FRESH_START_CAP_USD));
  const [keep, setKeep] = useState<ReadonlySet<string>>();
  const [plan, setPlan] = useState<FreshStartClearReport>();
  const [cleared, setCleared] = useState<FreshStartClearReport>();
  const progress = live ?? last;
  const running = progress?.state === "running";
  const bots = workspace?.bots ?? [];
  // Box bots are ticked to stay; the rest the owner ticks.
  const kept = keep ?? new Set(bots.filter((bot) => bot.deviceId).map((bot) => bot.id));

  const count = useAction(
    useCallback(() => request({ type: "fresh_start_counts" }), [request]),
    useCallback((ack: Ack) => {
      setCounts(ack.freshStartCounts);
      setLast(ack.freshStart);
    }, []),
  );
  const distill = useAction(() => request({ type: "fresh_start_distill", capUsd: Number(cap) }));
  const stop = useAction(() => request({ type: "fresh_start_stop" }));
  const preview = useAction(
    () => request({ type: "fresh_start_clear", keepBotIds: [...kept], dryRun: true }),
    (ack) => setPlan(ack.freshStartClear),
  );
  const clear = useAction(
    () => request({ type: "fresh_start_clear", keepBotIds: [...kept], dryRun: false }),
    (ack) => {
      setPlan(undefined);
      setCleared(ack.freshStartClear);
    },
  );

  const { trigger: recount } = count;
  // Counted when the panel opens, and again once distilling or clearing ends.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the end of a run and a clear are the triggers.
  useEffect(() => {
    if (!running) void recount();
  }, [running, cleared, recount]);

  const capValue = Number(cap);
  const capOk = Number.isFinite(capValue) && capValue > 0 && capValue <= 1_000;
  const left = counts ? counts.notInMemory + counts.runs + counts.lessons : 0;
  const share = progress && progress.total > 0 ? progress.done / progress.total : running ? 0 : 1;

  return (
    <section className="panel fresh-start" aria-labelledby="fresh-start-title">
      <h2 className="panel-title" id="fresh-start-title">
        {t("Start fresh")}
      </h2>
      <p className="field-hint">
        {t("Everything your chats hold goes into memory first; then the chats are cleared, after a backup.")}
      </p>

      <p className="fresh-start-counts" aria-live="polite">
        {counts ? (
          <>
            <strong>{plural(counts.chats, "{count} chat", "{count} chats")}</strong>
            {counts.sessions > 0 && (
              <span className="muted">
                {plural(counts.sessions, "{count} from Claude Code", "{count} from Claude Code")}
              </span>
            )}
            <span data-tone={counts.notInMemory > 0 ? "attention" : "done"}>
              {counts.notInMemory > 0
                ? plural(counts.notInMemory, "{count} not in memory yet", "{count} not in memory yet")
                : t("All in memory")}
            </span>
            {counts.runs > 0 && <span>{plural(counts.runs, "{count} run", "{count} runs")}</span>}
            {counts.lessons > 0 && (
              <span>{plural(counts.lessons, "{count} bot lesson", "{count} bot lessons")}</span>
            )}
          </>
        ) : (
          <span className="muted">{t("Counting…")}</span>
        )}
      </p>

      <div className="fresh-start-step">
        <h3>{t("1. Put into memory")}</h3>
        <div className="fresh-start-row">
          <label className="fresh-start-cap">
            <span className="field-label">{t("Spend at most (USD)")}</span>
            <input
              type="number"
              min={1}
              max={1000}
              step={1}
              value={cap}
              disabled={running}
              onChange={(event) => setCap(event.target.value)}
            />
          </label>
          {running ? (
            <button
              type="button"
              className="button button-secondary"
              disabled={stop.busy}
              onClick={() => void stop.trigger()}
            >
              {t("Stop")}
            </button>
          ) : (
            <button
              type="button"
              className="button"
              disabled={!capOk || distill.busy || left === 0}
              onClick={() => void distill.trigger()}
            >
              {t("Put into memory")}
            </button>
          )}
        </div>
        {progress && (
          <div className="fresh-start-progress" data-state={progress.state}>
            <div
              className="fresh-start-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
            >
              <span style={{ width: `${Math.round(share * 100)}%` }} />
            </div>
            <p className="fresh-start-line">
              <span>{t("{done} of {total}", { done: progress.done, total: progress.total })}</span>
              <span>
                {t("{spent} of {cap}", { spent: usd(progress.spentUsd), cap: usd(progress.capUsd) })}
              </span>
              <span>{plural(progress.cards, "{count} card", "{count} cards")}</span>
            </p>
            {running ? (
              progress.title && <p className="fresh-start-title muted">{progress.title}</p>
            ) : (
              <p className="fresh-start-title">{ending(progress)}</p>
            )}
          </div>
        )}
        {(distill.error ?? stop.error) && (
          <p className="inline-error" role="alert">
            {distill.error ?? stop.error}
          </p>
        )}
      </div>

      <div className="fresh-start-step">
        <h3>{t("2. Clear the chats")}</h3>
        {counts && counts.notInMemory > 0 && (
          <p className="fresh-start-warning">
            {plural(
              counts.notInMemory,
              "{count} chat is not in memory yet: what it holds is lost, but stays in the backup.",
              "{count} chats are not in memory yet: what they hold is lost, but stays in the backup.",
            )}
          </p>
        )}
        {bots.length > 0 && (
          <fieldset className="field fresh-start-bots" disabled={running || clear.busy}>
            <legend className="field-label">{t("Bots to keep")}</legend>
            {bots.map((bot) => (
              <label key={bot.id} className="check">
                <input
                  type="checkbox"
                  checked={bot.deviceId !== undefined || kept.has(bot.id)}
                  disabled={bot.deviceId !== undefined}
                  onChange={(event) => {
                    const next = new Set(kept);
                    if (event.target.checked) next.add(bot.id);
                    else next.delete(bot.id);
                    setKeep(next);
                    setPlan(undefined);
                  }}
                />
                {bot.name}
                {bot.deviceId !== undefined && <span className="muted">{t("stays with its box")}</span>}
              </label>
            ))}
          </fieldset>
        )}
        {plan ? (
          <div className="fresh-start-confirm" role="alertdialog" aria-labelledby="fresh-start-confirm-title">
            <p id="fresh-start-confirm-title">
              <strong>{t("Goes:")}</strong> {plural(plan.chatsDeleted, "{count} chat", "{count} chats")}
              {plan.sessionsDeleted > 0 &&
                ` (${plural(plan.sessionsDeleted, "{count} from Claude Code", "{count} from Claude Code")})`}
              {plan.botsDeleted.length > 0 && ` · ${plan.botsDeleted.join(", ")}`}
            </p>
            <p>
              <strong>{t("Stays:")}</strong> {plural(plan.chatsKept, "{count} chat", "{count} chats")}
              {plan.pinnedKept > 0 && ` (${plural(plan.pinnedKept, "{count} pinned", "{count} pinned")})`}
              {plan.botsKept.length > 0 && ` · ${plan.botsKept.join(", ")}`}
              {" · "}
              {t("memory, notes, usage, designs, devices, mail and Jira")}
            </p>
            <div className="row-actions">
              <button
                type="button"
                className="button button-danger"
                disabled={clear.busy}
                onClick={() => void clear.trigger()}
              >
                {clear.busy ? t("Backing up and clearing…") : t("Back up and clear")}
              </button>
              <button
                type="button"
                className="button button-secondary"
                disabled={clear.busy}
                onClick={() => setPlan(undefined)}
              >
                {t("Cancel")}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="button button-secondary"
            disabled={running || preview.busy || !counts || counts.chats === 0}
            onClick={() => {
              setCleared(undefined);
              void preview.trigger();
            }}
          >
            {t("Clear the chats…")}
          </button>
        )}
        {cleared && (
          <div className="fresh-start-done" role="status">
            <p>
              {t("Cleared: {chats}, {bots}.", {
                chats: plural(cleared.chatsDeleted, "{count} chat", "{count} chats"),
                bots: plural(cleared.botsDeleted.length, "{count} bot", "{count} bots"),
              })}
            </p>
            <p>
              {t("Backup:")} <code>{cleared.backupPath}</code>
            </p>
          </div>
        )}
        {(preview.error ?? clear.error) && (
          <p className="inline-error" role="alert">
            {preview.error ?? clear.error}
          </p>
        )}
      </div>
    </section>
  );
}
