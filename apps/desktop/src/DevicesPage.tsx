/**
 * ESP devices (ADR 0017): boards anywhere on the internet that reach Vidar through public MQTT brokers,
 * the same ESP32 field devices Hermes talks to. Each row shows whether the board is live, what it said about
 * itself in its last `online` event and its Telegram topic. "Watch" opens a board live in a pane beside this
 * one; the row's ⋯ holds its chat, rename, remove and "Details", which opens everything else about it under
 * the row (`DeviceDetail.tsx`): status, commands, the OLED, Wi-Fi, camera, arm and firmware. "Add" above the
 * list opens a menu: add one, import a devices.json, or generate a key. Keys go to the service once and never
 * come back, except a generated one, shown here once to flash into the board.
 */
import type { DeviceEvent, DeviceSummary } from "@vidar/protocol";
import { useEffect, useState } from "react";
import { AgentStateBadge } from "./DeviceAgentPanel.tsx";
import { DeviceDetail } from "./DeviceDetail.tsx";
import { DevicePlaceLine } from "./DeviceIdentity.tsx";
import { UsbPanel, UsbPortPicker } from "./DeviceUsb.tsx";
import { msg, t } from "./i18n.tsx";
import { ChevronIcon } from "./icons.tsx";
import { useMenu } from "./menu.tsx";
import { useNav } from "./nav.tsx";
import { servedRemotely } from "./pwa.ts";
import { RolloutsPanel } from "./Rollouts.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

const KEY_HEX = /^[0-9a-fA-F]{64}$/;
/** Events that only say the board is alive; the row's "last seen" already tells that. */
const LIVENESS = new Set(["online", "offline", "heartbeat"]);
/** The latest events a card shows: what the board did just now. */
const EVENTS_SHOWN = 3;
const BOARD_NAMES: Record<string, string> = {
  lg: msg("Wired bus adapter"),
  mhi: msg("VRF bus adapter A"),
  toshiba: msg("VRF bus adapter B"),
  rf: msg("RF board"),
  arm: msg("arm and camera"),
};

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span className="inline-error" role="alert">
      {error}
    </span>
  ) : null;
}

function eventText(event: DeviceEvent): string {
  if (event.name === "usb_host")
    return event.data.connected === true ? t("A computer was plugged into its USB port") : t("USB unplugged");
  if (event.name === "firmware") {
    const kind = String(event.data.kind ?? t("firmware"));
    const version = String(event.data.version ?? "");
    return event.data.ok === true
      ? t("{kind} {version} installed", { kind, version })
      : t("{kind} {version} failed: {error}", { kind, version, error: String(event.data.error ?? "") });
  }
  return event.name.replaceAll("_", " ");
}

type Form = "add" | "import" | "generate" | undefined;

/** Set by Ctrl+K "Add an ESP device…" until a Devices page takes it, mounted already or about to be. */
let addRequested = false;
const ADD_EVENT = "vidar:add-device";

/** Opens the add form on the Devices page that is (or is about to be) shown. */
export function requestAddDevice(): void {
  addRequested = true;
  window.dispatchEvent(new Event(ADD_EVENT));
}

function takeAddRequest(): boolean {
  const asked = addRequested;
  addRequested = false;
  return asked;
}

/** Devices Ctrl+K asked to open in detail, until their row on the Devices page takes the request. */
const openRequested = new Set<string>();
const OPEN_EVENT = "vidar:open-device";

/** Opens a device's detail on the Devices page that is (or is about to be) shown. */
export function requestOpenDevice(deviceId: string): void {
  openRequested.add(deviceId);
  window.dispatchEvent(new Event(OPEN_EVENT));
}

function takeOpenRequest(deviceId: string): boolean {
  return openRequested.delete(deviceId);
}

/** Errors of actions run elsewhere (Ctrl+K), by device, until that device's row shows them. */
const pendingErrors = new Map<string, string>();
const ERROR_EVENT = "vidar:device-error";

/** Shows `error` on the device's row of the Devices page that is (or is about to be) shown. */
export function showDeviceError(deviceId: string, error: string): void {
  pendingErrors.set(deviceId, error);
  window.dispatchEvent(new Event(ERROR_EVENT));
}

function takeDeviceError(deviceId: string): string | undefined {
  const error = pendingErrors.get(deviceId);
  pendingErrors.delete(deviceId);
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
          <dd className="mono">{made.id}</dd>
          <dt>{t("Key")}</dt>
          <dd className="mono esp-key">{made.key}</dd>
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

function DeviceRow({ device, now }: { device: DeviceSummary; now: number }) {
  const { request, deviceEvents } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const [renaming, setRenaming] = useState(false);
  /** The USB port picker, shown while a board has no port or when asked for from the menu. */
  const [pickingPort, setPickingPort] = useState(false);
  const [names, setNames] = useState({ label: device.label, aliases: device.aliases.join(", ") });
  const [confirming, setConfirming] = useState(false);
  const [expanded, setExpanded] = useState(
    () => takeOpenRequest(device.id) || device.job?.state === "running",
  );
  const [notice, setNotice] = useState(() => takeDeviceError(device.id));
  useEffect(() => {
    const onError = () => {
      const error = takeDeviceError(device.id);
      if (error) setNotice(error);
    };
    const onOpen = () => {
      if (takeOpenRequest(device.id)) setExpanded(true);
    };
    window.addEventListener(ERROR_EVENT, onError);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener(ERROR_EVENT, onError);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, [device.id]);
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
    () => setRenaming(false),
  );
  const remove = useAction(() => request({ type: "device_remove", deviceId: device.id }));
  const chat = useAction(
    () => request({ type: "device_chat", deviceId: device.id }),
    (ack) => {
      if (ack.createdId) open({ page: "chat", chatId: ack.createdId });
    },
  );
  // The device's home folder (ADR 0035) opens on the service computer, so only from there.
  const openHome = useAction(() => request({ type: "device_home_open", deviceId: device.id }));
  const events = (deviceEvents.get(device.id) ?? []).filter((event) => !LIVENESS.has(event.name));
  const error = rename.error ?? remove.error ?? chat.error ?? openHome.error ?? notice;
  const job = device.job;
  const facts = [
    device.info?.board && BOARD_NAMES[device.info.board] && t(BOARD_NAMES[device.info.board] as string),
    device.info?.firmware && t("firmware {version}", { version: device.info.firmware }),
    device.info?.ssid && t("Wi-Fi {ssid}", { ssid: device.info.ssid }),
    device.info?.rssi !== undefined && `${device.info.rssi} dBm`,
    device.port && t("USB {port}", { port: device.port }),
    device.telegramTopic ? t("Telegram topic") : t("no Telegram topic"),
    job?.state === "running" &&
      t("updating {target} {version} ({stage})", {
        target: job.target,
        version: job.version,
        stage: job.stage,
      }),
  ].filter(Boolean);

  return (
    <li className="esp-row">
      <div className="esp-main">
        <span
          className="esp-dot"
          data-online={device.online || undefined}
          role="img"
          aria-label={device.online ? t("Online") : t("Offline")}
        />
        <div className="esp-text">
          {renaming ? (
            <form
              className="esp-rename"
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
              <div className="row-actions">
                <button type="submit" className="button button-primary button-small" disabled={rename.busy}>
                  {t("Save")}
                </button>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={() => setRenaming(false)}
                >
                  {t("Cancel")}
                </button>
              </div>
            </form>
          ) : (
            <>
              <strong className="esp-label">{device.label}</strong>
              <span className="muted esp-meta">
                <span className="mono">{device.id}</span>
                {device.aliases.length > 0 && ` · ${t("also {names}", { names: device.aliases.join(", ") })}`}
              </span>
            </>
          )}
          <span className="muted esp-meta">
            {device.online ? t("Online") : t("Offline")} ·{" "}
            {device.lastSeen
              ? t("last seen {time}", { time: timeAgo(device.lastSeen, now) })
              : t("never seen")}{" "}
            · {facts.join(" · ")}
          </span>
          <DevicePlaceLine deviceId={device.id} />
          {(!device.port || pickingPort) && <UsbPortPicker device={device} />}
          {device.agent.enabled && (
            <span className="esp-agent">
              <AgentStateBadge device={device} />
              {device.agent.goal && device.agent.goalState === "active" && (
                <span className="muted esp-agent-goal" title={device.agent.goal}>
                  {t("Goal: {goal}", { goal: device.agent.goal })}
                </span>
              )}
            </span>
          )}
        </div>
      </div>
      {!renaming && (
        <div className="esp-actions">
          {confirming ? (
            <>
              <button
                type="button"
                className="button button-primary button-small"
                disabled={remove.busy}
                onClick={() => void remove.trigger()}
              >
                {t("Remove {device}", { device: device.label })}
              </button>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => setConfirming(false)}
              >
                {t("Keep")}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="button button-primary button-small"
                title={t("Opens this device live in a pane beside this one")}
                onClick={(event) =>
                  open(
                    { page: "device", deviceId: device.id },
                    event.ctrlKey || event.metaKey ? "tab" : "right",
                  )
                }
              >
                {t("Watch")}
              </button>
              <button
                type="button"
                className="button button-secondary button-small dp-more"
                aria-label={t("More actions")}
                title={t("More actions")}
                aria-haspopup="menu"
                onClick={(event) =>
                  menu.below(event, [
                    {
                      label: t("Open device chat"),
                      run: () => {
                        setNotice(undefined);
                        void chat.trigger();
                      },
                    },
                    ...(device.home && !servedRemotely
                      ? [{ label: t("Open folder"), run: () => void openHome.trigger() }]
                      : []),
                    {
                      label: expanded ? t("Hide details") : t("Details"),
                      run: () => setExpanded((now) => !now),
                    },
                    ...(device.port && !servedRemotely
                      ? [{ label: t("Change its USB port"), run: () => setPickingPort((now) => !now) }]
                      : []),
                    null,
                    {
                      label: t("Rename"),
                      run: () => {
                        setNames({ label: device.label, aliases: device.aliases.join(", ") });
                        setRenaming(true);
                      },
                    },
                    { label: t("Remove"), run: () => setConfirming(true) },
                  ])
                }
              >
                ⋯
              </button>
            </>
          )}
        </div>
      )}
      {confirming && (
        <p className="field-hint esp-wide">
          {t("Removing deletes its key from the credential store. Its Telegram topic and chat stay.")}
        </p>
      )}
      {error && (
        <p className="esp-wide">
          <ErrorLine error={error} />
        </p>
      )}
      {expanded && <DeviceDetail device={device} />}
      {events.length > 0 && (
        <ul className="esp-events esp-wide" aria-label={t("Recent events of {name}", { name: device.label })}>
          {events
            .slice(-EVENTS_SHOWN)
            .reverse()
            .map((event) => (
              <li key={`${event.at}-${event.name}`}>
                <span>{eventText(event)}</span>
                <span className="muted">{timeAgo(event.at, now)}</span>
              </li>
            ))}
        </ul>
      )}
    </li>
  );
}

type Column = "working" | "waiting" | "online" | "offline";

/** The board's columns by state (ADR 0043): what works now and what waits for you first. */
const COLUMNS: { id: Column; label: string }[] = [
  { id: "working", label: msg("Working") },
  { id: "waiting", label: msg("Waiting for you") },
  { id: "online", label: msg("Online") },
  { id: "offline", label: msg("Offline") },
];

function columnOf(device: DeviceSummary): Column {
  const { agent } = device;
  if (agent.enabled && (agent.state === "waiting" || agent.pending > 0)) return "waiting";
  if (
    device.job?.state === "running" ||
    (agent.enabled && (agent.state === "thinking" || agent.state === "acting"))
  )
    return "working";
  return device.online ? "online" : "offline";
}

export function DevicesPage() {
  const { workspace } = useStore();
  const { openGrid } = useNav();
  const menu = useMenu();
  const now = useNow(15_000);
  const [form, setForm] = useState<Form>(() => (takeAddRequest() ? "add" : undefined));
  useEffect(() => {
    const onAdd = () => {
      if (takeAddRequest()) setForm("add");
    };
    window.addEventListener(ADD_EVENT, onAdd);
    return () => window.removeEventListener(ADD_EVENT, onAdd);
  }, []);
  const devices = workspace?.devices.list ?? [];
  const brokers = workspace?.devices.brokers ?? [];
  const connected = brokers.filter((broker) => broker.state === "connected").length;
  const online = devices.filter((device) => device.online).length;
  const done = () => setForm(undefined);

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Devices")}</h1>
          <p className="title-line" data-about={devices.length === 0 ? "" : undefined}>
            {devices.length === 0
              ? t("ESP boards that Vidar's agent can read and control from anywhere.")
              : t("{online} of {total} online · {connected} of {brokers} brokers connected.", {
                  online,
                  total: devices.length,
                  connected,
                  brokers: brokers.length,
                })}
          </p>
        </div>
        {devices.length > 0 && (
          <div className="title-actions">
            <button
              type="button"
              className="button button-primary"
              title={t("Opens every device live in a new tab, side by side")}
              onClick={() => openGrid(devices.map((device) => ({ page: "device", deviceId: device.id })))}
            >
              {t("Watch all")}
            </button>
            {devices.some((device) => device.cameras?.length) && (
              <button
                type="button"
                className="button button-secondary"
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
            <button
              type="button"
              className="button button-secondary"
              aria-haspopup="menu"
              onClick={(event) =>
                menu.below(event, [
                  { label: t("Add a device"), run: () => setForm("add") },
                  { label: t("Import devices.json"), run: () => setForm("import") },
                  { label: t("Generate a key"), run: () => setForm("generate") },
                ])
              }
            >
              {t("Add")}
              <ChevronIcon />
            </button>
          </div>
        )}
      </div>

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
        <section className="esp-board" aria-label={t("Devices")}>
          {COLUMNS.map((column) => {
            const shown = devices.filter((device) => columnOf(device) === column.id);
            return (
              <section
                key={column.id}
                className="esp-column"
                data-column={column.id}
                aria-label={t(column.label)}
              >
                <h2 className="esp-column-head">
                  {t(column.label)}
                  <span className="esp-column-count">{shown.length}</span>
                </h2>
                {shown.length > 0 && (
                  <ul className="esp-list">
                    {shown.map((device) => (
                      <DeviceRow key={device.id} device={device} now={now} />
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </section>
      )}
      {devices.length > 0 && <UsbPanel />}
      {devices.length > 0 && (
        <div className="panel">
          <RolloutsPanel />
        </div>
      )}
    </div>
  );
}
