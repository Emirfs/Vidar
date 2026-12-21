/**
 * What the sidebar's Home summary lists (`SideHome.tsx`): one line per thing that needs the owner, the
 * loudest first. A notice is what Home's "Waiting for you" lane holds (a conversation's approvals and
 * questions as one line, goals in review, held talks, stopped bots, incidents, box faults, budgets, a
 * downloaded update) or an item of Health (errors before warnings). Agents at work and finished answers are
 * not notices: they never make the summary grow.
 */
import type { HealthItem, WorkspaceState } from "@vidar/protocol";
import { budgetScopeLabel } from "./budgetScope.ts";
import { faultTitle } from "./DeviceFaults.tsx";
import type { Waiting } from "./Home.tsx";
import { firstLine, whoOf } from "./homeWho.ts";
import { t } from "./i18n.tsx";

export interface SideNotice {
  key: string;
  /** `wait`: it waits for an answer; `error` and `warning`: Health's. */
  tone: "wait" | "error" | "warning";
  /** Who or what it is about. */
  who: string;
  /** What it wants, in a few words. */
  what: string;
}

/** How many notices the summary lists before "and N more". */
export const SIDE_NOTICES_SHOWN = 3;

function waitingNotice(item: Waiting, workspace: WorkspaceState): SideNotice {
  const wait = (key: string, who: string, what: string): SideNotice => ({ key, tone: "wait", who, what });
  switch (item.kind) {
    case "approval":
      return wait(
        `${item.source}:${item.item.id}`,
        whoOf(item, workspace).name,
        firstLine(item.approval.summary) || item.approval.tool,
      );
    case "question":
      return wait(
        `${item.source}:${item.item.id}`,
        whoOf(item, workspace).name,
        firstLine(item.question.question),
      );
    case "goal":
      return wait(`goal:${item.bot.id}`, item.bot.name, t("says its goal is reached"));
    case "talk":
      return wait(
        `talk:${item.thread.key}`,
        `@${item.thread.a.handle} · @${item.thread.b.handle}`,
        t("paused by Vidar"),
      );
    case "stuck":
      return wait(`stuck:${item.bot.id}`, item.bot.name, t("stopped after errors"));
    case "incident": {
      const device = workspace.devices.list.find((d) => d.id === item.incident.deviceId);
      return wait(`incident:${item.incident.id}`, device?.label ?? t("Incident"), item.incident.title);
    }
    case "fault": {
      const first = item.device.info?.faults?.[0];
      return wait(`fault:${item.device.id}`, item.device.label, first ? faultTitle(first) : t("has a fault"));
    }
    case "budget":
      return wait(
        `budget:${item.budget.budget.id}`,
        budgetScopeLabel(item.budget.budget, workspace),
        item.budget.state === "reached" ? t("today's budget is spent") : t("over 80% of today's budget"),
      );
    case "update":
      return wait("update", "Vidar", t("{version} is ready, restart to install", { version: item.version }));
  }
}

const healthNotice = (item: HealthItem): SideNotice => ({
  key: `health:${item.id}`,
  tone: item.severity,
  who: item.title,
  what: item.detail,
});

/** Every notice, in the order the summary lists them: what waits (a conversation once), then Health. */
export function sideNotices(
  workspace: WorkspaceState | undefined,
  waiting: readonly Waiting[],
): SideNotice[] {
  if (!workspace) return [];
  const notices: SideNotice[] = [];
  const seen = new Set<string>();
  for (const item of waiting) {
    const notice = waitingNotice(item, workspace);
    if (seen.has(notice.key)) continue;
    seen.add(notice.key);
    notices.push(notice);
  }
  const health = workspace.health;
  return [
    ...notices,
    ...health.filter((item) => item.severity === "error").map(healthNotice),
    ...health.filter((item) => item.severity !== "error").map(healthNotice),
  ];
}
