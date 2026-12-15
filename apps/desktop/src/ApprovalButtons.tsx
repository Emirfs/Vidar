import { t } from "./i18n.tsx";
import { type Request, useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

/**
 * Allow / Deny for one pending approval, answered in place; `answer` builds the run's or chat's request.
 * `labels` names the two buttons after what they do (Send / Deny for a Jira comment draft).
 */
export function ApprovalButtons({
  answer,
  labels,
}: {
  answer: (allow: boolean) => Request;
  labels?: { allow: string; deny: string };
}) {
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
        {labels?.allow ?? t("Allow")}
      </button>
      <button
        type="button"
        className="button button-secondary button-small"
        disabled={send.busy}
        onClick={() => send.trigger(false)}
      >
        {labels?.deny ?? t("Deny")}
      </button>
      {send.error && (
        <span className="inline-error" role="alert">
          {send.error}
        </span>
      )}
    </div>
  );
}
