/**
 * The work done on a box (the device pane's Work done section), read from its home folder and never written
 * (`device_worklog`): the journal by day as cards (what was asked, the bot's answer, its steps folded), the
 * notes, the reports folder, and its goal, incidents and events in words.
 */
import type { DeviceSummary, JournalEntry, JournalStep, DeviceWorklog as Worklog } from "@vidar/protocol";
import { useEffect, useState } from "react";
import { eventText } from "./deviceWords.ts";
import { goalLabel } from "./GoalCard.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useNow } from "./ui.tsx";

type Part = "journal" | "notes" | "reports" | "goals";
type Query = { view: Worklog["view"]; day?: string; name?: string };

/** What woke the bot, in words (`WakeTrigger`); `message` is the owner writing. */
const TRIGGER_TEXT: Record<string, string> = {
  message: msg("Your message"),
  event: msg("A board event"),
  goal: msg("Its goal"),
  interval: msg("Its periodic check"),
  agent: msg("Another bot"),
  card: msg("A task card"),
  phone: msg("The phone"),
  finding: msg("An incident"),
  schedule: msg("A schedule"),
  github: msg("GitHub"),
  retry: msg("A retry"),
  merge: msg("A merged pull request"),
};

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;

/** "Today", "Yesterday", else the date in the app's language. */
function dayLabel(day: string, now: number): string {
  if (day === dayOf(new Date(now))) return t("Today");
  if (day === dayOf(new Date(now - 86_400_000))) return t("Yesterday");
  return new Date(`${day}T12:00:00`).toLocaleDateString(locale(), {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

const sizeText = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** One part of the work done, asked again when the query or `stamp` changes. */
function useWorklog<V extends Worklog["view"]>(
  deviceId: string,
  query: Query & { view: V },
  stamp?: unknown,
): { data?: Extract<Worklog, { view: V }>; error?: string } {
  const { request } = useStore();
  const [state, setState] = useState<{ data?: Extract<Worklog, { view: V }>; error?: string }>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: the query's parts and `stamp` ask for a fresh read.
  useEffect(() => {
    let alive = true;
    void request({ type: "device_worklog", deviceId, ...query }).then((ack) => {
      if (!alive) return;
      if (ack.ok && ack.worklog?.view === query.view)
        setState({ data: ack.worklog as Extract<Worklog, { view: V }> });
      else setState((now) => ({ ...now, error: ack.error ?? t("The request failed.") }));
    });
    return () => {
      alive = false;
    };
  }, [request, deviceId, query.view, query.day, query.name, stamp]);
  return state;
}

function StepRow({ step }: { step: JournalStep }) {
  if (step.kind === "said")
    return (
      <li className="wl-step" data-kind="said">
        <span className="wl-step-text">{step.text}</span>
      </li>
    );
  return (
    <li className="wl-step" data-kind={step.kind} data-failed={step.failed !== undefined || undefined}>
      <span className="wl-step-at mono">{step.time}</span>
      {step.kind === "tool" && <code className="wl-step-name">{step.name}</code>}
      {step.kind === "peer" && (
        <span className="wl-step-name">
          {step.direction === "in"
            ? t("from {name}", { name: step.name ?? "" })
            : t("to {name}", { name: step.name ?? "" })}
        </span>
      )}
      {step.kind === "error" && <span className="wl-step-name">{t("Error")}</span>}
      <span className={step.kind === "tool" ? "wl-step-text mono" : "wl-step-text"}>{step.text}</span>
      {step.failed !== undefined && (
        <span className="wl-step-failed">{t("Failed: {output}", { output: step.failed })}</span>
      )}
    </li>
  );
}

/** One journal entry as a card: what was asked (or what woke the bot), its answer, its steps folded. */
function EntryCard({ entry }: { entry: JournalEntry }) {
  const message = entry.trigger === "message";
  const [first = "", ...rest] = entry.prompt.split("\n");
  const title = message ? first.trim() || t("Your message") : t(TRIGGER_TEXT[entry.trigger] ?? entry.trigger);
  const more = message ? rest.join("\n").trim() : entry.prompt;
  const failed = entry.steps.filter((s) => s.failed !== undefined || s.kind === "error").length;
  return (
    <article className="wl-entry">
      <header className="wl-entry-head">
        <span className="wl-entry-at mono">{entry.time}</span>
        {/* A wake's title already is its trigger; the owner's words get theirs marked. */}
        {message && <span className="pill">{t("Your message")}</span>}
        <strong className="wl-entry-title">{title}</strong>
      </header>
      {more && (
        <details className="wl-fold">
          <summary>{message ? t("The whole message") : t("What woke it")}</summary>
          <MarkdownText text={more} className="dp-markdown" />
        </details>
      )}
      {entry.answer ? (
        <MarkdownText text={entry.answer} className="dp-markdown wl-answer" />
      ) : (
        <p className="muted">{t("No answer written.")}</p>
      )}
      {entry.steps.length > 0 && (
        <details className="wl-fold wl-steps">
          <summary>
            {plural(entry.steps.length, "{count} step", "{count} steps")}
            {failed > 0 && (
              <span className="wl-failed-count"> · {t("{count} failed", { count: failed })}</span>
            )}
          </summary>
          <ol>
            {entry.steps.map((step, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: steps have no ids and keep their order.
              <StepRow key={i} step={step} />
            ))}
          </ol>
        </details>
      )}
    </article>
  );
}

function Journal({ device, stamp }: { device: DeviceSummary; stamp: unknown }) {
  const [day, setDay] = useState<string>();
  const now = useNow(60_000);
  const { data, error } = useWorklog(device.id, { view: "journal", ...(day ? { day } : {}) }, stamp);
  if (!data) return error ? <p className="inline-error">{error}</p> : null;
  if (data.days.length === 0) return <p className="muted">{t("The journal is empty so far.")}</p>;
  const near = data.days.slice(0, 5);
  const older = data.days.slice(5);
  return (
    <div className="wl-journal">
      <div className="wl-chips" role="tablist" aria-label={t("Journal days")}>
        {near.map((d) => (
          <button
            key={d}
            type="button"
            role="tab"
            className="wl-chip"
            aria-selected={data.day === d}
            onClick={() => setDay(d)}
          >
            {dayLabel(d, now)}
          </button>
        ))}
        {older.length > 0 && (
          <select
            aria-label={t("Earlier days")}
            value={data.day && older.includes(data.day) ? data.day : ""}
            onChange={(e) => e.target.value && setDay(e.target.value)}
          >
            <option value="">{t("Earlier…")}</option>
            {older.map((d) => (
              <option key={d} value={d}>
                {dayLabel(d, now)}
              </option>
            ))}
          </select>
        )}
      </div>
      {data.truncated && <p className="muted">{t("This day is long; only its first part is shown.")}</p>}
      {data.entries.length === 0 && <p className="muted">{t("Nothing was asked or done this day.")}</p>}
      {data.entries.map((entry) => (
        <EntryCard key={`${data.day}|${entry.time}|${entry.trigger}`} entry={entry} />
      ))}
    </div>
  );
}

function Notes({ device, stamp }: { device: DeviceSummary; stamp: unknown }) {
  const [name, setName] = useState<string>();
  const { data, error } = useWorklog(device.id, { view: "notes" }, stamp);
  if (!data) return error ? <p className="inline-error">{error}</p> : null;
  if (data.docs.length === 0) return <p className="muted">{t("No notes written yet.")}</p>;
  const doc = data.docs.find((d) => d.name === name) ?? data.docs[0];
  return (
    <div className="wl-notes">
      <div className="wl-chips" role="tablist" aria-label={t("Notes")}>
        {data.docs.map((d) => (
          <button
            key={d.name}
            type="button"
            role="tab"
            className="wl-chip mono"
            aria-selected={doc?.name === d.name}
            onClick={() => setName(d.name)}
          >
            {d.name}
          </button>
        ))}
      </div>
      {doc && (
        <>
          <p className="muted wl-meta">
            {t("Changed {time}", { time: timeAgo(doc.modifiedAt) })}
            {doc.truncated ? ` · ${t("long; its start is shown")}` : ""}
          </p>
          <MarkdownText text={doc.text} className="dp-markdown" headingIds={false} />
        </>
      )}
    </div>
  );
}

function Report({ device, name, onBack }: { device: DeviceSummary; name: string; onBack: () => void }) {
  const { data, error } = useWorklog(device.id, { view: "report", name });
  return (
    <div className="dp-file">
      <div className="dp-file-head">
        <span className="mono">{name}</span>
        <button type="button" className="button button-secondary button-small" onClick={onBack}>
          {t("Back")}
        </button>
      </div>
      {error && <p className="inline-error">{error}</p>}
      {data?.truncated && <p className="muted">{t("Long file; only part of it is shown.")}</p>}
      {data &&
        (/\.md$/i.test(name) ? (
          <MarkdownText text={data.text} className="dp-markdown" headingIds={false} />
        ) : (
          <pre className="dp-file-text">{data.text}</pre>
        ))}
    </div>
  );
}

function Reports({ device }: { device: DeviceSummary }) {
  const [open, setOpen] = useState<string>();
  const now = useNow(60_000);
  const { data, error } = useWorklog(device.id, { view: "reports" }, open);
  if (open) return <Report device={device} name={open} onBack={() => setOpen(undefined)} />;
  if (!data) return error ? <p className="inline-error">{error}</p> : null;
  if (data.files.length === 0) return <p className="muted">{t("No reports yet.")}</p>;
  return (
    <ul className="dp-file-list">
      {data.files.map((file) => (
        <li key={file.name}>
          <button
            type="button"
            className="dp-file-row"
            disabled={!file.text}
            title={file.text ? undefined : t("Not a text file; open it from the folder.")}
            onClick={() => setOpen(file.name)}
          >
            <span className="mono">{file.name}</span>
            <span className="muted">{file.text ? sizeText(file.size) : t("not text")}</span>
            <span className="muted">{timeAgo(file.modifiedAt, now)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function GoalsAndEvents({ device }: { device: DeviceSummary }) {
  const { workspace } = useStore();
  const now = useNow(60_000);
  const { data, error } = useWorklog(device.id, { view: "events" });
  const { agent } = device;
  const incidents = (workspace?.field?.incidents ?? []).filter((i) => i.deviceId === device.id);
  return (
    <div className="wl-goals">
      <h3>{t("Goal")}</h3>
      {agent.goal ? (
        <div className="dp-goal" data-state={agent.goalState}>
          <span className="dp-goal-label">{goalLabel(agent)}</span>
          <span className="dp-goal-text">{agent.goal}</span>
          {agent.goalSummary && <p className="muted wl-goal-summary">{agent.goalSummary}</p>}
        </div>
      ) : (
        <p className="muted">{t("No goal")}</p>
      )}
      <h3>{t("Incidents")}</h3>
      {incidents.length === 0 ? (
        <p className="muted">{t("No incidents on this box.")}</p>
      ) : (
        <ul className="wl-events">
          {incidents.map((incident) => (
            <li key={incident.id} data-tone={incident.status === "resolved" ? "good" : "bad"}>
              <span className="wl-event-text">{incident.title}</span>
              <span className="muted">{incident.status}</span>
              <span className="muted wl-event-at">{timeAgo(incident.updatedAt, now)}</span>
            </li>
          ))}
        </ul>
      )}
      <h3>{t("Events")}</h3>
      {error && <p className="inline-error">{error}</p>}
      {data && data.events.length === 0 && <p className="muted">{t("No events from the board yet.")}</p>}
      {data && data.events.length > 0 && (
        <ul className="wl-events">
          {data.events.map((event, i) => {
            const words = eventText(event);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: two events can share a time and name.
              <li key={`${event.at}|${i}`} data-tone={words.tone}>
                <span className="wl-event-text">{words.text}</span>
                {words.detail && <span className="muted">{words.detail}</span>}
                <span className="muted wl-event-at" title={new Date(event.at).toLocaleString(locale())}>
                  {timeAgo(event.at, now)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The Work done section: the journal, notes, reports, and goals and events, each a part of its own. */
export function DeviceWorklog({ device, stamp }: { device: DeviceSummary; stamp: unknown }) {
  const [part, setPart] = useState<Part>("journal");
  if (!device.home) return <p className="muted">{t("This device has no home folder yet.")}</p>;
  const parts: [Part, string][] = [
    ["journal", t("Journal")],
    ["notes", t("Notes")],
    ["reports", t("Reports")],
    ["goals", t("Goals and events")],
  ];
  return (
    <div className="wl">
      <div className="segmented wl-parts" role="tablist">
        {parts.map(([id, label]) => (
          <label key={id} className="segment">
            <input
              type="radio"
              name={`worklog-${device.id}`}
              checked={part === id}
              onChange={() => setPart(id)}
            />
            {label}
          </label>
        ))}
      </div>
      {part === "journal" && <Journal device={device} stamp={stamp} />}
      {part === "notes" && <Notes device={device} stamp={stamp} />}
      {part === "reports" && <Reports device={device} />}
      {part === "goals" && <GoalsAndEvents device={device} />}
    </div>
  );
}
