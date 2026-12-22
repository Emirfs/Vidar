/**
 * Schedules: timers that start a run, write to a chat, or create a task and start it at set times. Each row
 * shows when it fires next, what it does, its last fires with their results, and the switch, Run now, Edit
 * and Remove.
 */
import type { ScheduleFire, ScheduleView, WorkspaceState } from "@vidar/protocol";
import { locale, msg, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { ENGINE_LABEL, folderLabel, timeAgo, useAction, useNow } from "./ui.tsx";

/** "Today 09:00", "Tomorrow 09:00", "Fri 09:00", "12 Dec 09:00". */
export function fireTime(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(new Date(now))) / 86_400_000);
  if (days === 0) return t("Today {time}", { time });
  if (days === 1) return t("Tomorrow {time}", { time });
  if (days > 1 && days < 7) return `${at.toLocaleDateString(locale(), { weekday: "short" })} ${time}`;
  return `${at.toLocaleDateString(locale(), { day: "numeric", month: "short" })} ${time}`;
}

function targetLine(view: ScheduleView, workspace: WorkspaceState | undefined): string {
  const { target } = view.schedule;
  const home = workspace?.homeDir;
  if (target.kind === "run") {
    const model = target.model ? ` · ${target.model}` : "";
    return `${t("Run")} · ${t(ENGINE_LABEL[target.engine])} · ${folderLabel(target.cwd ?? home ?? "~", home)}${model}`;
  }
  if (target.kind === "task") {
    const model = target.model ? ` · ${target.model}` : "";
    return `${t("Task")} · ${t(ENGINE_LABEL[target.engine])} · ${folderLabel(target.cwd ?? home ?? "~", home)}${model}`;
  }
  if (target.chatId) {
    const chat = workspace?.chats.find((c) => c.id === target.chatId);
    return t("Chat · {title}", { title: chat?.title ?? t("deleted chat") });
  }
  return `${t("New chat each time")} · ${target.model ?? ""}`;
}

const TRIGGER_LABEL: Record<ScheduleFire["trigger"], string> = {
  timer: msg("On time"),
  missed: msg("Late (service was off)"),
  manual: msg("Run now"),
};

function FireRow({ fire }: { fire: ScheduleFire }) {
  const { open } = useNav();
  const target = fire.taskId
    ? { page: "task" as const, taskId: fire.taskId }
    : fire.runId
      ? { page: "run" as const, runId: fire.runId }
      : fire.chatId
        ? { page: "chat" as const, chatId: fire.chatId }
        : undefined;
  return (
    <li className="fire-row" data-status={fire.status}>
      <span className="fire-when" title={new Date(fire.at).toLocaleString(locale())}>
        {timeAgo(fire.at)}
      </span>
      <span className="muted">{t(TRIGGER_LABEL[fire.trigger])}</span>
      <span className="fire-status">
        {fire.status === "started"
          ? t("Working")
          : fire.status === "ok"
            ? t("Done")
            : fire.status === "held"
              ? t("Held")
              : t("Failed")}
      </span>
      <span className="fire-detail" title={fire.detail}>
        {fire.detail ?? ""}
      </span>
      {target && (
        <button type="button" className="link-button" onClick={(event) => open(target, event)}>
          {t("Open")}
        </button>
      )}
    </li>
  );
}

function ScheduleRow({ view, now }: { view: ScheduleView; now: number }) {
  const { workspace, request } = useStore();
  const { editSchedule, open } = useNav();
  const { schedule } = view;
  const toggle = useAction(() =>
    request({ type: "schedule_set", schedule: { ...schedule, enabled: !schedule.enabled } }),
  );
  const runNow = useAction(
    () => request({ type: "schedule_run_now", scheduleId: schedule.id }),
    (ack) => {
      if (!ack.createdId) return;
      if (schedule.target.kind === "run" || schedule.target.kind === "task")
        open({ page: "run", runId: ack.createdId }, "right");
      else open({ page: "chat", chatId: ack.createdId }, "right");
    },
  );
  const remove = useAction(() => request({ type: "schedule_remove", scheduleId: schedule.id }));
  const error = toggle.error ?? runNow.error ?? remove.error;
  return (
    <li className="schedule-row" data-enabled={schedule.enabled}>
      <label className="switch" title={schedule.enabled ? t("Turn off") : t("Turn on")}>
        <input
          type="checkbox"
          checked={schedule.enabled}
          disabled={toggle.busy}
          aria-label={t("{name} on", { name: schedule.name })}
          onChange={() => void toggle.trigger()}
        />
      </label>
      <div className="schedule-main">
        <strong className="schedule-name">{schedule.name}</strong>
        <span className="muted">
          {view.description} · {targetLine(view, workspace)}
        </span>
        <span className="schedule-prompt">
          {schedule.target.kind === "task" ? schedule.target.title : schedule.target.prompt}
        </span>
        {schedule.check && (
          <span className="muted">
            {view.quietAt
              ? t("Its check found nothing new at {time}.", {
                  time: new Date(view.quietAt).toLocaleTimeString(locale()),
                })
              : t("Starts only when its check prints something new.")}
          </span>
        )}
      </div>
      <span className="schedule-next num">
        {schedule.enabled && view.nextFireAt ? fireTime(view.nextFireAt, now) : t("Off")}
      </span>
      <div className="row-actions">
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={runNow.busy}
          onClick={() => void runNow.trigger()}
        >
          {t("Run now")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => editSchedule(schedule)}
        >
          {t("Edit")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={remove.busy}
          onClick={() => void remove.trigger()}
        >
          {t("Remove")}
        </button>
      </div>
      {error && (
        <span className="inline-error schedule-error" role="alert">
          {error}
        </span>
      )}
      {view.fires.length > 0 && (
        <ul className="fire-list" aria-label={t("Last fires of {name}", { name: schedule.name })}>
          {view.fires.map((fire) => (
            <FireRow key={fire.id} fire={fire} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function SchedulesPage() {
  const { workspace } = useStore();
  const { editSchedule, go } = useNav();
  const now = useNow(30_000);
  const schedules = workspace?.schedules ?? [];
  const next = schedules
    .filter((s) => s.schedule.enabled && s.nextFireAt)
    .sort((a, b) => (a.nextFireAt ?? "").localeCompare(b.nextFireAt ?? ""))[0];
  const telegram = workspace?.telegram;

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Schedules")}</h1>
          {schedules.length > 0 && (
            <p className="title-line">
              {next?.nextFireAt
                ? t("Next: {name}, {when}.", {
                    name: next.schedule.name,
                    when: fireTime(next.nextFireAt, now).toLocaleLowerCase(locale()),
                  })
                : t("Every schedule is off.")}
            </p>
          )}
        </div>
        <button type="button" className="button button-primary" onClick={() => editSchedule()}>
          {t("New schedule")}
        </button>
      </div>

      {schedules.length === 0 ? (
        <section className="panel">
          <div className="empty">
            <strong>{t("No schedules yet.")}</strong>
            <span className="muted">
              {t(
                "A schedule fires at its times: every few minutes or hours, daily, on weekdays, or by a cron line. It starts a run in a folder, writes to a chat, or creates a task and starts it (an autopilot), and keeps what came back.",
              )}
            </span>
            <div>
              <button type="button" className="button button-primary" onClick={() => editSchedule()}>
                {t("New schedule")}
              </button>
            </div>
          </div>
        </section>
      ) : (
        <section className="panel" aria-label={t("Schedules")}>
          <ul className="schedule-list">
            {schedules.map((view) => (
              <ScheduleRow key={view.schedule.id} view={view} now={now} />
            ))}
          </ul>
          <p className="field-hint">
            {t(
              "Missed work slots are skipped. Other schedules catch up once after restart. A scheduled run ends after its turn; open it from its fire to read it.",
            )}{" "}
            {telegram?.owner
              ? t("Results also land in the inbox and go to Telegram.")
              : t("Results also land in the inbox.")}
          </p>
        </section>
      )}
      {!telegram?.owner && schedules.length > 0 && (
        <p className="field-hint">
          {t("Get results on your phone:")}{" "}
          <button type="button" className="link-button inline-link" onClick={() => go({ page: "gateways" })}>
            {t("set up Telegram")}
          </button>
          .
        </p>
      )}
    </div>
  );
}
