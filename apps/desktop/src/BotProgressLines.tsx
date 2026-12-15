/**
 * What a bot does now and how far it is (`botProgress`, ADR 0037), as lines with a plan bar: the agents panel
 * shows them for each bot it follows.
 */
import type { BotProgress } from "./botWork.ts";
import { t } from "./i18n.tsx";

function ProgressBar({ share }: { share: number }) {
  return (
    <div
      className="bot-work-bar"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share * 100)}
      aria-label={t("Plan done")}
    >
      <span style={{ width: `${Math.round(share * 100)}%` }} />
    </div>
  );
}

/** What the bot does and how far it is: the shared lines of the board and the agents panel. */
export function BotProgressLines({
  progress,
  compact = false,
}: {
  progress: BotProgress;
  compact?: boolean;
}) {
  return (
    <div className="bot-work-progress" data-tone={progress.tone}>
      <p className="bot-work-line">
        {progress.line}
        {progress.eta ? <span className="bot-work-eta"> · {progress.eta}</span> : null}
      </p>
      {progress.share !== undefined && <ProgressBar share={progress.share} />}
      {progress.step && <p className="bot-work-step">{progress.step}</p>}
      {progress.doing && !compact && (
        <p className="bot-work-doing">
          <span className="muted">{t("Now:")}</span> <code>{progress.doing}</code>
        </p>
      )}
      {progress.problem && (
        <p className="bot-work-problem">{progress.problem.slice(0, compact ? 160 : 400)}</p>
      )}
    </div>
  );
}
