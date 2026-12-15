/**
 * What an agent is doing, for people to follow (ADR 0021): a device agent's controls (on, pause, goal,
 * periodic check), its live thinking, a decision log grouped by what woke it, its plan, and the device's
 * notebook and protocol cards. The live and log parts work for any conversation's agent, so the Agents
 * canvas inspects chats and runs with the same pieces.
 */
import type {
  ChatMessage,
  DeviceAgentState,
  DeviceNotes,
  DeviceSummary,
  ProtocolView,
  ProtocolViewEvidence,
  RunEvent,
  StoredRunEvent,
} from "@vidar/protocol";
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react";
import { GoalForm, GoalReview, goalLabel } from "./GoalCard.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { useDraft, useStore, useStream } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

export type ConversationRef = { kind: "chat" | "run"; id: string };

/** One thing that happened in a conversation, from a chat's messages or a run's events alike. */
export interface TimelineItem {
  key: string;
  at: string;
  role?: "user" | "assistant" | "note" | "error";
  text?: string;
  event?: RunEvent;
}

/** A conversation's history as timeline items, kept live (the chat or run is opened once). */
export function useTimeline(target: ConversationRef | undefined): readonly TimelineItem[] {
  const { chatMessages, events, openChat, openRun } = useStore();
  useEffect(() => {
    if (!target) return;
    if (target.kind === "chat") openChat(target.id);
    else openRun(target.id);
  }, [target, openChat, openRun]);
  const source =
    target === undefined
      ? undefined
      : target.kind === "chat"
        ? chatMessages.get(target.id)
        : events.get(target.id);
  return useMemo(() => (target && source ? timelineOf(target, source) : []), [target, source]);
}

/** A chat's messages or a run's events as timeline items. */
export function timelineOf(
  target: ConversationRef,
  source: readonly ChatMessage[] | readonly StoredRunEvent[],
): TimelineItem[] {
  if (target.kind === "chat")
    return (source as readonly ChatMessage[]).map((m) => ({
      key: String(m.seq),
      at: m.at,
      ...(m.role === "event" ? { event: m.event } : { role: m.role as TimelineItem["role"], text: m.text }),
    }));
  return (source as readonly StoredRunEvent[]).map(({ seq, at, event }) =>
    event.kind === "message"
      ? { key: String(seq), at, role: event.role, text: event.text }
      : event.kind === "error"
        ? { key: String(seq), at, role: "error" as const, text: event.message }
        : { key: String(seq), at, event },
  );
}

/** A device agent's state in a word or two. */
export const STATE_LABEL: Record<DeviceAgentState, string> = {
  off: msg("Off"),
  listening: msg("Listening"),
  thinking: msg("Thinking"),
  acting: msg("Acting"),
  waiting: msg("Waiting for you"),
  paused: msg("Paused"),
  slowed: msg("Slowed down"),
  offline: msg("Waiting for the board to come online"),
};

/** A device agent's state as a dot and a word; slowed says until when. */
export function AgentStateBadge({ device }: { device: DeviceSummary }) {
  const { agent } = device;
  const until = agent.slowedUntil
    ? ` · ${t("until {time}", {
        time: new Date(agent.slowedUntil).toLocaleTimeString(locale(), {
          hour: "2-digit",
          minute: "2-digit",
        }),
      })}`
    : "";
  return (
    <span className="agent-state" data-state={agent.state}>
      <span className="agent-state-dot" aria-hidden="true" />
      {t(STATE_LABEL[agent.state])}
      {until}
      {agent.pending > 0 ? ` · ${t("{count} waiting", { count: agent.pending })}` : ""}
    </span>
  );
}

/** On or off, pause, the goal and the periodic check of a device's agent. */
export function DeviceAgentControls({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const { agent } = device;
  const [interval, setIntervalText] = useState(agent.intervalMinutes ? String(agent.intervalMinutes) : "");
  const set = useAction(
    (change: {
      enabled?: boolean;
      paused?: boolean;
      goal?: string | null;
      criteria?: string[];
      test?: boolean;
      intervalMinutes?: number | null;
    }) => request({ type: "device_agent_set", deviceId: device.id, ...change }),
  );
  useEffect(
    () => setIntervalText(agent.intervalMinutes ? String(agent.intervalMinutes) : ""),
    [agent.intervalMinutes],
  );
  return (
    <div className="agent-controls">
      <div className="agent-controls-row">
        <label className="switch-row">
          <input
            type="checkbox"
            checked={agent.enabled}
            disabled={set.busy}
            onChange={(event) => void set.trigger({ enabled: event.target.checked })}
          />
          <span>{t("Agent works on its own")}</span>
        </label>
        <AgentStateBadge device={device} />
        {agent.enabled && (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={set.busy}
            onClick={() => void set.trigger({ paused: !agent.paused })}
          >
            {agent.paused ? t("Resume") : t("Pause")}
          </button>
        )}
      </div>
      {agent.goal && (
        <div className="agent-goal" data-state={agent.goalState}>
          <span className="agent-goal-label">{goalLabel(agent)}</span>
          <span className="agent-goal-text">{agent.goal}</span>
          <button
            type="button"
            className="link-button"
            disabled={set.busy}
            onClick={() => void set.trigger({ goal: null })}
          >
            {t("Clear")}
          </button>
          <GoalReview botId={agent.botId} goal={agent} />
        </div>
      )}
      <GoalForm
        busy={set.busy}
        submitLabel={t("Start")}
        placeholder={
          agent.goal
            ? t("Give it a new goal…")
            : t("Give it a goal, e.g. work out the air conditioner's RF protocol")
        }
        onStart={(start) => set.trigger(start)}
      />
      <label className="agent-interval">
        {t("Check the board every")}
        <input
          type="number"
          min={1}
          max={10080}
          value={interval}
          placeholder="—"
          aria-label={t("Minutes between checks")}
          onChange={(event) => setIntervalText(event.target.value)}
          onBlur={() => {
            const minutes = Number.parseInt(interval, 10);
            const next = Number.isFinite(minutes) && minutes > 0 ? minutes : null;
            if (next !== (agent.intervalMinutes ?? null)) void set.trigger({ intervalMinutes: next });
          }}
        />
        {t("minutes")}
      </label>
      {set.error && <p className="inline-error">{set.error}</p>}
    </div>
  );
}

/** What the agent is thinking and writing right now, as it streams. */
export function LiveThinking({ target }: { target: ConversationRef | undefined }) {
  const stream = useStream(target ? `${target.kind}:${target.id}` : undefined);
  const draft = useDraft(target?.kind === "chat" ? target.id : undefined);
  const text = stream?.text || draft || "";
  if (!stream?.thinking && !text)
    return (
      <p className="muted agent-quiet">
        {t("Nothing in progress. The next wake shows its thinking here, live.")}
      </p>
    );
  return (
    <div className="agent-live">
      {stream?.thinking && (
        <div className="agent-thinking" aria-live="polite">
          <span className="agent-section-label">{t("Thinking")}</span>
          <p>{stream.thinking}</p>
        </div>
      )}
      {text && (
        <div className="agent-writing">
          <span className="agent-section-label">{t("Writing")}</span>
          <MarkdownText text={text} />
        </div>
      )}
    </div>
  );
}

/** The plan the agent keeps (its last `todo`). */
export function AgentTodo({ items }: { items: readonly TimelineItem[] }) {
  const todo = items.findLast((item) => item.event?.kind === "todo")?.event;
  if (todo?.kind !== "todo" || todo.items.length === 0)
    return <p className="muted agent-quiet">{t("No plan yet.")}</p>;
  return (
    <ol className="agent-todo">
      {todo.items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a plan is replaced whole; positions are its identity.
        <li key={index} data-status={item.status}>
          <span className="agent-todo-mark" aria-hidden="true">
            {item.status === "done"
              ? "✓"
              : item.status === "dropped"
                ? "⊘"
                : item.status === "untried"
                  ? "◌"
                  : item.status === "in_progress"
                    ? "◐"
                    : "○"}
          </span>
          {item.text}
        </li>
      ))}
    </ol>
  );
}

const TRIGGER_LABEL: Record<string, string> = {
  event: msg("Board event"),
  goal: msg("Goal step"),
  interval: msg("Periodic check"),
  agent: msg("Message from an agent"),
};

/** JSON (a tool's input, a board's reply) indented to read; any other text as it is. */
export function readableJson(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return text;
  }
}

/** One line of a decision log entry. */
function LogLine({ item, results }: { item: TimelineItem; results: Map<string, RunEvent> }): ReactNode {
  const { event } = item;
  if (item.role === "assistant" && item.text)
    return (
      <li className="log-line" data-kind="answer">
        <span className="log-kind">{t("Answered")}</span>
        <MarkdownText text={item.text} />
      </li>
    );
  if (item.role === "user" && item.text)
    return (
      <li className="log-line" data-kind="user">
        <span className="log-kind">{t("Told")}</span>
        <p className="log-text">{item.text}</p>
      </li>
    );
  if (item.role === "error" && item.text)
    return (
      <li className="log-line" data-kind="error">
        <span className="log-kind">{t("Error")}</span>
        <p className="log-text">{item.text}</p>
      </li>
    );
  if (!event) return null;
  switch (event.kind) {
    case "thinking":
      return (
        <li className="log-line" data-kind="thinking">
          <details>
            <summary>
              <span className="log-kind">{t("Thought")}</span> {event.text.slice(0, 140)}
              {event.text.length > 140 ? "…" : ""}
            </summary>
            <p className="log-text">{event.text}</p>
          </details>
        </li>
      );
    case "tool_call": {
      const result = results.get(event.callId);
      const ok = result?.kind === "tool_result" ? result.ok : undefined;
      const input = JSON.stringify(event.input) ?? "";
      return (
        <li className="log-line" data-kind="tool" data-ok={ok === undefined ? undefined : String(ok)}>
          <details>
            {/* One line, cut with an ellipsis at the pane's edge; opened, the input and the result in full. */}
            <summary>
              <span className="log-kind">{event.name}</span>
              <code className="log-input-line">{input.slice(0, 400)}</code>
              <span className="log-mark">{ok === undefined ? "…" : ok ? "✓" : "✗"}</span>
            </summary>
            {input.length > 2 && <pre className="log-output log-input">{readableJson(input)}</pre>}
            {result?.kind === "tool_result" && (
              <pre className="log-output">{readableJson(result.output)}</pre>
            )}
          </details>
        </li>
      );
    }
    case "agent_message":
      return (
        <li className="log-line" data-kind="message">
          <span className="log-kind">
            {event.direction === "out" ? `→ ${event.peer.title}` : `← ${event.peer.title}`}
          </span>
          <p className="log-text">{event.text}</p>
        </li>
      );
    case "artifact":
      return (
        <li className="log-line" data-kind="artifact">
          <span className="log-kind">{t("Made")}</span> {event.title}
        </li>
      );
    default:
      return null;
  }
}

/**
 * The decision log: one entry per wake (what woke it → what it thought → what it called and what came
 * back → what it said), newest first. A conversation without wakes is one entry per user message.
 */
export function DecisionLog({ items }: { items: readonly TimelineItem[] }) {
  const now = useNow(30_000);
  const entries = useMemo(() => {
    const results = new Map<string, RunEvent>();
    for (const item of items)
      if (item.event?.kind === "tool_result") results.set(item.event.callId, item.event);
    const groups: { start: TimelineItem; lines: TimelineItem[] }[] = [];
    for (const item of items) {
      const starts = item.event?.kind === "wake" || (item.role === "user" && item.text);
      if (starts) {
        // A wake is followed by the message that delivered it: that message belongs to the wake.
        const last = groups.at(-1);
        if (item.role === "user" && last?.start.event?.kind === "wake" && last.lines.length === 0) continue;
        groups.push({ start: item, lines: [] });
      } else groups.at(-1)?.lines.push(item);
    }
    return { groups: groups.reverse(), results };
  }, [items]);
  if (entries.groups.length === 0)
    return <p className="muted agent-quiet">{t("Nothing has happened yet.")}</p>;
  return (
    <ol className="decision-log">
      {entries.groups.slice(0, 40).map(({ start, lines }, index) => {
        const wake = start.event?.kind === "wake" ? start.event : undefined;
        return (
          <li key={start.key} className="log-entry">
            <details open={index === 0}>
              <summary>
                <span className="log-trigger" data-trigger={wake?.trigger ?? "user"}>
                  {wake ? t(TRIGGER_LABEL[wake.trigger] as string) : t("Message")}
                </span>
                <span className="log-what">{(wake?.text ?? start.text ?? "").slice(0, 160)}</span>
                <span className="log-when muted">{timeAgo(start.at, now)}</span>
              </summary>
              <ol className="log-lines">
                {lines.map((line) => (
                  <LogLine key={line.key} item={line} results={entries.results} />
                ))}
              </ol>
            </details>
          </li>
        );
      })}
    </ol>
  );
}

/** The device notebook, live: re-read whenever its revision changes; earlier versions on demand. */
export function DeviceNotebook({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const [notes, setNotes] = useState<DeviceNotes>();
  const [version, setVersion] = useState<number>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means the notebook changed: read it again.
  useEffect(() => {
    let live = true;
    void request({
      type: "device_notes_read",
      deviceId: device.id,
      ...(version === undefined ? {} : { revision: version }),
    }).then((ack) => {
      if (live && ack.ok && ack.deviceNotes) setNotes(ack.deviceNotes);
    });
    return () => {
      live = false;
    };
  }, [request, device.id, device.notesRevision, version]);
  if (!notes || (notes.revision === 0 && version === undefined))
    return (
      <p className="muted agent-quiet">
        {t("The notebook is empty. The device's agent writes here what it learns about the board.")}
      </p>
    );
  return (
    <div className="device-notebook">
      <div className="device-notebook-head">
        <span className="muted">
          {t("Revision {n}", { n: notes.revision })}
          {notes.updatedAt ? ` · ${timeAgo(notes.updatedAt)}` : ""}
        </span>
        {notes.versions.length > 1 && (
          <select
            aria-label={t("Version")}
            value={version ?? ""}
            onChange={(event) => setVersion(event.target.value ? Number(event.target.value) : undefined)}
          >
            <option value="">{t("Latest")}</option>
            {notes.versions.slice(1).map((v) => (
              <option key={v.revision} value={v.revision}>
                {t("Revision {n}", { n: v.revision })} · {new Date(v.at).toLocaleString(locale())}
              </option>
            ))}
          </select>
        )}
      </div>
      <MarkdownText text={notes.text} headingIds={false} />
    </div>
  );
}

/** How sure a card's agent is of the whole protocol, and how far one row is known (ADR 0038), in words. */
const CONFIDENCE_TEXT: Record<string, string> = {
  guess: msg("Guess"),
  partial: msg("Partial"),
  confirmed: msg("Confirmed"),
};
const STATUS_TEXT: Record<string, string> = { verified: msg("Verified"), guess: msg("Guess") };
const DIRECTION_TEXT: Record<string, string> = {
  to_unit: msg("board → unit"),
  from_unit: msg("unit → board"),
  both: msg("both ways"),
};

/** A row's state as a coloured tag; with evidence it is a button that opens the evidence under the row. */
function StateTag({
  status,
  evidence,
  open,
  onToggle,
}: {
  status: string;
  evidence: readonly ProtocolViewEvidence[];
  open: boolean;
  onToggle: () => void;
}) {
  const label = t(STATUS_TEXT[status] ?? status);
  if (evidence.length === 0)
    return (
      <span className="protocol-state" data-status={status}>
        {label}
      </span>
    );
  return (
    <button
      type="button"
      className="protocol-state"
      data-status={status}
      aria-expanded={open}
      title={open ? t("Hide the evidence") : t("Show the evidence")}
      onClick={onToggle}
    >
      {label} <span aria-hidden="true">{open ? "▴" : "▾"}</span>
    </button>
  );
}

/** What shows a row is true, one line per piece, as a table row of its own under it. */
function EvidenceRow({ evidence, span }: { evidence: readonly ProtocolViewEvidence[]; span: number }) {
  return (
    <tr className="protocol-evidence">
      <td colSpan={span}>
        <ul>
          {evidence.map((e, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: pieces of evidence have no ids and keep their order.
            <li key={i}>
              {e.kind && <span className="pill">{e.kind}</span>} {e.detail}
            </li>
          ))}
        </ul>
      </td>
    </tr>
  );
}

/**
 * The protocols worked out on the device, as cards: Vidar's own and those found in its home's `protocols/`
 * folder (Zuro's shape too), merged by the service. Commands and fields are tables; each row's state is a tag
 * whose evidence opens on a click.
 */
export function ProtocolCards({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const [cards, setCards] = useState<readonly ProtocolView[]>([]);
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpened((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means the cards changed: read them again.
  useEffect(() => {
    let live = true;
    void request({ type: "protocol_view_list", deviceId: device.id }).then((ack) => {
      if (live && ack.ok && ack.protocolViews) setCards(ack.protocolViews);
    });
    return () => {
      live = false;
    };
  }, [request, device.id, device.cardsRevision]);
  const shown = cards.filter((card) =>
    JSON.stringify(card).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  if (cards.length === 0)
    return (
      <p className="muted agent-quiet">
        {t(
          "No protocols yet. Each one the agent works out (an air conditioner's frames, a bus) gets a card here.",
        )}
      </p>
    );
  return (
    <div className="protocol-cards">
      {cards.length > 3 && (
        <input
          type="search"
          value={query}
          placeholder={t("Search protocols")}
          aria-label={t("Search protocols")}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {shown.map((card) => (
        <article key={card.id} className="protocol-card" data-confidence={card.confidence}>
          <header>
            <strong>{card.title}</strong>
            <span className="protocol-tags">
              {card.source !== "vidar" && (
                <span
                  className="pill"
                  title={
                    card.source === "home"
                      ? t("Found only in its folder's protocols/")
                      : t("In Vidar and in its folder's protocols/")
                  }
                >
                  {card.source === "home" ? t("From its folder") : t("Vidar and its folder")}
                </span>
              )}
              {card.confidence && (
                <span className="protocol-confidence" data-confidence={card.confidence}>
                  {t(CONFIDENCE_TEXT[card.confidence] ?? card.confidence)}
                </span>
              )}
            </span>
          </header>
          <dl>
            {(
              [
                [t("Unit"), card.unit],
                [t("Transmission medium"), card.medium],
                [t("Brand"), card.brand],
                [t("Model"), card.model],
                [t("Frequency"), card.frequency],
                [t("Encoding"), card.encoding],
                [t("Checksum"), card.checksum],
              ] as const
            )
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
          </dl>
          {card.commands.length > 0 && (
            <div className="protocol-table">
              <table>
                <caption>
                  {t("Commands")} ·{" "}
                  {t("{verified} of {total} verified", {
                    verified: card.commands.filter((c) => c.status === "verified").length,
                    total: card.commands.length,
                  })}
                </caption>
                <thead>
                  <tr>
                    <th>{t("Command")}</th>
                    <th>{t("What it does")}</th>
                    <th>{t("Direction")}</th>
                    <th>{t("Frame")}</th>
                    <th>{t("Parameters")}</th>
                    <th>{t("Status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {card.commands.map((command, i) => {
                    const key = `${card.id}|c${i}`;
                    return (
                      <Fragment key={key}>
                        <tr data-status={command.status}>
                          <td>{command.name}</td>
                          <td>{command.meaning}</td>
                          <td className="protocol-direction">
                            {command.direction
                              ? t(DIRECTION_TEXT[command.direction] ?? command.direction)
                              : ""}
                          </td>
                          <td>{command.frame && <code>{command.frame}</code>}</td>
                          <td>{command.params}</td>
                          <td>
                            <StateTag
                              status={command.status}
                              evidence={command.evidence}
                              open={opened.has(key)}
                              onToggle={() => toggle(key)}
                            />
                          </td>
                        </tr>
                        {opened.has(key) && <EvidenceRow evidence={command.evidence} span={6} />}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {card.fields.length > 0 && (
            <div className="protocol-table">
              <table>
                <caption>
                  {t("Frame fields")} ·{" "}
                  {t("{verified} of {total} fields verified", {
                    verified: card.fields.filter((f) => f.status === "verified").length,
                    total: card.fields.length,
                  })}
                </caption>
                <thead>
                  <tr>
                    <th>{t("Byte")}</th>
                    <th>{t("Frame field")}</th>
                    <th>{t("Values and meaning")}</th>
                    <th>{t("Status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {card.fields.map((field, i) => {
                    const key = `${card.id}|f${i}`;
                    return (
                      <Fragment key={key}>
                        <tr data-status={field.status}>
                          <td className="mono">
                            {field.byte}
                            {field.bits ? ` · ${field.bits}` : ""}
                          </td>
                          <td>
                            {field.name}
                            {field.unit ? ` (${field.unit})` : ""}
                          </td>
                          <td>{field.values}</td>
                          <td>
                            <StateTag
                              status={field.status}
                              evidence={field.evidence}
                              open={opened.has(key)}
                              onToggle={() => toggle(key)}
                            />
                          </td>
                        </tr>
                        {opened.has(key) && <EvidenceRow evidence={field.evidence} span={4} />}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {card.layout && <pre className="protocol-layout">{card.layout}</pre>}
          {card.examples.length > 0 && (
            <details>
              <summary>
                {plural(card.examples.length, "{count} captured frame", "{count} captured frames")}
              </summary>
              <pre className="protocol-examples">{card.examples.join("\n")}</pre>
            </details>
          )}
          {card.notes && <MarkdownText text={card.notes} />}
          {card.updatedAt && (
            <footer className="muted">{t("Updated {time}", { time: timeAgo(card.updatedAt) })}</footer>
          )}
        </article>
      ))}
    </div>
  );
}

type AgentTab = "live" | "log" | "notebook" | "protocols";

/** Everything about one device's agent: controls, then live, log, notebook and protocols. */
export function DeviceAgentPanel({ device, compact = false }: { device: DeviceSummary; compact?: boolean }) {
  const target = useMemo<ConversationRef | undefined>(
    () => (device.chatId ? { kind: "chat", id: device.chatId } : undefined),
    [device.chatId],
  );
  const items = useTimeline(target);
  const { open } = useNav();
  const [tab, setTab] = useState<AgentTab>("live");
  const tabs: [AgentTab, string][] = [
    ["live", t("Live")],
    ["log", t("Decision log")],
    ["notebook", device.notesRevision > 0 ? `${t("Notebook")} ●` : t("Notebook")],
    [
      "protocols",
      device.protocolCards > 0 ? t("Protocols ({count})", { count: device.protocolCards }) : t("Protocols"),
    ],
  ];
  return (
    <section
      className="device-agent"
      data-compact={compact || undefined}
      aria-label={t("{name}'s agent", { name: device.label })}
    >
      <DeviceAgentControls device={device} />
      <div className="segmented agent-tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <label key={id} className="segment">
            <input
              type="radio"
              name={`agent-tab-${device.id}${compact ? "-c" : ""}`}
              checked={tab === id}
              onChange={() => setTab(id)}
            />
            {label}
          </label>
        ))}
      </div>
      {tab === "live" && (
        <>
          <LiveThinking target={target} />
          <span className="agent-section-label">{t("Plan")}</span>
          <AgentTodo items={items} />
        </>
      )}
      {tab === "log" && <DecisionLog items={items} />}
      {tab === "notebook" && <DeviceNotebook device={device} />}
      {tab === "protocols" && <ProtocolCards device={device} />}
      <div className="row-actions">
        {device.chatId && (
          <button
            type="button"
            className="link-button agent-open-chat"
            onClick={(event) => open({ page: "chat", chatId: device.chatId as string }, event)}
          >
            {t("Open its conversation")}
          </button>
        )}
        {device.agent.botId && (
          <button
            type="button"
            className="link-button agent-open-chat"
            onClick={(event) => open({ page: "bots", botId: device.agent.botId as string }, event)}
          >
            {t("Its job, lessons and recipes on the Bots page")}
          </button>
        )}
      </div>
    </section>
  );
}
