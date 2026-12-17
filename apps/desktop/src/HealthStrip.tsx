/**
 * Health on Home (`WorkspaceState.health`): what is broken right now, folded under one line ("2 problems")
 * so Home stays calm, and gone entirely while nothing is. Each item opens its schedule, account or
 * conversation; Dismiss hides it until its cause clears. Errors also badge Home on the rail (`App.tsx`).
 */
import type { HealthItem, HealthKind, WorkspaceState } from "@vidar/protocol";
import type { MouseEvent } from "react";
import { formatClock } from "./format.ts";
import { locale, msg, plural, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";

const KIND_LABEL: Record<HealthKind, string> = {
  schedule: msg("Schedule"),
  account: msg("Account"),
  failure: msg("Failed"),
};

/** How many items are errors: what the rail's Home badge counts in red. */
export function healthErrors(workspace: WorkspaceState | undefined): number {
  return workspace?.health.filter((item) => item.severity === "error").length ?? 0;
}

export function HealthStrip() {
  const { workspace, request } = useStore();
  const nav = useNav();
  const items = workspace?.health ?? [];
  if (items.length === 0) return null;

  const open = (item: HealthItem, event: MouseEvent) => {
    const ref = item.ref;
    if (!ref) return;
    switch (ref.kind) {
      case "schedule": {
        const view = workspace?.schedules.find((s) => s.schedule.id === ref.id);
        if (view) nav.editSchedule(view.schedule);
        else nav.open({ page: "schedules" }, event);
        return;
      }
      case "account":
        nav.open({ page: "accounts" }, event);
        return;
      case "run":
        nav.open({ page: "run", runId: ref.id }, event);
        return;
      case "chat":
        nav.open({ page: "chat", chatId: ref.id }, event);
        return;
    }
  };

  return (
    <details className="health-strip" data-severity={healthErrors(workspace) > 0 ? "error" : "warning"}>
      <summary>{plural(items.length, "{count} problem", "{count} problems")}</summary>
      <ul className="health-list">
        {items.map((item) => (
          <li key={item.id} className="health-item" data-severity={item.severity}>
            <span className="health-kind">{t(KIND_LABEL[item.kind])}</span>
            {item.ref ? (
              <button
                type="button"
                className="link-button health-title"
                onClick={(event) => open(item, event)}
              >
                {item.title}
              </button>
            ) : (
              <span className="health-title">{item.title}</span>
            )}
            <span className="health-detail" title={item.detail}>
              {item.detail}
            </span>
            <time
              className="health-at num"
              dateTime={item.at}
              title={new Date(item.at).toLocaleString(locale())}
            >
              {formatClock(item.at)}
            </time>
            <button
              type="button"
              className="button button-small button-secondary"
              onClick={() => void request({ type: "health_dismiss", itemId: item.id })}
            >
              {t("Dismiss")}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
