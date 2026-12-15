import type {
  ChatSummary,
  EngineId,
  RunStatus,
  RunSummary,
  TaskPriority,
  TaskStatus,
  WorkspaceState,
} from "@vidar/protocol";
import { useCallback, useEffect, useId, useState } from "react";
import { locale, msg, t } from "./i18n.tsx";
import type { Ack, Request } from "./store.tsx";

export const ENGINE_LABEL: Record<EngineId, string> = {
  vidar: "Vidar",
  claude: "Claude Code",
  omp: "omp",
};

/**
 * A run never ends (ADR 0018): every status at rest takes the next message, so none of them reads as
 * finished. `done` only comes from runs of before that and means the same as `idle`.
 */
export const STATUS_LABEL: Record<RunStatus, string> = {
  starting: msg("Starting"),
  working: msg("Working"),
  waiting: msg("Needs you"),
  idle: msg("Ready"),
  done: msg("Ready"),
  failed: msg("Failed"),
  cancelled: msg("Stopped"),
  interrupted: msg("Paused"),
};

/** The board's columns, left to right. */
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: msg("Backlog"),
  todo: msg("Todo"),
  in_progress: msg("In progress"),
  review: msg("Review"),
  done: msg("Done"),
};

export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  urgent: msg("Urgent"),
  high: msg("High"),
  normal: msg("Normal"),
  low: msg("Low"),
};

/**
 * A run needs the user while it is blocked on an approval or a question. A run whose turn is over is not
 * news by itself: runs never end, so it takes the next message whenever the user comes back.
 */
export const needsYou = (run: RunSummary) => run.status === "waiting";

export function StatusMark({ status }: { status: RunStatus }) {
  return <span className="status-mark" data-status={status} aria-hidden="true" />;
}

/** The characters of the working wave (ADR 0043): each rises and brightens in turn. */
const WAVE = [".", ":", "-", "=", "+", "*"];

/** The one sign that an agent works now, beside a short label ("Working… 31 s"). */
export function WorkingWave() {
  return (
    <span className="working-wave" aria-hidden="true">
      {WAVE.map((char, i) => (
        <span key={char} style={{ animationDelay: `${i * 0.12}s` }}>
          {char}
        </span>
      ))}
    </span>
  );
}

export function StatusPill({ status }: { status: RunStatus }) {
  return (
    <span className="pill status-pill" data-status={status}>
      <StatusMark status={status} />
      {t(STATUS_LABEL[status])}
    </span>
  );
}

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 45) return t("just now");
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("{minutes} min ago", { minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("{hours} h ago", { hours });
  return new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "short" });
}

export function formatTokens(count: number): string {
  if (count < 1_000) return String(count);
  if (count < 1_000_000) return `${(count / 1_000).toFixed(count < 10_000 ? 1 : 0)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/**
 * Tokens a run or chat spent: what it sent new plus what it wrote. Cache reads are left out: every call reads
 * the whole cached prefix again, so counting them adds the context once per step.
 */
export function newTokens(
  run: Pick<RunSummary, "inputTokens" | "outputTokens"> & { cacheReadTokens?: number },
): number {
  return Math.max(0, run.inputTokens - (run.cacheReadTokens ?? 0)) + run.outputTokens;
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

/**
 * Where a run works: its project's name when its folder belongs to one, else the folder itself, prefixed
 * with the machine when it runs on a second PC.
 */
export function runPlace(run: RunSummary, workspace: WorkspaceState | undefined): string {
  if (run.machineId !== undefined) {
    const machine = workspace?.machines.list.find((m) => m.id === run.machineId);
    return `${machineName(run.machineId, workspace)}: ${folderLabel(run.cwd, machine?.info?.homeDir)}`;
  }
  const project = workspace?.projects.find((p) => p.id === run.projectId);
  return project?.name ?? folderLabel(run.cwd, workspace?.homeDir);
}

/**
 * A folder by its short name, for a pane's header: the project it belongs to when one holds it, else its
 * last part. A git worktree of a project (`.claude/worktrees/<name>`) adds the worktree's name.
 */
export function projectName(path: string, workspace: WorkspaceState | undefined): string {
  const windows = /^[a-z]:[\\/]/i.test(path);
  const norm = (p: string) => {
    const slashed = p.replace(/\\/g, "/").replace(/\/+$/, "");
    return windows ? slashed.toLowerCase() : slashed;
  };
  const folder = norm(path);
  const worktree = /^(.*)\/\.claude\/worktrees\/([^/]+)/.exec(path.replace(/\\/g, "/"));
  const root = worktree ? norm(worktree[1] ?? "") : folder;
  const project = workspace?.projects
    .filter((p) => root === norm(p.path) || root.startsWith(`${norm(p.path)}/`))
    .sort((a, b) => b.path.length - a.path.length)[0];
  const base =
    project?.name ??
    (worktree?.[1] ?? path)
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) ??
    path;
  return worktree ? `${base} · ${worktree[2]}` : base || path;
}

/** A joined worker's name; runs and tasks without a machine are on this computer. */
export function machineName(machineId: string | undefined, workspace: WorkspaceState | undefined): string {
  if (machineId === undefined) return t("This computer");
  return workspace?.machines.list.find((m) => m.id === machineId)?.name ?? t("Second PC");
}

export function userName(userId: string | undefined, workspace: WorkspaceState | undefined): string {
  if (userId === undefined) return t("Nobody");
  if (userId === workspace?.team.me.userId) return t("You");
  return workspace?.team.users.find((u) => u.id === userId)?.name ?? t("Removed person");
}

/** More than one person uses this Vidar: owners and assignees are worth showing. */
export const isTeam = (workspace: WorkspaceState | undefined) => (workspace?.team.users.length ?? 0) > 1;

/** A chat or an agent run: what the conversation list shows side by side. */
export type Session = { kind: "chat"; item: ChatSummary } | { kind: "run"; item: RunSummary };

/** The forward toggle's name, in its tooltip: the same words in the header, menus and Ctrl+K. */
export const FORWARD_LABEL = msg("Send to Telegram/WhatsApp");

/**
 * A Telegram or WhatsApp chat is paired, so forwarding a conversation changes something. Gateway owners
 * are shown to the computer's owner only, which suits: gateways hear only the owner's conversations.
 */
export const gatewayPaired = (workspace: WorkspaceState | undefined) =>
  Boolean(workspace?.telegram.owner || workspace?.whatsapp.owner || workspace?.whatsapp.selfChat);

/** Turns sending a chat's or run's answers to the paired gateways on when it is off, and off when on. */
export function toggleForward({ kind, item }: Session): Request {
  return kind === "chat"
    ? { type: "chat_forward", chatId: item.id, forward: !item.forward }
    : { type: "run_forward", runId: item.id, forward: !item.forward };
}

/**
 * The machine a run or task works on: this computer or a joined worker. Only the owner picks one, and only
 * once a second PC has joined; otherwise nothing is shown.
 */
export function MachinePicker({
  workspace,
  value,
  onChange,
}: {
  workspace: WorkspaceState | undefined;
  value: string;
  onChange: (machineId: string) => void;
}) {
  const machines = workspace?.machines.list ?? [];
  if (workspace?.team.me.role !== "owner" || machines.length === 0) return null;
  return (
    <label className="field">
      <span className="field-label">{t("Machine")}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{t("This computer")}</option>
        {machines.map((m) => (
          <option key={m.id} value={m.id} disabled={!m.online}>
            {m.name}
            {m.online ? "" : t(" (offline)")}
          </option>
        ))}
      </select>
    </label>
  );
}

/** "Mine" or "everyone", remembered per list in this window. */
export type Scope = "mine" | "all";

export function useScope(key: string): [Scope, (scope: Scope) => void] {
  const storageKey = `vidar.scope.${key}`;
  const [scope, setScope] = useState<Scope>(() =>
    localStorage.getItem(storageKey) === "mine" ? "mine" : "all",
  );
  const set = useCallback(
    (next: Scope) => {
      localStorage.setItem(storageKey, next);
      setScope(next);
    },
    [storageKey],
  );
  return [scope, set];
}

/** The mine / everyone switch above a list; shown only when more than one person uses Vidar. */
export function ScopeFilter({
  workspace,
  scope,
  onChange,
}: {
  workspace: WorkspaceState | undefined;
  scope: Scope;
  onChange: (scope: Scope) => void;
}) {
  const name = useId();
  if (!isTeam(workspace)) return null;
  return (
    <div className="segmented scope-filter" role="radiogroup" aria-label={t("Whose")}>
      {(
        [
          ["mine", msg("Mine")],
          ["all", msg("Everyone")],
        ] as const
      ).map(([value, text]) => (
        <label key={value} className="segment">
          {/* One name per filter: a radio group takes one Tab stop and moves with the arrow keys. */}
          <input type="radio" name={name} checked={scope === value} onChange={() => onChange(value)} />
          {t(text)}
        </label>
      ))}
    </div>
  );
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
      else setError(ack.error ?? t("The request failed."));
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

/** "0:42", "12:05", "1:02:09": a turn's time so far, ticking. */
export function stopwatch(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(seconds % 60)}` : `${m}:${pad(seconds % 60)}`;
}

/** A narrow window, or a phone held sideways (short and touch); the stylesheet's narrow rules ask the same. */
const NARROW_QUERY = "(max-width: 860px), (pointer: coarse) and (max-height: 600px)";

/** Whether the window is narrow (`NARROW_QUERY`), kept live. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const list = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(list.matches);
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

/** How long an agent's turn has gone on since `since`, ticking every second. */
export function Elapsed({ since }: { since: string }) {
  const now = useNow(1000);
  return <span className="num">{stopwatch(now - Date.parse(since))}</span>;
}
