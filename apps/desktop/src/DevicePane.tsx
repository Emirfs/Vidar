/**
 * One device, watched live in a pane of its own (ADR 0035 phase 4): several devices sit side by side or in a
 * grid (the device wall), so nothing needs a tab switch. A pane shows:
 * - its numbers with small charts (signal and whatever else its heartbeats count);
 * - the wire: MQTT events and the lines on its USB serial port, filtered or paused, with a line to send;
 * - its bot: state, live thinking and every step;
 * - its home folder: the memory, today's journal, protocols and files.
 */
import type { DeviceEventRecord, DeviceSummary, HomeFile, HomeFileContent } from "@vidar/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AgentStateBadge,
  type ConversationRef,
  DecisionLog,
  LiveThinking,
  ProtocolCards,
  useTimeline,
} from "./DeviceAgentPanel.tsx";
import { DeviceCameras } from "./DeviceCameras.tsx";
import { UsbPortPicker } from "./DeviceUsb.tsx";
import { t } from "./i18n.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

/** Fields of an event that are bookkeeping, not telemetry. */
const NOT_TELEMETRY = new Set(["seq", "t", "boot_count", "rom_reset", "idf_reset", "uptime_ms", "rssi"]);
/** How far back the charts reach. */
const CHART_MS = 6 * 60 * 60_000;
const WIRE_SHOWN = 800;

type WireSource = "all" | "mqtt" | "usb";
type SideTab = "agent" | "memory" | "files" | "protocols" | "cameras";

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

function Telemetry({ device }: { device: DeviceSummary }) {
  const now = useNow(15_000);
  const series = useTelemetry(device);
  const rssi = series.get("rssi") ?? [];
  const others = [...series.entries()].filter(([name]) => name !== "rssi").slice(0, 3);
  const info = device.info;
  // Uptime at the last message, carried forward while the board stays online.
  const uptime =
    info?.uptimeMs !== undefined && device.lastSeen
      ? info.uptimeMs + (device.online ? now - Date.parse(device.lastSeen) : 0)
      : undefined;
  const signal = rssi.at(-1)?.value ?? info?.rssi;
  return (
    <div className="dp-tiles">
      <div className="dp-tile" data-weak={signal !== undefined && signal < -80 ? true : undefined}>
        <span className="dp-tile-name">{t("Signal")}</span>
        <span className="dp-tile-value">{signal === undefined ? "—" : `${signal} dBm`}</span>
        <Sparkline points={rssi} />
      </div>
      <div className="dp-tile">
        <span className="dp-tile-name">{t("Uptime")}</span>
        <span className="dp-tile-value">{uptime === undefined ? "—" : duration(uptime)}</span>
        <span className="dp-tile-note muted">
          {info?.bootCount !== undefined ? t("boot #{count}", { count: info.bootCount }) : ""}
          {info?.idfReset !== undefined ? ` · ${t("reset {code}", { code: info.idfReset })}` : ""}
        </span>
      </div>
      {others.map(([name, points]) => (
        <div className="dp-tile" key={name}>
          <span className="dp-tile-name mono">{name}</span>
          <span className="dp-tile-value">{points.at(-1)?.value.toLocaleString()}</span>
          <Sparkline points={points} />
        </div>
      ))}
      <div className="dp-tile">
        <span className="dp-tile-name">{t("Last heard")}</span>
        <span className="dp-tile-value">{device.lastSeen ? timeAgo(device.lastSeen, now) : t("never")}</span>
        <span className="dp-tile-note muted">
          {[info?.firmware && `fw ${info.firmware}`, info?.ssid].filter(Boolean).join(" · ")}
        </span>
      </div>
    </div>
  );
}

/** MQTT events and serial lines in one stream, newest at the bottom; paused, filtered, with a line to send. */
function Wire({ device }: { device: DeviceSummary }) {
  const { deviceEvents, deviceSerial, request } = useStore();
  const [source, setSource] = useState<WireSource>("all");
  const [heartbeats, setHeartbeats] = useState(false);
  const [filter, setFilter] = useState("");
  const [paused, setPaused] = useState<readonly WireItem[]>();
  const [earlier, setEarlier] = useState<readonly WireItem[]>([]);
  const [replies, setReplies] = useState<readonly WireItem[]>([]);
  const [line, setLine] = useState("");
  const [via, setVia] = useState<"usb" | "mqtt">(device.port ? "usb" : "mqtt");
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
    <section className="dp-wire" aria-label={t("Wire")}>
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
          {t("Home")}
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
            <span className="mono">{open}</span>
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
                <span className="mono">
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

function Side({ device }: { device: DeviceSummary }) {
  const [tab, setTab] = useState<SideTab>("agent");
  const target = useMemo<ConversationRef | undefined>(
    () => (device.chatId ? { kind: "chat", id: device.chatId } : undefined),
    [device.chatId],
  );
  const items = useTimeline(target);
  // A new step of the bot may have changed its memory or journal.
  const stamp = items.length;
  const tabs: [SideTab, string][] = [
    ["agent", t("Agent")],
    ["memory", t("Memory")],
    ["files", t("Files")],
    [
      "protocols",
      device.protocolCards > 0 ? t("Protocols ({count})", { count: device.protocolCards }) : t("Protocols"),
    ],
    [
      "cameras",
      device.cameras?.length ? t("Cameras ({count})", { count: device.cameras.length }) : t("Cameras"),
    ],
  ];
  return (
    <aside className="dp-side" aria-label={t("{name}'s agent and files", { name: device.label })}>
      <div className="segmented" role="tablist">
        {tabs.map(([id, label]) => (
          <label key={id} className="segment">
            <input type="radio" name={`side-${device.id}`} checked={tab === id} onChange={() => setTab(id)} />
            {label}
          </label>
        ))}
      </div>
      <div className="dp-side-body">
        {tab === "agent" && (
          <>
            <div className="dp-agent-state">
              <AgentStateBadge device={device} />
              {device.agent.goal && device.agent.goalState === "active" && (
                <span className="muted" title={device.agent.goal}>
                  {t("Goal: {goal}", { goal: device.agent.goal })}
                </span>
              )}
            </div>
            <LiveThinking target={target} />
            <DecisionLog items={items} />
          </>
        )}
        {tab === "memory" && device.home && <Memory device={device} stamp={stamp} />}
        {tab === "files" && device.home && <Files device={device} />}
        {(tab === "memory" || tab === "files") && !device.home && (
          <p className="muted">{t("This device has no home folder yet.")}</p>
        )}
        {tab === "protocols" && <ProtocolCards device={device} />}
        {tab === "cameras" && <DeviceCameras device={device} />}
      </div>
    </aside>
  );
}

function Header({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const { open } = useNav();
  const chat = useAction(
    () => request({ type: "device_chat", deviceId: device.id }),
    (ack) => {
      if (ack.createdId) open({ page: "chat", chatId: ack.createdId }, "right");
    },
  );
  const reset = useAction(() => request({ type: "device_serial_reset", deviceId: device.id }));
  const refresh = useAction(() => request({ type: "device_refresh", deviceId: device.id }));
  const folder = useAction(() => request({ type: "device_home_open", deviceId: device.id }));
  const error = chat.error ?? reset.error ?? refresh.error ?? folder.error;
  return (
    <header className="dp-head">
      <span className="esp-dot" data-online={device.online || undefined} aria-hidden="true" />
      <div className="dp-title">
        <strong>{device.label}</strong>
        <span className="muted mono">{device.id}</span>
      </div>
      <span className="dp-chip" data-on={device.online || undefined}>
        {device.online ? t("online") : t("offline")}
      </span>
      {device.port && (
        <span className="dp-chip" data-on={device.serialOpen || undefined} title={t("USB serial port")}>
          {device.port}
          {device.serialOpen ? "" : ` · ${t("closed")}`}
        </span>
      )}
      {device.job && device.job.state === "running" && (
        <span className="dp-chip" data-on>
          {t("updating {stage}", { stage: device.job.stage })}
          {device.job.total ? ` ${Math.round(((device.job.done ?? 0) / device.job.total) * 100)} %` : ""}
        </span>
      )}
      <div className="dp-actions">
        {!device.port && <UsbPortPicker device={device} />}
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => void chat.trigger()}
        >
          {t("Chat")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={!device.online || refresh.busy}
          onClick={() => void refresh.trigger()}
        >
          {t("Read status")}
        </button>
        {device.port && (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => void reset.trigger()}
          >
            {t("Reset")}
          </button>
        )}
        {device.home && !servedRemotely && (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => void folder.trigger()}
          >
            {t("Folder")}
          </button>
        )}
      </div>
      {error && (
        <span className="inline-error dp-error" role="alert">
          {error}
        </span>
      )}
    </header>
  );
}

export function DevicePane({ deviceId }: { deviceId: string }) {
  const { workspace } = useStore();
  const device = workspace?.devices.list.find((d) => d.id === deviceId);
  if (!workspace) return null;
  if (!device)
    return (
      <div className="dp dp-missing">
        <p className="muted">{t("This device was removed from Vidar.")}</p>
      </div>
    );
  return (
    <div className="dp">
      <Header device={device} />
      <Telemetry device={device} />
      <div className="dp-body">
        <Wire device={device} />
        <Side device={device} />
      </div>
    </div>
  );
}
