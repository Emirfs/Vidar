import {
  type EngineId,
  FINAL_STATUSES,
  type RunStatus,
  type RunSummary,
  type TaskPriority,
  type TaskStatus,
  type WorkspaceState,
} from "@cockpit/protocol";
import { useCallback, useEffect, useState } from "react";
import type { Ack } from "./store.tsx";

export const ENGINE_LABEL: Record<EngineId, string> = {
  cockpit: "cockpit",
  claude: "Claude Code",
  omp: "omp",
};

export const STATUS_LABEL: Record<RunStatus, string> = {
  starting: "Starting",
  working: "Working",
  waiting: "Needs approval",
  idle: "Your turn",
  done: "Done",
  failed: "Failed",
  cancelled: "Stopped",
  interrupted: "Interrupted",
};

/** The board's columns, left to right. */
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In progress",
  review: "Review",
  done: "Done",
};

export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  urgent: "Urgent",
  high: "High",
  normal: "Normal",
  low: "Low",
};

/** A run needs the user when it is blocked on an approval or has finished its turn. */
export const needsYou = (run: RunSummary) => run.status === "waiting" || run.status === "idle";
export const isLive = (run: RunSummary) => !FINAL_STATUSES.includes(run.status);

export function StatusMark({ status }: { status: RunStatus }) {
  return <span className="status-mark" data-status={status} aria-hidden="true" />;
}

export function StatusPill({ status }: { status: RunStatus }) {
  return (
    <span className="pill status-pill" data-status={status}>
      <StatusMark status={status} />
      {STATUS_LABEL[status]}
    </span>
  );
}

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function formatTokens(count: number): string {
  if (count < 1_000) return String(count);
  if (count < 1_000_000) return `${(count / 1_000).toFixed(count < 10_000 ? 1 : 0)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

export function formatCost(run: Pick<RunSummary, "costUsd" | "costIsEstimate">): string {
  if (run.costUsd === 0) return "$0";
  const value = run.costUsd < 0.01 ? "<$0.01" : `$${run.costUsd.toFixed(2)}`;
  return run.costIsEstimate ? `≈${value}` : value;
}

/** A folder as people say it: `~` for the home folder and what is under it, the full path elsewhere. */
export function folderLabel(path: string, homeDir: string | undefined): string {
  if (!homeDir) return path;
  // The service's home folder tells which file system it is: Windows paths ignore case.
  const windows = /^[a-z]:[\\/]/i.test(homeDir);
  const same = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (same(path, homeDir)) return "~";
  const below = /^[\\/]/.test(path.charAt(homeDir.length));
  return below && same(path.slice(0, homeDir.length), homeDir) ? `~${path.slice(homeDir.length)}` : path;
}

/** Where a run works: its project's name when its folder belongs to one, else the folder itself. */
export function runPlace(run: RunSummary, workspace: WorkspaceState | undefined): string {
  const project = workspace?.projects.find((p) => p.id === run.projectId);
  return project?.name ?? folderLabel(run.cwd, workspace?.homeDir);
}

/**
 * Wraps a service request for a button: tracks the in-flight state and the error to show next to it.
 * `onOk` runs with the ack when the service accepted the request.
 */
export function useAction<Args extends unknown[]>(
  run: (...args: Args) => Promise<Ack>,
  onOk?: (ack: Ack) => void,
): { busy: boolean; error?: string; trigger: (...args: Args) => Promise<void>; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const trigger = useCallback(
    async (...args: Args) => {
      setBusy(true);
      setError(undefined);
      const ack = await run(...args);
      setBusy(false);
      if (ack.ok) onOk?.(ack);
      else setError(ack.error ?? "The request failed.");
    },
    [run, onOk],
  );
  return { busy, error, trigger, clear: () => setError(undefined) };
}

/** Re-renders every `ms` so durations computed from timestamps stay current without asking the service. */
export function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}
