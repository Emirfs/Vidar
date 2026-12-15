/**
 * The Boxes place (ADR 0017): every ESP box as a card on a board, in columns by state (Sorunlu, Çevrimiçi,
 * Çevrimdışı) or by site. A card shows the box's face, its name and board, a sentence about its state, its
 * faults as red chips, a line of its temperature or signal over the last hours, when it was last heard, its
 * bot's current step and, on hover, a line to message its bot. Under the columns, "last 14 days": a strip per
 * box in 2-hour cells from its stored history (`device_history`). A box silent for a week stays offline, not
 * in trouble: a fault counts only while the box is online.
 *
 * Opening a box shows its own screen (`DevicePane`: Status, Bot, Work done, Protocols, Labeling and the rest)
 * inside the board, with "Boxes · Esc" back and the boxes' faces to switch between them. "Add a box" opens a
 * menu: add one, import a devices.json, or generate a key. Keys go to the service once and never come back,
 * except a generated one, shown here once to flash into the board.
 */
import type { DeviceHistory, DeviceSummary } from "@vidar/protocol";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useState } from "react";
import { DeviceFace } from "./BoxFace.tsx";
import {
  type BoxColumn,
  CELL_MINUTES,
  columnOf,
  historyNote,
  readingLabel,
  readingLine,
  readingValue,
  STRIP_DAYS,
  stripStart,
} from "./boxBoard.ts";
import { STATE_LABEL } from "./DeviceAgentPanel.tsx";
import { BOARD_TITLES } from "./DeviceDetail.tsx";
import { faultTitle } from "./DeviceFaults.tsx";
import { useDeviceHue } from "./DeviceIdentity.tsx";
import { DevicePane } from "./DevicePane.tsx";
import { UsbPanel } from "./DeviceUsb.tsx";
import { statusSentence } from "./deviceWords.ts";
import { Face, type Mood } from "./Face.tsx";
import { useField } from "./fieldData.ts";
import { locale, msg, t } from "./i18n.tsx";
import { ArrowUpIcon, BackIcon, ChevronIcon, PinIcon, PlusIcon, PreviewIcon } from "./icons.tsx";
import { useMenu } from "./menu.tsx";
import { useNav } from "./nav.tsx";
import { PageBack } from "./PageBack.tsx";
import { servedRemotely } from "./pwa.ts";
import { RolloutsPanel } from "./Rollouts.tsx";
import { useStore } from "./store.tsx";
import { stopwatch, timeAgo, useAction, useNow } from "./ui.tsx";

const KEY_HEX = /^[0-9a-fA-F]{64}$/;
/** How often the strips are read again while the board is open. */
const HISTORY_EVERY_MS = 5 * 60_000;
const GROUP_KEY = "vidar.boxes.group";
/** The opened box, kept for this window's session: the board remounts when the window crosses the phone width. */
const OPEN_KEY = "vidar.boxes.open";

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span className="inline-error" role="alert">
      {error}
    </span>
  ) : null;
}

type Form = "add" | "import" | "generate" | undefined;

/** Set by Ctrl+K "Add an ESP device…" until a Boxes page takes it, mounted already or about to be. */
let addRequested = false;
const ADD_EVENT = "vidar:add-device";

/** Opens the add form on the Boxes page that is (or is about to be) shown. */
export function requestAddDevice(): void {
  addRequested = true;
  window.dispatchEvent(new Event(ADD_EVENT));
}

function takeAddRequest(): boolean {
  const asked = addRequested;
  addRequested = false;
  return asked;
}

/** The box Ctrl+K asked to open, until the Boxes page takes the request. */
let openRequested: string | undefined;
const OPEN_EVENT = "vidar:open-device";

/** Opens a box on the Boxes page that is (or is about to be) shown. */
export function requestOpenDevice(deviceId: string): void {
  openRequested = deviceId;
  window.dispatchEvent(new Event(OPEN_EVENT));
}

function takeOpenRequest(): string | undefined {
  const asked = openRequested;
  openRequested = undefined;
  return asked;
}

/** The error of an action run elsewhere (Ctrl+K), until the Boxes page shows it over that box. */
let pendingError: { deviceId: string; error: string } | undefined;
const ERROR_EVENT = "vidar:device-error";

/** Opens the box on the Boxes page that is (or is about to be) shown, with `error` over it. */
export function showDeviceError(deviceId: string, error: string): void {
  pendingError = { deviceId, error };
  window.dispatchEvent(new Event(ERROR_EVENT));
}

function takeDeviceError(): { deviceId: string; error: string } | undefined {
  const error = pendingError;
  pendingError = undefined;
  return error;
}

function AddForm({ onDone }: { onDone: () => void }) {
  const { request } = useStore();
  const [form, setForm] = useState({ deviceId: "", label: "", keyHex: "" });
  const add = useAction(
    () => request({ type: "device_add", ...form }),
    () => {
      setForm({ deviceId: "", label: "", keyHex: "" });
      onDone();
    },
  );
  const valid = form.deviceId.trim() !== "" && form.label.trim() !== "" && KEY_HEX.test(form.keyHex.trim());
  return (
    <form
      className="esp-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) void add.trigger();
      }}
    >
      <div className="esp-fields">
        <label className="field">
          <span className="field-label">{t("Device id")}</span>
          <input
            value={form.deviceId}
            placeholder="fa-0123abcd"
            spellCheck={false}
            onChange={(event) => setForm((now) => ({ ...now, deviceId: event.target.value }))}
          />
        </label>
        <label className="field">
          <span className="field-label">{t("Name")}</span>
          <input
            value={form.label}
            placeholder={t("Office air conditioner")}
            onChange={(event) => setForm((now) => ({ ...now, label: event.target.value }))}
          />
        </label>
      </div>
      <label className="field">
        <span className="field-label">{t("Key (64 hex characters)")}</span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={form.keyHex}
          onChange={(event) => setForm((now) => ({ ...now, keyHex: event.target.value }))}
        />
        <span className="field-hint">
          {t(
            "The key the board was provisioned with. It goes to this computer's credential store and is never shown again.",
          )}
        </span>
      </label>
      <div className="row-actions">
        <button type="submit" className="button button-primary" disabled={!valid || add.busy}>
          {add.busy ? t("Adding…") : t("Add device")}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          {t("Cancel")}
        </button>
        <ErrorLine error={add.error} />
      </div>
    </form>
  );
}

function ImportForm({ onDone }: { onDone: () => void }) {
  const { request } = useStore();
  const [path, setPath] = useState("");
  const [added, setAdded] = useState<string[]>();
  const run = useAction(
    () => request({ type: "device_import", path }),
    (ack) => setAdded(ack.deviceIds ?? []),
  );
  return (
    <form
      className="esp-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (path.trim()) void run.trigger();
      }}
    >
      <label className="field">
        <span className="field-label">{t("Path of a devices.json on this computer")}</span>
        <input
          value={path}
          placeholder="~/devices/devices.json"
          spellCheck={false}
          disabled={servedRemotely}
          onChange={(event) => setPath(event.target.value)}
        />
        <span className="field-hint">
          {servedRemotely
            ? t("Files are imported only from the app on the computer Vidar runs on.")
            : t("Every device in it is added or updated; its keys go straight to the credential store.")}
        </span>
      </label>
      {added && <p className="field-hint">{t("Imported {ids}.", { ids: added.join(", ") })}</p>}
      <div className="row-actions">
        <button
          type="submit"
          className="button button-primary"
          disabled={!path.trim() || run.busy || servedRemotely}
        >
          {run.busy ? t("Importing…") : t("Import")}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          {added ? t("Done") : t("Cancel")}
        </button>
        <ErrorLine error={run.error} />
      </div>
    </form>
  );
}

function GenerateForm({ onDone }: { onDone: () => void }) {
  const { request } = useStore();
  const [label, setLabel] = useState("");
  const [made, setMade] = useState<{ id: string; key: string }>();
  const [copied, setCopied] = useState(false);
  const run = useAction(
    () => request({ type: "device_generate", label }),
    (ack) => {
      if (ack.createdId && ack.deviceKey) setMade({ id: ack.createdId, key: ack.deviceKey });
    },
  );
  if (made)
    return (
      <div className="esp-form">
        <p className="esp-warning" role="alert">
          {t(
            "Flash this key into the board now. Vidar keeps it only in the credential store and will not show it again.",
          )}
        </p>
        <dl className="details">
          <dt>{t("Device id")}</dt>
          <dd className="num">{made.id}</dd>
          <dt>{t("Key")}</dt>
          <dd className="num esp-key">{made.key}</dd>
        </dl>
        <div className="row-actions">
          <button
            type="button"
            className="button button-secondary"
            onClick={() => void navigator.clipboard.writeText(made.key).then(() => setCopied(true))}
          >
            {copied ? t("Copied") : t("Copy key")}
          </button>
          <button type="button" className="button button-primary" onClick={onDone}>
            {t("I have saved it")}
          </button>
        </div>
      </div>
    );
  return (
    <form
      className="esp-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (label.trim()) void run.trigger();
      }}
    >
      <label className="field">
        <span className="field-label">{t("Name of the new board")}</span>
        <input value={label} onChange={(event) => setLabel(event.target.value)} />
        <span className="field-hint">
          {t("Vidar makes a new id and a random key for a board you are about to provision.")}
        </span>
      </label>
      <div className="row-actions">
        <button type="submit" className="button button-primary" disabled={!label.trim() || run.busy}>
          {run.busy ? t("Generating…") : t("Generate")}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          {t("Cancel")}
        </button>
        <ErrorLine error={run.error} />
      </div>
    </form>
  );
}

const COLUMNS: { id: BoxColumn; label: string }[] = [
  { id: "fault", label: msg("With a fault") },
  { id: "online", label: msg("Online") },
  { id: "offline", label: msg("Offline") },
];

/** The face a box's bot wears for its state. */
const BOT_MOOD: Record<DeviceSummary["agent"]["state"], Mood> = {
  off: "asleep",
  paused: "asleep",
  listening: "awake",
  slowed: "awake",
  thinking: "busy",
  acting: "busy",
  waiting: "waiting",
  offline: "offline",
};

/** The state as a pill on the card's head. */
function StatePill({ column }: { column: BoxColumn }) {
  return (
    <span className="hc-pill bx-pill" data-column={column}>
      {column !== "offline" && <i className="hc-dot" />}
      {column === "fault" ? t("with a fault") : column === "online" ? t("online") : t("offline")}
    </span>
  );
}

/**
 * A small line of numbers by time (at least two points); the newest value is the dot while the box is
 * online, and the line is dashed once it is silent.
 */
function Spark({ points, live }: { points: readonly { at: number; value: number }[]; live: boolean }) {
  const first = points[0] as { at: number; value: number };
  const last = points.at(-1) as { at: number; value: number };
  const values = points.map((p) => p.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const x = (at: number) => 1 + ((at - first.at) / (last.at - first.at || 1)) * 118;
  const y = (value: number) => (high === low ? 13 : 23 - ((value - low) / (high - low)) * 19);
  const line = points
    .map((p, i) => `${i ? "L" : "M"}${x(p.at).toFixed(1)} ${y(p.value).toFixed(1)}`)
    .join("");
  return (
    <svg className="bx-spark" data-live={live || undefined} viewBox="0 0 120 26" aria-hidden="true">
      <path
        className="bx-spark-area"
        d={`${line}L${x(last.at).toFixed(1)} 26L${x(first.at).toFixed(1)} 26Z`}
      />
      <path className="bx-spark-line" d={line} />
      {live && <circle cx={x(last.at)} cy={y(last.value)} r="2.4" />}
    </svg>
  );
}

/** A line to the box's bot from its card; it goes to the box's chat, made first if there is none yet. */
function BoxMessage({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const [text, setText] = useState("");
  const send = useAction(
    async (message: string) => {
      let chatId = device.chatId;
      if (!chatId) {
        const made = await request({ type: "device_chat", deviceId: device.id });
        if (!made.ok || !made.createdId) return made;
        chatId = made.createdId;
      }
      return request({ type: "chat_send", chatId, text: message });
    },
    () => setText(""),
  );
  const label = t("Message {name}", { name: device.label });
  return (
    <form
      className="hc-mini"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) void send.trigger(text.trim());
      }}
    >
      <input
        value={text}
        placeholder={label}
        aria-label={label}
        disabled={send.busy}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="hc-send" disabled={send.busy || !text.trim()} title={t("Send")}>
        <ArrowUpIcon />
      </button>
      <ErrorLine error={send.error} />
    </form>
  );
}

/** What the box's bot does now: its turn's last step and its time, else its state and goal. */
function BotLine({ device, now }: { device: DeviceSummary; now: number }) {
  const { workspace } = useStore();
  const hue = useDeviceHue(device.id);
  const { agent } = device;
  if (!agent.enabled) return null;
  const turn = device.chatId ? workspace?.chats.find((c) => c.id === device.chatId)?.turn : undefined;
  const step = turn?.steps.at(-1);
  const busy = turn !== undefined || agent.state === "thinking" || agent.state === "acting";
  const detail = step?.input ?? (agent.goalState === "active" ? agent.goal : undefined);
  return (
    <span className="hc-line bx-bot" data-running={busy || undefined}>
      <Face
        hue={hue}
        mood={busy ? "busy" : BOT_MOOD[agent.state]}
        seed={agent.botId ?? device.id}
        size="xs"
      />
      <b>{step?.name ?? t(STATE_LABEL[agent.state])}</b>
      {detail && (
        <span className="bx-bot-detail" title={detail}>
          {detail}
        </span>
      )}
      {turn && <span className="hc-end num">{stopwatch(now - Date.parse(turn.startedAt))}</span>}
    </span>
  );
}

/** A box's card: a click anywhere but its message line opens the box. */
function BoxCard({
  device,
  about,
  history,
  now,
  onOpen,
}: {
  device: DeviceSummary;
  about: string;
  history: DeviceHistory | undefined;
  now: number;
  onOpen: (deviceId: string) => void;
}) {
  const { deviceEvents } = useStore();
  const column = columnOf(device);
  const live = deviceEvents.get(device.id) ?? [];
  const line = readingLine(history?.reading, live);
  const latest = line?.points.at(-1);
  const faults = device.online ? (device.info?.faults ?? []) : [];
  const stmError = device.online ? device.info?.status?.stmError : undefined;
  return (
    <section className="hc-card bx-card" data-column={column} aria-label={device.label}>
      <button type="button" className="bx-open-card" onClick={() => onOpen(device.id)}>
        <span className="hc-head">
          <DeviceFace device={device} />
          <span className="hc-who">
            <b title={device.label}>{device.label}</b>
            <span title={about}>{about}</span>
          </span>
          <StatePill column={column} />
        </span>
        <span className="hc-body bx-body">
          <span className="bx-say">{statusSentence(device, now)}</span>
          {(faults.length > 0 || stmError) && (
            <span className="bx-faults">
              {faults.map((fault) => (
                <span key={fault.code} className="bx-fault" title={fault.detail ?? fault.code}>
                  <i className="hc-dot" />
                  {faultTitle(fault)}
                </span>
              ))}
              {stmError && (
                <span className="bx-fault" title={stmError}>
                  <i className="hc-dot" />
                  {t("STM32 silent")}
                </span>
              )}
            </span>
          )}
          <span className="bx-reading">
            {line && latest && (
              <>
                <span className="bx-reading-name">{readingLabel(line.name)}</span>
                <Spark points={line.points} live={device.online} />
                <b className="num">{readingValue(line.name, latest.value)}</b>
              </>
            )}
            <span className="bx-heard num" title={t("Last heard")}>
              <i />
              {device.lastSeen ? timeAgo(device.lastSeen, now) : t("never seen")}
            </span>
          </span>
          <BotLine device={device} now={now} />
        </span>
      </button>
      <BoxMessage device={device} />
    </section>
  );
}

/** The last 14 days: one strip per box in 2-hour cells, a click opens the box. */
function HistoryStrips({
  devices,
  histories,
  from,
  onOpen,
}: {
  devices: readonly DeviceSummary[];
  histories: ReadonlyMap<string, DeviceHistory>;
  from: number;
  onOpen: (deviceId: string) => void;
}) {
  const cells = Math.max(0, ...[...histories.values()].map((h) => h.cells.length));
  if (cells === 0) return null;
  const week = new Date(from);
  week.setDate(week.getDate() + 7);
  const day = (date: Date) => date.toLocaleDateString(locale(), { day: "numeric", month: "short" });
  // Where a week after the start falls on the strip.
  const weekAt = (7 * 24 * 60) / CELL_MINUTES / cells;
  return (
    <section className="bx-history" aria-label={t("Last {days} days", { days: STRIP_DAYS })}>
      <header className="bx-history-head">
        <b>{t("Last {days} days", { days: STRIP_DAYS })}</b>
        <span className="bx-legend">
          <i data-cell="on" />
          {t("online")}
          <i data-cell="fault" />
          {t("fault")}
          <i data-cell="flap" />
          {t("came and went")}
          <i data-cell="off" />
          {t("no word")}
        </span>
      </header>
      {devices.map((device) => {
        const history = histories.get(device.id);
        const note = historyNote(device, history);
        return (
          <button key={device.id} type="button" className="bx-history-row" onClick={() => onOpen(device.id)}>
            <DeviceFace device={device} size="xs" />
            <span className="bx-history-name">{device.label}</span>
            <span className="bx-strip">
              {(history?.cells ?? []).map((cell, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a cell is its place in the strip.
                <i key={index} data-cell={cell} />
              ))}
            </span>
            <span className="bx-history-note" data-tone={note.tone}>
              {note.text}
            </span>
          </button>
        );
      })}
      <div className="bx-history-row bx-history-axis" aria-hidden="true">
        <span className="bx-history-name" />
        <span className="bx-strip">
          <em style={{ left: 0 }}>{day(new Date(from))}</em>
          <em style={{ left: `${(weekAt * 100).toFixed(2)}%` }}>{day(week)}</em>
          <em style={{ right: 0 }}>{t("today")}</em>
        </span>
        <span className="bx-history-note" />
      </div>
    </section>
  );
}

/** Every box's strip and reading, read when the board opens, when a box comes or goes, and every 5 minutes. */
function useHistories(devices: readonly DeviceSummary[]) {
  const { request } = useStore();
  const [state, setState] = useState<{ from: number; rows: ReadonlyMap<string, DeviceHistory> }>({
    from: stripStart(Date.now()).getTime(),
    rows: new Map(),
  });
  const key = devices.map((d) => `${d.id}:${columnOf(d)}`).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the boxes and their states.
  useEffect(() => {
    let mounted = true;
    const load = () => {
      const from = stripStart(Date.now());
      void request({ type: "device_history", from: from.toISOString(), cellMinutes: CELL_MINUTES }).then(
        (ack) => {
          if (mounted && ack.ok)
            setState({
              from: from.getTime(),
              rows: new Map((ack.deviceHistory ?? []).map((h) => [h.deviceId, h])),
            });
        },
      );
    };
    load();
    const timer = window.setInterval(load, HISTORY_EVERY_MS);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [request, key]);
  return state;
}

type Group = "state" | "site";

/** The opened box: back to the board, the boxes' faces to switch, and the box's own screen. */
function OpenedBox({
  device,
  devices,
  notice,
  onOpen,
  onClose,
}: {
  device: DeviceSummary;
  devices: readonly DeviceSummary[];
  notice: string | undefined;
  onOpen: (deviceId: string) => void;
  onClose: () => void;
}) {
  const { open } = useNav();
  // Escape goes back, unless something inside took it (a question, a menu) or it was typed in a field.
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        target?.closest("input, textarea, select, [contenteditable='true'], [role='menu'], dialog")
      )
        return;
      onClose();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [onClose]);
  return (
    <div className="bx-opened">
      <div className="bx-opened-bar">
        <button type="button" className="button button-secondary bx-back" onClick={onClose}>
          <BackIcon />
          {t("Boxes")}
          <kbd>Esc</kbd>
        </button>
        <div className="bx-switch" role="tablist" aria-label={t("Boxes")}>
          {devices.map((other) => (
            <button
              key={other.id}
              type="button"
              role="tab"
              className="bx-switch-box"
              aria-selected={other.id === device.id}
              title={other.label}
              onClick={() => onOpen(other.id)}
            >
              <DeviceFace device={other} size="small" />
              <span>{other.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="button button-secondary bx-watch"
          title={t("Opens this device live in a pane beside this one")}
          onClick={(event) =>
            open({ page: "device", deviceId: device.id }, event.ctrlKey || event.metaKey ? "tab" : "right")
          }
        >
          <PreviewIcon />
          {t("Watch")}
        </button>
      </div>
      {notice && (
        <p className="bx-notice">
          <ErrorLine error={notice} />
        </p>
      )}
      <div className="bx-opened-pane">
        <DevicePane key={device.id} deviceId={device.id} />
      </div>
    </div>
  );
}

/** The board's columns: by state, or one per site with the boxes without one last. */
function useColumns(devices: readonly DeviceSummary[], group: Group) {
  const { field } = useField();
  return useMemo(() => {
    if (group === "state")
      return COLUMNS.map((column) => ({
        id: column.id,
        label: t(column.label),
        column: column.id as BoxColumn | undefined,
        boxes: devices.filter((device) => columnOf(device) === column.id),
      }));
    const siteOf = (device: DeviceSummary) => field.boxes.find((b) => b.deviceId === device.id)?.siteId;
    const sites = field.sites.filter((site) => devices.some((device) => siteOf(device) === site.id));
    const without = devices.filter((device) => !sites.some((site) => site.id === siteOf(device)));
    return [
      ...sites.map((site) => ({
        id: site.id,
        label: site.name,
        column: undefined,
        boxes: devices.filter((device) => siteOf(device) === site.id),
      })),
      ...(without.length > 0 ? [{ id: "", label: t("No site"), column: undefined, boxes: without }] : []),
    ];
  }, [devices, group, field]);
}

/** The opened box: a Ctrl+K request first, else the one this window had open. */
function useOpened(): [string | undefined, (deviceId: string | undefined) => void] {
  const [opened, setOpened] = useState<string | undefined>(() => {
    const asked = takeOpenRequest();
    if (asked) return asked;
    try {
      return sessionStorage.getItem(OPEN_KEY) ?? undefined;
    } catch {
      return undefined;
    }
  });
  const set = (deviceId: string | undefined) => {
    setOpened(deviceId);
    try {
      if (deviceId) sessionStorage.setItem(OPEN_KEY, deviceId);
      else sessionStorage.removeItem(OPEN_KEY);
    } catch {
      // A private window keeps it for this view only.
    }
  };
  return [opened, set];
}

function useGroup(): [Group, (group: Group) => void] {
  const [group, setGroup] = useState<Group>(() => {
    try {
      return localStorage.getItem(GROUP_KEY) === "site" ? "site" : "state";
    } catch {
      return "state";
    }
  });
  const set = (next: Group) => {
    setGroup(next);
    try {
      localStorage.setItem(GROUP_KEY, next);
    } catch {
      // A private window keeps the choice for this view only.
    }
  };
  return [group, set];
}

/** What a card says the box is: its board and what it drives, else its id. */
function useAbout() {
  const { field } = useField();
  return (device: DeviceSummary) => {
    const board = device.info?.board;
    const system = field.boxes.find((b) => b.deviceId === device.id)?.system;
    return [system, board && t(BOARD_TITLES[board])].filter(Boolean).join(" · ") || device.id;
  };
}

export function DevicesPage() {
  const { workspace } = useStore();
  const { openGrid } = useNav();
  const menu = useMenu();
  const now = useNow(5_000);
  const [form, setForm] = useState<Form>(() => (takeAddRequest() ? "add" : undefined));
  const [openId, setOpenId] = useOpened();
  const [notice, setNotice] = useState<{ deviceId: string; error: string } | undefined>(takeDeviceError);
  const [group, setGroup] = useGroup();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the opener writes the same state and key each render.
  useEffect(() => {
    const onAdd = () => {
      if (takeAddRequest()) {
        setOpenId(undefined);
        setForm("add");
      }
    };
    const onOpen = () => {
      const asked = takeOpenRequest();
      if (asked) setOpenId(asked);
    };
    const onError = () => {
      const error = takeDeviceError();
      if (!error) return;
      setNotice(error);
      setOpenId(error.deviceId);
    };
    window.addEventListener(ADD_EVENT, onAdd);
    window.addEventListener(OPEN_EVENT, onOpen);
    window.addEventListener(ERROR_EVENT, onError);
    return () => {
      window.removeEventListener(ADD_EVENT, onAdd);
      window.removeEventListener(OPEN_EVENT, onOpen);
      window.removeEventListener(ERROR_EVENT, onError);
    };
  }, []);
  const devices = workspace?.devices.list ?? [];
  const brokers = workspace?.devices.brokers ?? [];
  const histories = useHistories(devices);
  const columns = useColumns(devices, group);
  const about = useAbout();
  const opened = devices.find((device) => device.id === openId);
  if (opened)
    return (
      <OpenedBox
        device={opened}
        devices={devices}
        notice={notice?.deviceId === opened.id ? notice.error : undefined}
        onOpen={setOpenId}
        onClose={() => {
          setOpenId(undefined);
          setNotice(undefined);
        }}
      />
    );
  const connected = brokers.filter((broker) => broker.state === "connected").length;
  const online = devices.filter((device) => device.online).length;
  const troubled = devices.filter((device) => columnOf(device) === "fault").length;
  const done = () => setForm(undefined);

  return (
    <div className="pane-scroll pane-page">
      <div className="canvas-inner bx-page">
        <header className="hc-board-head bx-head">
          <PageBack />
          <h1>{t("Boxes")}</h1>
          <span className="hc-sum">
            {devices.length > 0 &&
              t("{online}/{total} online · {faults} with a fault · {connected}/{brokers} brokers", {
                online,
                total: devices.length,
                faults: troubled,
                connected,
                brokers: brokers.length,
              })}
          </span>
          {devices.length > 0 && (
            <>
              <div className="segmented bx-group" role="radiogroup" aria-label={t("Columns")}>
                {(
                  [
                    ["state", t("By state")],
                    ["site", t("By site")],
                  ] as const
                ).map(([id, label]) => (
                  <label key={id} className="segment">
                    <input
                      type="radio"
                      name="boxes-group"
                      checked={group === id}
                      onChange={() => setGroup(id)}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <button
                type="button"
                className="button button-secondary bx-head-button"
                title={t("Opens every device live in a new tab, side by side")}
                onClick={() => openGrid(devices.map((device) => ({ page: "device", deviceId: device.id })))}
              >
                <PreviewIcon />
                {t("Watch all")}
              </button>
              {devices.some((device) => device.cameras?.length) && (
                <button
                  type="button"
                  className="button button-secondary bx-head-button"
                  title={t("Opens every device camera in a new tab, side by side")}
                  onClick={() =>
                    openGrid(
                      devices.flatMap((device) =>
                        (device.cameras ?? []).map((_, camera) => ({
                          page: "camera" as const,
                          deviceId: device.id,
                          camera,
                        })),
                      ),
                    )
                  }
                >
                  {t("Watch cameras")}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="button button-secondary bx-head-button"
            aria-haspopup="menu"
            onClick={(event) =>
              menu.below(event, [
                { label: t("Add a device"), run: () => setForm("add") },
                { label: t("Import devices.json"), run: () => setForm("import") },
                { label: t("Generate a key"), run: () => setForm("generate") },
              ])
            }
          >
            <PlusIcon />
            {t("Add a box")}
            <ChevronIcon />
          </button>
        </header>

        {form && (
          <section className="panel" aria-label={t("Add devices")}>
            {form === "add" ? (
              <AddForm onDone={done} />
            ) : form === "import" ? (
              <ImportForm onDone={done} />
            ) : (
              <GenerateForm onDone={done} />
            )}
          </section>
        )}

        {devices.length === 0 ? (
          !form && (
            <section className="panel" aria-label={t("No devices")}>
              <div className="empty">
                <strong>{t("No device yet.")}</strong>
                <span className="muted">
                  {t(
                    "An ESP device is a small board (an ESP32) at a site anywhere. It connects out to a public MQTT broker over the internet, and every message to and from it is encrypted with its own key, so no port or tunnel is needed. These are the same boards Hermes talks to; they need no new firmware. Add one with its id and key, or import the devices.json you already have.",
                  )}
                </span>
                <div className="row-actions esp-empty-actions">
                  <button type="button" className="button button-primary" onClick={() => setForm("add")}>
                    {t("Add a device")}
                  </button>
                  <button type="button" className="button button-secondary" onClick={() => setForm("import")}>
                    {t("Import devices.json")}
                  </button>
                </div>
              </div>
            </section>
          )
        ) : (
          <>
            <div className="hc-lanes bx-lanes" style={{ "--bx-columns": columns.length } as CSSProperties}>
              {columns.map((column) => (
                <Lane key={column.id} label={column.label} column={column.column} count={column.boxes.length}>
                  {column.boxes.map((device) => (
                    <BoxCard
                      key={device.id}
                      device={device}
                      about={about(device)}
                      history={histories.rows.get(device.id)}
                      now={now}
                      onOpen={setOpenId}
                    />
                  ))}
                </Lane>
              ))}
            </div>
            <HistoryStrips
              devices={devices}
              histories={histories.rows}
              from={histories.from}
              onOpen={setOpenId}
            />
            <UsbPanel />
            <div className="panel">
              <RolloutsPanel />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Lane({
  label,
  column,
  count,
  children,
}: {
  label: string;
  column: BoxColumn | undefined;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="hc-lane bx-lane" aria-label={label}>
      <h2 className="hc-lane-head bx-lane-head" data-column={column}>
        {column ? <i className="hc-dot" /> : <PinIcon />}
        {label}
        <span className="num">{count}</span>
      </h2>
      {children}
      {count === 0 && <p className="bx-empty">{t("No box here")}</p>}
    </section>
  );
}
