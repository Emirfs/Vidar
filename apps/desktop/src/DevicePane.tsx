/**
 * One device, watched live in a pane of its own (ADR 0035 phase 4): several devices sit side by side or in a
 * grid (the device wall), so nothing needs a tab switch: each pane, in the wall too, is the whole board
 * (sections on the left, or a row of them in a narrow pane: Status, Bot, Work done, Protocols, Labeling, and
 * the wire, cameras, files and memory under More):
 * - its status line in plain words under the header: online, software, signal, faults;
 * - its numbers on the header's line, and as tiles with small charts in Status (signal and whatever else its
 *   heartbeats count);
 * - the wire: MQTT events and the lines on its USB serial port, filtered or paused, with a line to send
 *   (folded while the chat's composer is beside it);
 * - its bot above every tab: state, goal, pause and stop, and the plan the user edits;
 * - its chat, the same thread and composer as the chat pane, to talk to the bot and step in;
 * - the bot's steps: live thinking and every wake;
 * - its status: the bot's latest word, the ESP and STM32 status read, the firmware update and recent events;
 * - the work done on it, from its home folder: the journal as cards, notes, reports, goals and events;
 * - its home folder: the memory, the notebook, today's journal, protocols and files.
 */
import {
  type DeviceEventRecord,
  type DeviceSummary,
  type HomeFile,
  type HomeFileContent,
  type TodoItem,
  toolInputLine,
} from "@vidar/protocol";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DeviceFace } from "./BoxFace.tsx";
import { ChatPane } from "./Conversations.tsx";
import {
  AgentStateBadge,
  type ConversationRef,
  DecisionLog,
  DeviceNotebook,
  LiveThinking,
  ProtocolCards,
  readableJson,
  type TimelineItem,
  useTimeline,
} from "./DeviceAgentPanel.tsx";
import { DeviceCameras } from "./DeviceCameras.tsx";
import { DeviceDetail, DeviceOverview } from "./DeviceDetail.tsx";
import { FaultChip, FaultList, StmTile } from "./DeviceFaults.tsx";
import { identityStyle, useDeviceHue } from "./DeviceIdentity.tsx";
import { DeviceLabeling } from "./DeviceLabeling.tsx";
import { UsbPortPicker } from "./DeviceUsb.tsx";
import { DeviceWorklog } from "./DeviceWorklog.tsx";
import { statusLine } from "./deviceWords.ts";
import { GoalForm, GoalReview, goalLabel } from "./GoalCard.tsx";
import { locale, t } from "./i18n.tsx";
import { MarkdownText } from "./markdown.tsx";
import { type MenuEntry, useMenu } from "./menu.tsx";
import { useNav } from "./nav.tsx";
import { servedRemotely } from "./pwa.ts";
import { Plan } from "./RunView.tsx";
import { useStore, useStream } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

/** Fields of an event that are bookkeeping, not telemetry. */
const NOT_TELEMETRY = new Set([
  "seq",
  "t",
  "boot_count",
  "rom_reset",
  "idf_reset",
  "uptime_ms",
  "rssi",
  // An STM restart's register snapshot (stm_restarted): a bit field, not a measurement.
  "reset_csr",
]);
/** How far back the charts reach. */
const CHART_MS = 6 * 60 * 60_000;
const WIRE_SHOWN = 800;

type WireSource = "all" | "mqtt" | "usb";
type Section =
  | "status"
  | "bot"
  | "worklog"
  | "protocols"
  | "label"
  | "wire"
  | "cameras"
  | "files"
  | "memory"
  | "details";
type BotView = "chat" | "steps";
/**
 * A remembered section, and a tab remembered before sections were (`vidar.devicePane.tab.*` keeps its key):
 * the chat and the steps are the Bot section now.
 */
const SECTION_OF: Record<string, Section> = {
  status: "status",
  bot: "bot",
  chat: "bot",
  agent: "bot",
  worklog: "worklog",
  protocols: "protocols",
  label: "label",
  wire: "wire",
  cameras: "cameras",
  files: "files",
  memory: "memory",
  details: "details",
};

interface WireItem {
  key: string;
  at: string;
  source: "mqtt" | "usb" | "you";
  kind: "event" | "heartbeat" | "rx" | "tx" | "note" | "reply";
  text: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (iso: string) => {
  const at = new Date(iso);
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
};
const today = () => {
  const at = new Date();
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
};

function duration(ms: number): string {
  if (ms < 60_000) return t("{count} s", { count: Math.max(0, Math.floor(ms / 1000)) });
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return t("{count} min", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return t("{hours} h {minutes} min", { hours, minutes: minutes % 60 });
  return t("{days} d {hours} h", { days: Math.floor(hours / 24), hours: hours % 24 });
}

/** A small line chart of numbers over time; the newest value is the dot. */
function Sparkline({ points }: { points: readonly { at: number; value: number }[] }) {
  if (points.length < 2) return <svg className="spark" viewBox="0 0 100 24" aria-hidden="true" />;
  const from = points[0]?.at ?? 0;
  const to = points.at(-1)?.at ?? 1;
  const values = points.map((p) => p.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const x = (at: number) => (to === from ? 100 : ((at - from) / (to - from)) * 100);
  const y = (value: number) => (high === low ? 12 : 22 - ((value - low) / (high - low)) * 20);
  const line = points.map((p) => `${x(p.at).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const last = points.at(-1) as { at: number; value: number };
  return (
    <svg className="spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={line} fill="none" vectorEffect="non-scaling-stroke" />
      <circle cx={x(last.at)} cy={y(last.value)} r="1.6" />
    </svg>
  );
}

/** Heartbeats and samples of the last hours, from the service's record and this window's live events. */
function useTelemetry(device: DeviceSummary) {
  const { request, deviceEvents } = useStore();
  const [history, setHistory] = useState<readonly DeviceEventRecord[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the record is read once per device.
  useEffect(() => {
    void request({ type: "device_events_list", deviceId: device.id, limit: 500 }).then((ack) => {
      if (ack.ok) setHistory(ack.deviceEvents ?? []);
    });
  }, [device.id]);
  const live = deviceEvents.get(device.id) ?? [];
  return useMemo(() => {
    const since = Date.now() - CHART_MS;
    const rows = [
      ...history.map((r) => ({ at: Date.parse(r.at), data: r.data })),
      ...live.map((e) => ({ at: Date.parse(e.at), data: e.data })),
    ]
      .filter((row) => row.at >= since)
      .sort((a, b) => a.at - b.at);
    const series = new Map<string, { at: number; value: number }[]>();
    for (const row of rows)
      for (const [name, value] of Object.entries(row.data))
        if (
          typeof value === "number" &&
          Number.isFinite(value) &&
          (name === "rssi" || !NOT_TELEMETRY.has(name))
        )
          series.set(name, [...(series.get(name) ?? []), { at: row.at, value }]);
    return series;
  }, [history, live]);
}

/** Uptime at the last message, carried forward while the board stays online. */
function uptimeOf(device: DeviceSummary, now: number): number | undefined {
  const info = device.info;
  return info?.uptimeMs !== undefined && device.lastSeen
    ? info.uptimeMs + (device.online ? now - Date.parse(device.lastSeen) : 0)
    : undefined;
}

/**
 * The numbers a glance needs, as values on the header's chip line: signal, uptime and when the board was
 * last heard. An offline board shows only the last; their tiles, with charts, are in the Status tab.
 */
function Readings({ device }: { device: DeviceSummary }) {
  const { deviceEvents } = useStore();
  const now = useNow(15_000);
  const heard = deviceEvents.get(device.id)?.findLast((e) => typeof e.data.rssi === "number");
  const signal = device.online ? ((heard?.data.rssi as number | undefined) ?? device.info?.rssi) : undefined;
  const uptime = device.online ? uptimeOf(device, now) : undefined;
  return (
    <>
      {signal !== undefined && (
        <span className="dp-reading" data-weak={signal < -80 || undefined} title={t("Signal")}>
          {`${signal} dBm`}
        </span>
      )}
      {uptime !== undefined && (
        <span className="dp-reading" title={t("Uptime")}>
          {t("up {time}", { time: duration(uptime) })}
        </span>
      )}
      {device.lastSeen && (
        <span className="dp-reading" title={t("Last heard")}>
          {t("heard {time}", { time: timeAgo(device.lastSeen, now) })}
        </span>
      )}
    </>
  );
}

/** The board's numbers as tiles, with a chart of the last hours where there is one (the Status tab). */
function Telemetry({ device }: { device: DeviceSummary }) {
  const now = useNow(15_000);
  const series = useTelemetry(device);
  const rssi = series.get("rssi") ?? [];
  const others = [...series.entries()].filter(([name]) => name !== "rssi").slice(0, 3);
  const info = device.info;
  const uptime = uptimeOf(device, now);
  const signal = rssi.at(-1)?.value ?? info?.rssi;
  return (
    <div className="dp-tiles">
      <div className="dp-tile" data-weak={signal !== undefined && signal < -80 ? true : undefined}>
        <span className="dp-tile-name">{t("Signal")}</span>
        <span className="dp-tile-value">{signal === undefined ? "—" : `${signal} dBm`}</span>
        <Sparkline points={rssi} />
      </div>
      <StmTile device={device} />
      <div className="dp-tile">
        <span className="dp-tile-name">{t("Uptime")}</span>
        <span className="dp-tile-value">{uptime === undefined ? "—" : duration(uptime)}</span>
        <span className="dp-tile-note muted">
          {info?.bootCount !== undefined ? t("boot #{count}", { count: info.bootCount }) : ""}
          {info?.idfReset !== undefined ? ` · ${t("reset {code}", { code: info.idfReset })}` : ""}
        </span>
      </div>
      <div className="dp-tile">
        <span className="dp-tile-name">{t("Last heard")}</span>
        <span className="dp-tile-value">{device.lastSeen ? timeAgo(device.lastSeen, now) : t("never")}</span>
        <span className="dp-tile-note muted">
          {[info?.firmware && `fw ${info.firmware}`, info?.ssid].filter(Boolean).join(" · ")}
        </span>
      </div>
      {others.map(([name, points]) => (
        <div className="dp-tile" key={name}>
          <span className="dp-tile-name">{name}</span>
          <span className="dp-tile-value">{points.at(-1)?.value.toLocaleString()}</span>
          <Sparkline points={points} />
        </div>
      ))}
    </div>
  );
}

/**
 * MQTT events and serial lines in one stream, newest at the bottom; paused, filtered, with a line to send.
 * Beside the chat (`folded`) the line to send waits behind a button, so the pane has one Send in sight, the
 * chat's: talking to the board goes through its agent.
 */
function Wire({ device, folded = false }: { device: DeviceSummary; folded?: boolean }) {
  const { deviceEvents, deviceSerial, request } = useStore();
  const [source, setSource] = useState<WireSource>("all");
  const [heartbeats, setHeartbeats] = useState(false);
  const [filter, setFilter] = useState("");
  const [paused, setPaused] = useState<readonly WireItem[]>();
  const [earlier, setEarlier] = useState<readonly WireItem[]>([]);
  const [replies, setReplies] = useState<readonly WireItem[]>([]);
  const [line, setLine] = useState("");
  const [via, setVia] = useState<"usb" | "mqtt">(device.port ? "usb" : "mqtt");
  const [unfolded, setUnfolded] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);

  // Lines the board printed before this pane opened.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once per device.
  useEffect(() => {
    if (!device.port) return;
    void request({ type: "device_serial_read", deviceId: device.id, lines: 300 }).then((ack) => {
      if (ack.ok)
        setEarlier(
          (ack.serialLines ?? []).map((l, i) => ({
            key: `e${i}`,
            at: l.at,
            source: "usb",
            kind: l.kind,
            text: l.text,
          })),
        );
    });
  }, [device.id]);

  const events = deviceEvents.get(device.id);
  const serial = deviceSerial.get(device.id);
  const all = useMemo(() => {
    const items: WireItem[] = [
      ...earlier,
      ...(serial ?? []).map(
        (l, i): WireItem => ({ key: `s${l.at}${i}`, at: l.at, source: "usb", kind: l.kind, text: l.text }),
      ),
      ...(events ?? []).map(
        (e, i): WireItem => ({
          key: `m${e.at}${i}`,
          at: e.at,
          source: "mqtt",
          kind: e.name === "heartbeat" ? "heartbeat" : "event",
          text: `${e.name} ${JSON.stringify(e.data)}`,
        }),
      ),
      ...replies,
    ];
    // The serial lines read at open overlap the live ones: keep each once.
    const seen = new Set<string>();
    return items
      .filter((item) => {
        const id = `${item.source}|${item.at}|${item.text}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .sort((a, b) => a.at.localeCompare(b.at));
  }, [earlier, serial, events, replies]);

  const items = (paused ?? all)
    .filter((item) => source === "all" || item.source === source || item.source === "you")
    .filter((item) => heartbeats || item.kind !== "heartbeat")
    .filter((item) => !filter || item.text.toLowerCase().includes(filter.toLowerCase()))
    .slice(-WIRE_SHOWN);

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow new lines while stuck to the bottom.
  useEffect(() => {
    const box = scroller.current;
    if (box && stuck.current) box.scrollTop = box.scrollHeight;
  }, [items.length]);

  const send = useAction(async () => {
    const text = line.trim();
    if (via === "usb") return request({ type: "device_serial_send", deviceId: device.id, text });
    const ack = await request({ type: "device_command", deviceId: device.id, cmd: text });
    const at = new Date().toISOString();
    setReplies((now) => [
      ...now,
      { key: `y${at}`, at, source: "you", kind: "tx", text },
      ...(ack.ok
        ? [
            {
              key: `r${at}`,
              at,
              source: "mqtt" as const,
              kind: "reply" as const,
              text: JSON.stringify(ack.reply ?? {}),
            },
          ]
        : []),
    ]);
    return ack;
  });

  return (
    <section className="dp-wire" aria-label={t("The wire")}>
      <div className="dp-wire-bar">
        <div className="segmented" role="tablist">
          {(
            [
              ["all", t("All")],
              ["mqtt", "MQTT"],
              ["usb", "USB"],
            ] as const
          ).map(([id, label]) => (
            <label key={id} className="segment">
              <input
                type="radio"
                name={`wire-${device.id}`}
                checked={source === id}
                onChange={() => setSource(id)}
              />
              {label}
            </label>
          ))}
        </div>
        <label className="check dp-check">
          <input type="checkbox" checked={heartbeats} onChange={(e) => setHeartbeats(e.target.checked)} />
          {t("heartbeats")}
        </label>
        <input
          className="dp-filter"
          type="search"
          placeholder={t("Filter")}
          aria-label={t("Filter the wire")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button
          type="button"
          className="button button-secondary button-small"
          aria-pressed={paused !== undefined}
          onClick={() => setPaused((now) => (now ? undefined : all))}
        >
          {paused ? t("Resume") : t("Pause")}
        </button>
        {folded && (
          <button
            type="button"
            className="button button-secondary button-small"
            aria-expanded={unfolded}
            title={t("A USB line or an MQTT command straight to the board, past its agent")}
            onClick={() => setUnfolded(!unfolded)}
          >
            {t("Send a line")}
          </button>
        )}
      </div>
      <div
        className="dp-wire-lines mono"
        ref={scroller}
        onScroll={(event) => {
          const box = event.currentTarget;
          stuck.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
        }}
      >
        {items.length === 0 ? (
          <p className="muted dp-quiet">
            {device.port
              ? t("Nothing on the wire yet.")
              : t("Nothing on the wire yet. Link its USB port to see what the board prints.")}
          </p>
        ) : (
          items.map((item) => (
            <div key={item.key} className="dp-line" data-source={item.source} data-kind={item.kind}>
              <span className="dp-line-at">{clock(item.at)}</span>
              <span className="dp-line-src">{item.source === "you" ? t("you") : item.source}</span>
              <span className="dp-line-text">{item.text}</span>
            </div>
          ))
        )}
      </div>
      {(!folded || unfolded) && (
        <form
          className="dp-send"
          onSubmit={(event) => {
            event.preventDefault();
            if (!line.trim()) return;
            void send.trigger().then(() => setLine(""));
          }}
        >
          <select
            aria-label={t("Send through")}
            value={via}
            onChange={(e) => setVia(e.target.value as "usb" | "mqtt")}
          >
            <option value="usb" disabled={!device.port}>
              {t("USB line")}
            </option>
            <option value="mqtt">{t("Command (MQTT)")}</option>
          </select>
          <input
            className="mono"
            aria-label={t("Line to send")}
            placeholder={via === "usb" ? t("A line for the board's serial port") : "STATUS"}
            value={line}
            onChange={(e) => setLine(e.target.value)}
          />
          <button
            type="submit"
            className="button button-secondary button-small"
            disabled={send.busy || !line.trim()}
          >
            {t("Send")}
          </button>
        </form>
      )}
      {send.error && (
        <span className="inline-error" role="alert">
          {send.error}
        </span>
      )}
    </section>
  );
}

/** A file of the home, re-read when `stamp` changes (a new journal line, a refresh). */
function useHomeFile(deviceId: string, path: string | undefined, stamp: unknown) {
  const { request } = useStore();
  const [file, setFile] = useState<HomeFileContent>();
  const [error, setError] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` asks for a fresh read.
  useEffect(() => {
    if (!path) return;
    let alive = true;
    void request({ type: "device_home_read", deviceId, path }).then((ack) => {
      if (!alive) return;
      if (ack.ok) {
        setFile(ack.homeFile);
        setError(undefined);
      } else setError(ack.error);
    });
    return () => {
      alive = false;
    };
  }, [deviceId, path, stamp]);
  return { file, error };
}

/** What the bot keeps in mind: MEMORY.md and the end of today's journal, re-read as the bot works. */
function Memory({ device, stamp }: { device: DeviceSummary; stamp: unknown }) {
  const memory = useHomeFile(device.id, "MEMORY.md", stamp);
  const journal = useHomeFile(device.id, `journal/${today()}.md`, stamp);
  const tail = journal.file?.text ? journal.file.text.slice(-5000) : undefined;
  return (
    <div className="dp-memory">
      <h3>{t("Memory")}</h3>
      {memory.file?.text ? (
        <MarkdownText text={memory.file.text} className="dp-markdown" />
      ) : (
        <p className="muted">{memory.error ?? t("Nothing written yet.")}</p>
      )}
      <h3>{t("Notebook")}</h3>
      <DeviceNotebook device={device} />
      <h3>{t("Today's journal")}</h3>
      {tail ? (
        <MarkdownText text={tail} className="dp-markdown dp-journal" />
      ) : (
        <p className="muted">{t("No wake today yet.")}</p>
      )}
    </div>
  );
}

/** The home's files, folder by folder; a click shows a text or a picture. */
function Files({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const [folder, setFolder] = useState("");
  const [files, setFiles] = useState<readonly HomeFile[]>([]);
  const [open, setOpen] = useState<string>();
  const shown = useHomeFile(device.id, open, open);
  const list = useAction(
    () => request({ type: "device_home_list", deviceId: device.id, folder }),
    (ack) => setFiles(ack.homeFiles ?? []),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: list again when the folder changes.
  useEffect(() => {
    void list.trigger();
  }, [folder, device.id]);
  const now = useNow(60_000);
  const parts = folder ? folder.split("/") : [];
  return (
    <div className="dp-files">
      <div className="dp-crumbs">
        <button type="button" className="link-button" onClick={() => (setFolder(""), setOpen(undefined))}>
          {t("Home folder")}
        </button>
        {parts.map((part, i) => (
          <span key={part}>
            {" / "}
            <button
              type="button"
              className="link-button"
              onClick={() => (setFolder(parts.slice(0, i + 1).join("/")), setOpen(undefined))}
            >
              {part}
            </button>
          </span>
        ))}
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => void list.trigger()}
        >
          {t("Refresh")}
        </button>
      </div>
      {open ? (
        <div className="dp-file">
          <div className="dp-file-head">
            <span className="num">{open}</span>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setOpen(undefined)}
            >
              {t("Back")}
            </button>
          </div>
          {shown.error && <p className="inline-error">{shown.error}</p>}
          {shown.file?.dataUrl && <img className="dp-file-img" src={shown.file.dataUrl} alt={open} />}
          {shown.file?.text !== undefined &&
            (open.endsWith(".md") ? (
              <MarkdownText text={shown.file.text} className="dp-markdown" />
            ) : (
              <pre className="dp-file-text">{shown.file.text}</pre>
            ))}
        </div>
      ) : (
        <ul className="dp-file-list">
          {files.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                className="dp-file-row"
                onClick={() => (file.folder ? setFolder(file.path) : setOpen(file.path))}
              >
                <span className="num">
                  {file.folder ? "▸ " : ""}
                  {file.path.split("/").at(-1)}
                </span>
                <span className="muted">
                  {file.folder ? "" : `${Math.max(1, Math.round(file.size / 1024))} KB`}
                </span>
                <span className="muted">{timeAgo(file.modifiedAt, now)}</span>
              </button>
            </li>
          ))}
          {files.length === 0 && <li className="muted">{t("Empty.")}</li>}
        </ul>
      )}
    </div>
  );
}

/** The plan the agent keeps: its last `todo` in the chat. */
function latestPlan(items: readonly TimelineItem[]): readonly TodoItem[] {
  const todo = items.findLast((item) => item.event?.kind === "todo")?.event;
  return todo?.kind === "todo" ? todo.items : [];
}

/** Text on one line, cut at `max` characters. */
function oneLine(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

interface Activity {
  /** A tool's name, or what the agent does (Thinking, Writing, Said). */
  verb: string;
  text: string;
  at?: string;
  /** It is happening now. */
  live: boolean;
  /** A finished tool call: whether it worked. */
  ok?: boolean;
}

/**
 * What the agent is doing this moment, in a few words: its live thinking or writing, the tool it waits on,
 * else the last thing it did or said. This is the line a wall of boards is read by. Without `said` (its chat,
 * open below, shows that word) what it said is passed over; `null` means nothing else is left to show.
 */
function useActivity(
  device: DeviceSummary,
  items: readonly TimelineItem[],
  said: boolean,
): Activity | null | undefined {
  const stream = useStream(device.chatId ? `chat:${device.chatId}` : undefined);
  const working = device.agent.state === "thinking" || device.agent.state === "acting";
  return useMemo(() => {
    const results = new Map<string, boolean>();
    for (const item of items)
      if (item.event?.kind === "tool_result") results.set(item.event.callId, item.event.ok);
    if (working && stream?.text)
      return { verb: t("Writing"), text: `…${oneLine(stream.text.slice(-240))}`, live: true };
    if (working && stream?.thinking)
      return { verb: t("Thinking"), text: `…${oneLine(stream.thinking.slice(-240))}`, live: true };
    let spoke = false;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i] as TimelineItem;
      const event = item.event;
      if (event?.kind === "tool_call") {
        const ok = results.get(event.callId);
        return {
          verb: event.name,
          // Its target as the chat's rows show it (a path, a command), not its raw input.
          text: oneLine(toolInputLine(event.input)),
          at: item.at,
          live: working && ok === undefined,
          ...(ok === undefined ? {} : { ok }),
        };
      }
      if (item.role === "assistant" && item.text?.trim()) {
        if (said) return { verb: t("Said"), text: oneLine(item.text), at: item.at, live: false };
        spoke = true;
        continue;
      }
      if (item.role === "error" && item.text)
        return { verb: t("Error"), text: oneLine(item.text), at: item.at, live: false, ok: false };
    }
    return spoke ? null : undefined;
  }, [items, stream, working, said]);
}

/** The plan as a row of small cells, one per step, and how many are done. */
function PlanMeter({ plan, onOpen }: { plan: readonly TodoItem[]; onOpen: () => void }) {
  const done = plan.filter((step) => step.status === "done").length;
  const current =
    plan.find((step) => step.status === "in_progress") ?? plan.find((step) => step.status === "pending");
  return (
    <button
      type="button"
      className="dp-plan-meter"
      title={current ? t("Now: {step}", { step: current.text }) : t("Every step is done")}
      aria-label={t("Plan: {done} of {total} done", { done, total: plan.length })}
      onClick={onOpen}
    >
      <span className="dp-plan-cells" aria-hidden="true">
        {plan.slice(0, 12).map((step, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: steps have no ids and keep their order.
          <span key={i} data-status={step.status} />
        ))}
      </span>
      <span className="num">
        {done}/{plan.length}
      </span>
    </button>
  );
}

/**
 * The agent in one line, above every tab: its state, what it does this moment (a click shows its steps), its
 * plan as a meter, pause and stop. Its goal sits under it on one line; the arrow opens the goal to change and
 * the plan to edit.
 */
function AgentNow({
  device,
  items,
  onSteps,
  said = true,
}: {
  device: DeviceSummary;
  items: readonly TimelineItem[];
  onSteps: () => void;
  /** Whether the line may show what the agent said: not while its chat, which shows it too, is open. */
  said?: boolean;
}) {
  const { request, workspace } = useStore();
  const { agent } = device;
  const chat = device.chatId ? workspace?.chats.find((c) => c.id === device.chatId) : undefined;
  const busy = chat !== undefined && chat.status !== "idle";
  const now = useNow(30_000);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const set = useAction(
    (change: {
      enabled?: boolean;
      paused?: boolean;
      goal?: string | null;
      criteria?: string[];
      test?: boolean;
    }) => request({ type: "device_agent_set", deviceId: device.id, ...change }),
  );
  const waitsForYou = agent.goalState === "review" || agent.goalState === "stuck";
  const stop = useAction(() => request({ type: "chat_stop", chatId: device.chatId as string }));
  const activity = useActivity(device, items, said);
  const plan = latestPlan(items);
  const waits = agent.waitUntil !== undefined && Date.parse(agent.waitUntil) > now;
  const error = set.error ?? stop.error;
  const startEditing = () => {
    setEditing(true);
    setOpen(true);
  };
  return (
    <section
      className="dp-now"
      data-open={open || undefined}
      data-live={activity?.live || undefined}
      aria-label={t("{name}'s agent", { name: device.label })}
    >
      <div className="dp-now-row">
        <AgentStateBadge device={device} />
        <button
          type="button"
          className="dp-now-what"
          title={activity ? `${activity.verb}: ${activity.text}` : undefined}
          onClick={onSteps}
        >
          {activity ? (
            <>
              <span
                className="dp-now-verb"
                data-ok={activity.ok === undefined ? undefined : String(activity.ok)}
              >
                {activity.verb}
              </span>
              <span className="dp-now-text">{activity.text}</span>
              {activity.at && !activity.live && (
                <span className="dp-now-at muted">{timeAgo(activity.at, now)}</span>
              )}
            </>
          ) : activity === null ? null : (
            <span className="dp-now-text muted">
              {waits
                ? t("next goal step at {time}", {
                    time: new Date(agent.waitUntil as string).toLocaleTimeString(locale(), {
                      hour: "2-digit",
                      minute: "2-digit",
                    }),
                  })
                : t("Nothing done yet.")}
            </span>
          )}
        </button>
        {plan.length > 0 && <PlanMeter plan={plan} onOpen={() => setOpen(true)} />}
        <span className="dp-now-buttons">
          {busy && (
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={stop.busy}
              onClick={() => void stop.trigger()}
            >
              {t("Stop")}
            </button>
          )}
          {agent.enabled ? (
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={set.busy}
              onClick={() => void set.trigger({ paused: !agent.paused })}
            >
              {agent.paused ? t("Resume") : t("Pause")}
            </button>
          ) : (
            <button
              type="button"
              className="button button-small"
              disabled={set.busy}
              onClick={() => void set.trigger({ enabled: true })}
            >
              {t("Turn on")}
            </button>
          )}
          <button
            type="button"
            className="dp-now-toggle"
            aria-expanded={open}
            title={open ? t("Fold the goal and the plan") : t("Show the goal and the plan")}
            onClick={() => setOpen(!open)}
          >
            <span aria-hidden="true">▾</span>
          </button>
        </span>
      </div>
      {editing ? (
        <GoalForm
          initial={agent}
          busy={set.busy}
          submitLabel={agent.goal ? t("Change the goal") : t("Start")}
          placeholder={t("Give it a goal, e.g. work out the air conditioner's RF protocol")}
          onStart={(start) => set.trigger(start).then(() => setEditing(false))}
          onCancel={() => setEditing(false)}
        />
      ) : (
        (agent.goal || open) && (
          <div className="dp-goal" data-state={agent.goal ? agent.goalState : undefined}>
            <span className="dp-goal-label">{agent.goal ? goalLabel(agent) : t("No goal")}</span>
            <span className="dp-goal-text" title={agent.goalSummary ?? agent.goal}>
              {agent.goal ?? t("Give it one and it keeps working on its own.")}
            </span>
            {open && (
              <>
                <button type="button" className="link-button" onClick={startEditing}>
                  {agent.goal ? t("Change") : t("Set a goal")}
                </button>
                {agent.goal && (
                  <button
                    type="button"
                    className="link-button"
                    disabled={set.busy}
                    onClick={() => void set.trigger({ goal: null })}
                  >
                    {t("Clear")}
                  </button>
                )}
              </>
            )}
          </div>
        )
      )}
      {!editing && agent.goal && (waitsForYou || (open && (agent.goalProof || agent.goalCriteria))) && (
        <GoalReview botId={agent.botId} goal={agent} />
      )}
      {open && device.chatId && <Plan items={plan} chatId={device.chatId} defaultOpen />}
      {error && (
        <span className="inline-error" role="alert">
          {error}
        </span>
      )}
    </section>
  );
}

/** The device's chat with its bot, in the pane: the same thread and composer as its own chat pane. */
function DeviceChat({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const start = useAction(() => request({ type: "device_chat", deviceId: device.id }));
  if (device.chatId)
    return (
      <div className="dp-chat">
        <ChatPane chatId={device.chatId} showPlan={false} agents={false} />
      </div>
    );
  return (
    <div className="dp-side-body">
      <p className="muted">{t("This device has no chat yet.")}</p>
      <button
        type="button"
        className="button button-small"
        disabled={start.busy}
        onClick={() => void start.trigger()}
      >
        {t("Start its chat")}
      </button>
      {start.error && <p className="inline-error">{start.error}</p>}
    </div>
  );
}

/** The board's events of the last hours, heartbeats left out, newest first; each one's data opens in full. */
function RecentEvents({ device }: { device: DeviceSummary }) {
  const { request, deviceEvents } = useStore();
  const [history, setHistory] = useState<readonly DeviceEventRecord[]>([]);
  const now = useNow(30_000);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the record is read once per device.
  useEffect(() => {
    void request({ type: "device_events_list", deviceId: device.id, limit: 200 }).then((ack) => {
      if (ack.ok) setHistory(ack.deviceEvents ?? []);
    });
  }, [device.id]);
  const live = deviceEvents.get(device.id);
  const events = useMemo(() => {
    const seen = new Set<string>();
    return [
      ...history.map((r) => ({ at: r.at, name: r.name, data: r.data })),
      ...(live ?? []).map((e) => ({ at: e.at, name: e.name, data: e.data })),
    ]
      .filter((e) => e.name !== "heartbeat")
      .filter((e) => {
        const id = `${e.at}|${e.name}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 20);
  }, [history, live]);
  if (events.length === 0) return <p className="muted">{t("No events from the board yet.")}</p>;
  return (
    <ol className="dp-events">
      {events.map((event) => {
        const data = JSON.stringify(event.data) ?? "";
        return (
          <li key={`${event.at}|${event.name}`}>
            <details>
              <summary>
                <span className="mono dp-event-name">{event.name}</span>
                <code className="dp-event-data">{data.slice(0, 300)}</code>
                <span className="muted dp-event-when">{timeAgo(event.at, now)}</span>
              </summary>
              <pre className="log-output">{readableJson(data)}</pre>
            </details>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Everything known about the board in one place: the agent's latest word on it, its numbers with their
 * charts, its ESP and STM32 status, the firmware update running or last run, and its recent events.
 */
function DeviceStatus({ device, items }: { device: DeviceSummary; items: readonly TimelineItem[] }) {
  const now = useNow(30_000);
  const said = items.findLast((item) => item.role === "assistant" && item.text?.trim());
  const job = device.job;
  return (
    <div className="dp-status">
      <h3>{t("The agent's latest word")}</h3>
      {said?.text ? (
        <div className="dp-said">
          <MarkdownText text={said.text} className="dp-markdown" />
          <span className="muted">{timeAgo(said.at, now)}</span>
        </div>
      ) : (
        <p className="muted">{t("It has not said anything yet.")}</p>
      )}
      <h3>{t("The board")}</h3>
      <Telemetry device={device} />
      <DeviceOverview device={device} />
      {job && (
        <>
          <h3>{t("Firmware update")}</h3>
          <p className="dp-job" data-state={job.state}>
            <span className="num">
              {job.kind} {job.target} {job.version}
            </span>{" "}
            · {job.state} · {job.stage}
            {job.error ? ` · ${job.error}` : ""}
          </p>
        </>
      )}
      <h3>{t("Recent events")}</h3>
      <RecentEvents device={device} />
    </div>
  );
}

/**
 * The board's sections: Status, Bot, Work done, Protocols and Labeling, then the wire (when it does not stand
 * beside), cameras, files and memory under More. A wide side lists them on its left with the chosen one on
 * the right; a narrow one puts them in a row of tabs above it, More as a menu.
 */
function Side({
  device,
  items,
  target,
  section,
  onSection,
  botView,
  onBotView,
  wireTab,
  list,
}: {
  device: DeviceSummary;
  items: readonly TimelineItem[];
  target: ConversationRef | undefined;
  section: Section;
  onSection: (section: Section) => void;
  botView: BotView;
  onBotView: (view: BotView) => void;
  wireTab: boolean;
  /** The sections as a list on the left (a wide side), else as a row of tabs above. */
  list: boolean;
}) {
  // A new step of the bot may have changed its memory or journal.
  const stamp = items.length;
  const faults = device.info?.faults?.length ?? 0;
  const menu = useMenu();
  const labeling = device.info?.board !== "arm";
  // What is watched all the time stays in sight; what is looked up now and then waits under More.
  const main: [Section, string][] = [
    ["status", device.info?.status?.stmError || faults > 0 ? `${t("Status")} ●` : t("Status")],
    ["bot", t("Bot")],
    ["worklog", t("Work done")],
    [
      "protocols",
      device.protocolCards > 0 ? t("Protocols ({count})", { count: device.protocolCards }) : t("Protocols"),
    ],
    ...(labeling ? ([["label", t("Labeling")]] as [Section, string][]) : []),
  ];
  const more: [Section, string][] = [
    ...(wireTab ? ([["wire", t("The wire")]] as [Section, string][]) : []),
    [
      "cameras",
      device.cameras?.length ? t("Cameras ({count})", { count: device.cameras.length }) : t("Cameras"),
    ],
    ["files", t("Files")],
    ["memory", t("Memory")],
    ["details", t("Details")],
  ];
  const shown: Section =
    (section === "wire" && !wireTab) || (section === "label" && !labeling) ? "bot" : section;
  const fromMore = more.find(([id]) => id === shown);
  const link = ([id, label]: [Section, string]) => (
    <button
      key={id}
      type="button"
      role="tab"
      className="dp-section-link"
      aria-selected={shown === id}
      onClick={() => onSection(id)}
    >
      {label}
    </button>
  );
  return (
    <aside
      className="dp-side"
      data-nav={list ? "list" : "row"}
      aria-label={t("{name}'s agent and files", { name: device.label })}
    >
      {list ? (
        <div className="dp-sections" role="tablist" aria-orientation="vertical" aria-label={t("Sections")}>
          {main.map(link)}
          <span className="dp-sections-group">{t("More")}</span>
          {more.map(link)}
        </div>
      ) : (
        <div className="dp-tabs" role="tablist" aria-label={t("Sections")}>
          {main.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              className="dp-tab"
              aria-selected={shown === id}
              onClick={() => onSection(id)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            role="tab"
            className="dp-tab dp-tab-more"
            aria-selected={fromMore !== undefined}
            aria-haspopup="menu"
            onClick={(event) =>
              menu.below(
                event,
                more.map(([id, label]) => ({ label, run: () => onSection(id) })),
              )
            }
          >
            {fromMore ? fromMore[1] : t("More")} <span aria-hidden="true">▾</span>
          </button>
        </div>
      )}
      <div className="dp-section" data-section={shown}>
        {shown === "bot" && (
          <div className="segmented dp-bot-switch" role="tablist">
            {(
              [
                ["chat", t("Chat")],
                ["steps", t("Steps")],
              ] as const
            ).map(([id, label]) => (
              <label key={id} className="segment">
                <input
                  type="radio"
                  name={`bot-${device.id}`}
                  checked={botView === id}
                  onChange={() => onBotView(id)}
                />
                {label}
              </label>
            ))}
          </div>
        )}
        {shown === "bot" && botView === "chat" ? (
          <DeviceChat device={device} />
        ) : shown === "wire" ? (
          <Wire device={device} />
        ) : (
          <div className="dp-side-body">
            {shown === "bot" && (
              <>
                <LiveThinking target={target} />
                <DecisionLog items={items} />
              </>
            )}
            {shown === "status" && <DeviceStatus device={device} items={items} />}
            {shown === "worklog" && <DeviceWorklog device={device} stamp={stamp} />}
            {shown === "protocols" && <ProtocolCards device={device} />}
            {shown === "label" && <DeviceLabeling device={device} />}
            {shown === "cameras" && <DeviceCameras device={device} />}
            {shown === "files" && device.home && <Files device={device} />}
            {shown === "files" && !device.home && (
              <p className="muted">{t("This device has no home folder yet.")}</p>
            )}
            {shown === "memory" && device.home && <Memory device={device} stamp={stamp} />}
            {shown === "memory" && !device.home && <DeviceNotebook device={device} />}
            {shown === "details" && <DeviceDetail device={device} />}
          </div>
        )}
      </div>
    </aside>
  );
}

/** The board's state in one line of plain words, under its header: online, software, signal, faults. */
function StatusLine({ device }: { device: DeviceSummary }) {
  const now = useNow(30_000);
  const { deviceEvents } = useStore();
  // The signal of the last heartbeat this window heard, newer than the summary's.
  const heard = deviceEvents.get(device.id)?.findLast((e) => typeof e.data.rssi === "number");
  const rssi = (heard?.data.rssi as number | undefined) ?? device.info?.rssi;
  const parts = statusLine(
    { ...device, info: { ...device.info, ...(rssi === undefined ? {} : { rssi }) } },
    now,
  );
  return (
    <p className="dp-statusline">
      {parts.map((part) => (
        <span key={part.text} data-tone={part.tone}>
          {part.text}
        </span>
      ))}
    </p>
  );
}

/** Its name and other names, edited in place of the header's chips. */
function RenameForm({ device, onDone }: { device: DeviceSummary; onDone: () => void }) {
  const { request } = useStore();
  const [names, setNames] = useState({ label: device.label, aliases: device.aliases.join(", ") });
  const rename = useAction(
    () =>
      request({
        type: "device_rename",
        deviceId: device.id,
        label: names.label,
        aliases: names.aliases
          .split(",")
          .map((alias) => alias.trim())
          .filter(Boolean),
      }),
    onDone,
  );
  return (
    <form
      className="dp-rename"
      onSubmit={(event) => {
        event.preventDefault();
        if (names.label.trim()) void rename.trigger();
      }}
    >
      <input
        aria-label={t("Name")}
        value={names.label}
        onChange={(event) => setNames((now) => ({ ...now, label: event.target.value }))}
      />
      <input
        aria-label={t("Other names, separated by commas")}
        placeholder={t("Other names, comma separated")}
        value={names.aliases}
        onChange={(event) => setNames((now) => ({ ...now, aliases: event.target.value }))}
      />
      <button type="submit" className="button button-primary button-small" disabled={rename.busy}>
        {t("Save")}
      </button>
      <button type="button" className="button button-secondary button-small" onClick={onDone}>
        {t("Cancel")}
      </button>
      {rename.error && (
        <span className="inline-error" role="alert">
          {rename.error}
        </span>
      )}
    </form>
  );
}

/**
 * The board's state as chips (and, opened, its numbers), then the actions: "Check again" while it is offline,
 * the wire beside the rest (when the pane is wide enough) and a menu with the rest. Reset and Remove ask
 * first: the header's buttons turn into Reset (or Remove) and Keep. Rename edits its names in place of the
 * chips. The name is the pane's own title, with the device's face beside it.
 */
function Header({
  device,
  beside,
  wire,
  onWire,
  check,
  readings = false,
}: {
  device: DeviceSummary;
  beside: boolean;
  wire: boolean;
  onWire: (shown: boolean) => void;
  /** Reads its status again: "Check again" on an offline board. */
  check: { busy: boolean; error?: string; trigger: () => Promise<void> };
  /** Signal, uptime and last heard after the chips. */
  readings?: boolean;
}) {
  const { request } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const [asking, setAsking] = useState<"reset" | "remove">();
  const [renaming, setRenaming] = useState(false);
  const [pickingPort, setPickingPort] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  // Asking: the safe answer takes the focus (Enter keeps the board) and Escape answers it too, before the
  // Boxes board would take Escape as "back".
  useEffect(() => {
    if (!asking) return;
    keep.current?.focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setAsking(undefined);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [asking]);
  const chat = useAction(
    () => request({ type: "device_chat", deviceId: device.id }),
    (ack) => {
      if (ack.createdId) open({ page: "chat", chatId: ack.createdId }, "right");
    },
  );
  const reset = useAction(
    () => request({ type: "device_serial_reset", deviceId: device.id }),
    () => setAsking(undefined),
  );
  const remove = useAction(() => request({ type: "device_remove", deviceId: device.id }));
  const folder = useAction(() => request({ type: "device_home_open", deviceId: device.id }));
  // An offline board that still does not answer: said plainly, not as the request's timeout.
  const checked = check.error && (device.online ? check.error : t("Still no word · checked just now"));
  const error = chat.error ?? reset.error ?? remove.error ?? folder.error ?? checked;
  const entries: MenuEntry[] = [
    ...(device.online ? [{ label: t("Read status"), run: () => void check.trigger() }] : []),
    { label: t("Open its chat in a pane"), run: () => void chat.trigger() },
    ...(device.home && !servedRemotely
      ? [{ label: t("Open its folder"), run: () => void folder.trigger() }]
      : []),
    { label: t("Copy its id"), run: () => void navigator.clipboard?.writeText(device.id) },
    { label: t("Rename"), run: () => setRenaming(true) },
    ...(device.port && !servedRemotely
      ? [{ label: t("Change its USB port"), run: () => setPickingPort((now) => !now) }]
      : []),
    null,
    ...(device.port ? [{ label: t("Reset the board"), danger: true, run: () => setAsking("reset") }] : []),
    { label: t("Remove"), danger: true, run: () => setAsking("remove") },
  ];
  const job = device.job?.state === "running" ? device.job : undefined;
  return (
    <header className="dp-head">
      {renaming ? (
        <RenameForm device={device} onDone={() => setRenaming(false)} />
      ) : (
        <div className="dp-chips">
          <span className="dp-chip" data-on={device.online || undefined}>
            {device.online ? t("online") : t("offline")}
          </span>
          {device.port && (
            <span className="dp-chip" data-on={device.serialOpen || undefined} title={t("USB serial port")}>
              {device.port}
              {device.serialOpen ? "" : ` · ${t("closed")}`}
            </span>
          )}
          {device.info?.status?.stmError && (
            <span
              className="dp-chip"
              data-warn
              title={t("The STM32 did not answer: {error}", { error: device.info.status.stmError })}
            >
              {t("STM32 silent")}
            </span>
          )}
          <FaultChip device={device} />
          {job && (
            <span className="dp-chip dp-chip-job" data-on>
              {t("updating {stage}", { stage: job.stage })}
              {job.total ? ` ${Math.round(((job.done ?? 0) / job.total) * 100)} %` : ""}
            </span>
          )}
          {(!device.port || pickingPort) && <UsbPortPicker device={device} />}
          {readings && <Readings device={device} />}
        </div>
      )}
      {asking ? (
        <div className="dp-actions">
          {asking === "reset" ? (
            <button
              type="button"
              className="button button-danger button-small"
              title={t("Restarts the board through its USB port; what it was doing stops.")}
              disabled={reset.busy}
              onClick={() => void reset.trigger()}
            >
              {t("Reset {device}", { device: device.label })}
            </button>
          ) : (
            <button
              type="button"
              className="button button-danger button-small"
              title={t(
                "Removing deletes its key from the credential store. Its Telegram topic and chat stay.",
              )}
              disabled={remove.busy}
              onClick={() => void remove.trigger()}
            >
              {t("Remove {device}", { device: device.label })}
            </button>
          )}
          <button
            type="button"
            className="button button-secondary button-small"
            ref={keep}
            onClick={() => setAsking(undefined)}
          >
            {t("Keep")}
          </button>
        </div>
      ) : (
        <div className="dp-actions">
          {!device.online && (
            <button
              type="button"
              className="button button-primary button-small"
              title={t("Asks the board for its status; it answers if it is back")}
              disabled={check.busy}
              onClick={() => void check.trigger()}
            >
              {check.busy ? t("Checking…") : t("Check again")}
            </button>
          )}
          {beside && (
            <button
              type="button"
              className="button button-secondary button-small"
              aria-pressed={wire}
              title={
                wire ? t("Hide the wire and give the agent the pane") : t("Show the wire beside the agent")
              }
              onClick={() => onWire(!wire)}
            >
              {t("The wire")}
            </button>
          )}
          <button
            type="button"
            className="button button-secondary button-small dp-more"
            aria-label={t("More actions")}
            title={t("More actions")}
            onClick={(event) => menu.below(event, entries)}
          >
            ⋯
          </button>
        </div>
      )}
      {error && (
        <span className="inline-error dp-error" role="alert">
          {error}
        </span>
      )}
    </header>
  );
}

/**
 * The newest line on the wire (heartbeats left out), shown while the wire itself is hidden. It slides in as
 * each line arrives; a click opens the wire.
 */
function WireTicker({ device, onOpen }: { device: DeviceSummary; onOpen: () => void }) {
  const { deviceEvents, deviceSerial } = useStore();
  const event = deviceEvents.get(device.id)?.findLast((e) => e.name !== "heartbeat");
  const line = deviceSerial.get(device.id)?.at(-1);
  const latest =
    line && (!event || line.at >= event.at)
      ? { at: line.at, source: "usb", text: line.text }
      : event
        ? { at: event.at, source: "mqtt", text: `${event.name} ${JSON.stringify(event.data)}` }
        : undefined;
  if (!latest) return null;
  return (
    <button
      type="button"
      className="dp-ticker mono"
      title={t("Open the wire")}
      onClick={onOpen}
      key={`${latest.at}|${latest.text.length}`}
    >
      <span className="dp-line-at">{clock(latest.at)}</span>
      <span className="dp-line-src">{latest.source}</span>
      <span className="dp-ticker-text">{latest.text}</span>
    </button>
  );
}

/** A value kept per device in this browser (the open tab, whether the wire shows). */
function useRemembered<T extends string>(key: string, fallback: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      return (localStorage.getItem(key) as T | null) ?? fallback;
    } catch {
      return fallback;
    }
  });
  const set = (next: T) => {
    setValue(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // A private window keeps the choice for this view only.
    }
  };
  return [value, set];
}

/** The pane's size, followed as it is split, zoomed or the window resized. */
function usePaneSize(): [React.RefObject<HTMLDivElement | null>, { width: number; height: number }] {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1200, height: 900 });
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setSize((now) =>
        Math.abs(now.width - width) < 1 && Math.abs(now.height - height) < 1 ? now : { width, height },
      );
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

/**
 * How the pane lays out by its size, so one board alone and nine in a 3×3 wall both read well:
 * - `roomy`: the wire beside the tabs (when shown and the pane is wide enough);
 * - `glance`: the wire a tab of its own with its newest line on a ticker;
 * - `tight` (a short pane): the fault rows go too, the agent's line and the tabs keep the room.
 */
function tierOf(size: { width: number; height: number }) {
  const tier = size.height < 420 ? "tight" : size.width < 640 || size.height < 640 ? "glance" : "roomy";
  return { tier, beside: tier === "roomy" && size.width >= 900 };
}

export function DevicePane({ deviceId }: { deviceId: string }) {
  const { workspace, request } = useStore();
  const device = workspace?.devices.list.find((d) => d.id === deviceId);
  const hue = useDeviceHue(deviceId);
  const [ref, size] = usePaneSize();
  const [wire, setWire] = useRemembered<"shown" | "hidden">(`vidar.devicePane.wire.${deviceId}`, "shown");
  const [remembered, setSection] = useRemembered<string>(`vidar.devicePane.tab.${deviceId}`, "bot");
  const section = SECTION_OF[remembered] ?? "bot";
  const [botView, setBotView] = useRemembered<BotView>(
    `vidar.devicePane.bot.${deviceId}`,
    remembered === "agent" ? "steps" : "chat",
  );
  const target = useMemo<ConversationRef | undefined>(
    () => (device?.chatId ? { kind: "chat", id: device.chatId } : undefined),
    [device?.chatId],
  );
  const items = useTimeline(target);
  const check = useAction(() => request({ type: "device_refresh", deviceId }));
  if (!workspace) return null;
  if (!device)
    return (
      <div className="dp dp-missing" ref={ref}>
        <p className="muted">{t("This device was removed from Vidar.")}</p>
      </div>
    );
  const { tier, beside } = tierOf(size);
  const wireBeside = beside && wire === "shown";
  const wireOpen = wireBeside || section === "wire";
  // The bot's chat is open (the Wire section falls back to the Bot section while the wire stands beside): its
  // thread already shows what the agent said, and its composer is the one Send in sight.
  const chatOpen =
    (section === "bot" || (section === "wire" && wireBeside)) &&
    botView === "chat" &&
    device.chatId !== undefined;
  // The side's width: beside the wire it has its grid share (1 of 2.3), else the pane.
  const list = tier === "roomy" && (wireBeside ? size.width / 2.3 : size.width) >= 520;
  const showSteps = () => {
    setSection("bot");
    setBotView("steps");
  };
  return (
    <div
      className="dp"
      ref={ref}
      data-tier={tier}
      data-offline={device.online ? undefined : true}
      style={identityStyle(hue)}
    >
      <div className="dp-id">
        {/* While it is checked, an offline box wakes for a moment and looks around for its board. */}
        <DeviceFace device={device} size="large" mood={check.busy ? "on" : undefined} />
        <Header
          device={device}
          beside={beside}
          wire={wire === "shown"}
          onWire={(on) => setWire(on ? "shown" : "hidden")}
          check={check}
          readings
        />
        <StatusLine device={device} />
        <AgentNow device={device} items={items} said={!chatOpen} onSteps={showSteps} />
      </div>
      <div className="dp-top">
        <FaultList device={device} />
        {!wireOpen && (
          <WireTicker device={device} onOpen={() => (beside ? setWire("shown") : setSection("wire"))} />
        )}
      </div>
      <div className="dp-body" data-wire={wireBeside ? undefined : "hidden"}>
        {wireBeside && <Wire device={device} folded={chatOpen} />}
        <Side
          device={device}
          items={items}
          target={target}
          section={section}
          onSection={setSection}
          botView={botView}
          onBotView={setBotView}
          wireTab={!wireBeside}
          list={list}
        />
      </div>
    </div>
  );
}
