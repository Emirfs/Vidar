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
  FindingEvidence,
  ProtocolCard,
  RunEvent,
  StoredRunEvent,
} from "@vidar/protocol";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { locale, msg, plural, t } from "./i18n.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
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

const STATE_LABEL: Record<DeviceAgentState, string> = {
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
  const [goal, setGoal] = useState("");
  const [interval, setIntervalText] = useState(agent.intervalMinutes ? String(agent.intervalMinutes) : "");
  const set = useAction(
    (change: {
      enabled?: boolean;
      paused?: boolean;
      goal?: string | null;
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
          <span className="agent-goal-label">{agent.goalState === "done" ? t("Goal done") : t("Goal")}</span>
          <span className="agent-goal-text">{agent.goal}</span>
          {agent.goalSummary && <MarkdownText className="agent-goal-summary" text={agent.goalSummary} />}
          <button
            type="button"
            className="link-button"
            disabled={set.busy}
            onClick={() => void set.trigger({ goal: null })}
          >
            {t("Clear")}
          </button>
        </div>
      )}
      <form
        className="agent-goal-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (goal.trim()) void set.trigger({ goal: goal.trim() }).then(() => setGoal(""));
        }}
      >
        <input
          type="text"
          value={goal}
          placeholder={
            agent.goal
              ? t("Give it a new goal…")
              : t("Give it a goal, e.g. work out the air conditioner's RF protocol")
          }
          aria-label={t("Goal")}
          onChange={(event) => setGoal(event.target.value)}
        />
        <button type="submit" className="button button-small" disabled={set.busy || !goal.trim()}>
          {t("Start")}
        </button>
      </form>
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
  const { streams, drafts } = useStore();
  const key = target ? `${target.kind}:${target.id}` : "";
  const stream = streams.get(key);
  const text = stream?.text || (target?.kind === "chat" ? drafts.get(target.id) : undefined) || "";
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
            {item.status === "done" ? "✓" : item.status === "in_progress" ? "◐" : "○"}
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

/** The protocols the device's agent worked out, as cards. */
/** A finding's evidence as a tooltip: one line per piece ("bus: A5 01 …"). */
function evidenceTitle(evidence: readonly FindingEvidence[] | undefined): string | undefined {
  return evidence?.length ? evidence.map((e) => `${e.kind}: ${e.detail}`).join("\n") : undefined;
}

export function ProtocolCards({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const [cards, setCards] = useState<readonly ProtocolCard[]>([]);
  const [query, setQuery] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision means the cards changed: read them again.
  useEffect(() => {
    let live = true;
    void request({ type: "protocol_card_list", deviceId: device.id }).then((ack) => {
      if (live && ack.ok && ack.protocolCards) setCards(ack.protocolCards);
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
            <span className="protocol-confidence">{card.confidence}</span>
          </header>
          <dl>
            {(
              [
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
          {card.commands && card.commands.length > 0 && (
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
                    <th>{t("Frame")}</th>
                    <th>{t("Parameters")}</th>
                    <th>{t("Status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {card.commands.map((command) => (
                    <tr key={command.name} data-status={command.status}>
                      <td>{command.name}</td>
                      <td>{command.meaning}</td>
                      <td>
                        <code>{command.frame}</code>
                      </td>
                      <td>{command.params}</td>
                      <td title={evidenceTitle(command.evidence)}>
                        {command.status === "verified" ? t("Verified") : t("Guess")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {card.fields && card.fields.length > 0 && (
            <div className="protocol-table">
              <table>
                <caption>{t("Frame fields")}</caption>
                <thead>
                  <tr>
                    <th>{t("Byte")}</th>
                    <th>{t("Frame field")}</th>
                    <th>{t("Values and meaning")}</th>
                    <th>{t("Status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {card.fields.map((field) => (
                    <tr key={`${field.byte}:${field.name}`} data-status={field.status}>
                      <td>
                        {field.byte}
                        {field.bits ? ` · ${field.bits}` : ""}
                      </td>
                      <td>
                        {field.name}
                        {field.unit ? ` (${field.unit})` : ""}
                      </td>
                      <td>{field.values}</td>
                      <td title={evidenceTitle(field.evidence)}>
                        {field.status === "verified" ? t("Verified") : t("Guess")}
                      </td>
                    </tr>
                  ))}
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
          <footer className="muted">{t("Updated {time}", { time: timeAgo(card.updatedAt) })}</footer>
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
