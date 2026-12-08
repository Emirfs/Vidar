/**
 * Everything about one field box, under its row on the Devices page: what it reported (events and the last
 * status read, ESP and STM), a command box with the commands its board's firmware has, the OLED, Wi-Fi,
 * the camera and the arm on an arm box, and firmware updates of the ESP, the STM app and the STM
 * bootloader with their progress. The owner sends everything directly, without a confirmation step;
 * firmware updates start only from the app on the service's computer (they read files there).
 */

import {
  type CatalogCommand,
  commandsFor,
  isAllowedCommand,
  isReadOnlyCommand,
} from "@vidar/devices/catalog";
import type {
  BoardKind,
  BoxSnapshot,
  DeviceEventRecord,
  DevicePhoto,
  DeviceRequestMessage,
  DeviceSummary,
  FirmwareKind,
  FirmwareRelease,
} from "@vidar/protocol";
import { useEffect, useState } from "react";
import { DeviceAgentPanel } from "./DeviceAgentPanel.tsx";
import { DeviceIdentityForm } from "./DeviceIdentity.tsx";
import { DeviceLabeling } from "./DeviceLabeling.tsx";
import { percent as formatPercent, locale, msg, t } from "./i18n.tsx";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

const BOARD_TITLES: Record<BoardKind, string> = {
  lg: msg("Wired bus adapter"),
  mhi: msg("VRF bus adapter A"),
  toshiba: msg("VRF bus adapter B"),
  rf: msg("RF (Si4463)"),
  arm: msg("Arm and camera"),
};
const KIND_TITLES: Record<FirmwareKind, string> = {
  esp: msg("ESP firmware"),
  stm: msg("STM app"),
  "stm-boot": msg("STM bootloader"),
};
/** ESP-IDF's `esp_reset_reason_t`, the reasons a board reports most. */
const IDF_RESET: Record<number, string> = {
  1: msg("power on"),
  2: msg("reset pin"),
  3: msg("software restart"),
  4: msg("crash"),
  5: msg("interrupt watchdog"),
  6: msg("task watchdog"),
  7: msg("watchdog"),
  8: msg("deep sleep"),
  9: msg("brownout"),
  11: msg("USB"),
};
const RESOLUTIONS = ["QVGA", "VGA", "SVGA", "XGA", "HD", "SXGA", "UXGA"] as const;

type Tab =
  | "agent"
  | "overview"
  | "history"
  | "label"
  | "commands"
  | "display"
  | "wifi"
  | "camera"
  | "arm"
  | "firmware";

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span className="inline-error" role="alert">
      {error}
    </span>
  ) : null;
}

function Reply({
  title,
  reply,
  open = true,
}: {
  title: string;
  reply: Record<string, unknown> | undefined;
  open?: boolean;
}) {
  if (!reply) return null;
  return (
    <details className="esp-reply" open={open}>
      <summary>{title}</summary>
      <pre className="mono">{JSON.stringify(reply, null, 2)}</pre>
    </details>
  );
}

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return t("{n} s", { n: Math.round(ms / 1000) });
  if (minutes < 60) return t("{n} min", { n: minutes });
  const hours = Math.floor(minutes / 60);
  return hours < 48
    ? t("{hours} h {minutes} min", { hours, minutes: minutes % 60 })
    : t("{n} days", { n: Math.floor(hours / 24) });
}

const shown = (value: unknown): string =>
  value === undefined || value === null || value === ""
    ? "—"
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);

/** One request to the board, with its reply kept for display. */
function useDeviceRequest(deviceId: string) {
  const { request } = useStore();
  const [reply, setReply] = useState<Record<string, unknown>>();
  const action = useAction(
    (message: DeviceRequestMessage) => request({ type: "device_request", deviceId, message }),
    (ack) => setReply(ack.reply ?? {}),
  );
  return { ...action, reply };
}

/** The board as it last reported: firmware, Wi-Fi, resets, the ESP and STM32 status read. */
export function DeviceOverview({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const now = useNow(15_000);
  const info = device.info;
  const refresh = useAction(() => request({ type: "device_refresh", deviceId: device.id }));
  const setBoard = useAction((board: BoardKind | null) =>
    request({
      type: "device_rename",
      deviceId: device.id,
      label: device.label,
      aliases: device.aliases,
      board,
    }),
  );
  const status = info?.status;
  const esp = status?.esp ?? {};
  const ota = (typeof esp.ota === "object" && esp.ota !== null ? esp.ota : {}) as Record<string, unknown>;
  const facts: [string, string][] = [
    [t("Firmware"), shown(info?.firmware)],
    [t("Wi-Fi"), info?.ssid ? `${info.ssid}${info.rssi !== undefined ? ` (${info.rssi} dBm)` : ""}` : "—"],
    [t("Address"), shown(info?.ip)],
    [t("Up for"), info?.uptimeMs === undefined ? "—" : duration(info.uptimeMs)],
    [t("Boots"), shown(info?.bootCount)],
    [
      t("Last reset"),
      info?.idfReset === undefined
        ? "—"
        : `${
            IDF_RESET[info.idfReset] === undefined
              ? t("reason {n}", { n: info.idfReset })
              : t(IDF_RESET[info.idfReset] as string)
          } (ROM ${shown(info.romReset)})`,
    ],
    [
      t("USB"),
      info?.usbHost === undefined ? "—" : info.usbHost ? t("a computer is connected") : t("no computer"),
    ],
    [
      t("Update"),
      info?.rolledBack
        ? t("rolled back from {version}", { version: info.rolledBack })
        : info?.pendingVerify
          ? t("new image not confirmed yet")
          : t("confirmed"),
    ],
  ];
  if (status) {
    facts.push([t("Cloud link"), esp.cloud === true ? t("connected") : shown(esp.cloud)]);
    facts.push([t("OTA slot"), shown(ota.running)]);
    // null: the ESP asked the STM32 and got no answer.
    if (esp.rf_tx_enabled !== undefined)
      facts.push([
        t("Radio transmit"),
        esp.rf_tx_enabled === null
          ? t("unknown (STM32 silent)")
          : esp.rf_tx_enabled
            ? t("allowed")
            : t("off"),
      ]);
  }
  const stm = status?.stm;
  return (
    <div className="esp-detail-section">
      <div className="row-actions">
        <button
          type="button"
          className="button button-primary button-small"
          disabled={refresh.busy}
          onClick={() => void refresh.trigger()}
        >
          {refresh.busy ? t("Reading…") : t("Read status")}
        </button>
        <label className="esp-inline-field">
          <span className="field-label">{t("Board type")}</span>
          <select
            value={info?.board ?? ""}
            disabled={setBoard.busy}
            onChange={(event) => void setBoard.trigger((event.target.value || null) as BoardKind | null)}
          >
            <option value="">{t("Not set")}</option>
            {(Object.keys(BOARD_TITLES) as BoardKind[]).map((kind) => (
              <option key={kind} value={kind}>
                {t(BOARD_TITLES[kind])}
              </option>
            ))}
          </select>
        </label>
        <span className="muted esp-meta">
          {status ? t("Status read {time}", { time: timeAgo(status.at, now) }) : t("No status read yet")}
        </span>
        <ErrorLine error={refresh.error ?? setBoard.error} />
      </div>
      <dl className="esp-facts">
        {facts.map(([label, value]) => (
          <div key={label} className="esp-fact">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {stm && (
        <>
          <h3 className="esp-subtitle">STM32 · {shown(stm.device)}</h3>
          <dl className="esp-facts">
            {Object.entries(stm)
              .filter(([key]) => key !== "kind" && key !== "device")
              .map(([key, value]) => (
                <div key={key} className="esp-fact">
                  <dt className="mono">{key}</dt>
                  <dd>{shown(value)}</dd>
                </div>
              ))}
          </dl>
        </>
      )}
      {status?.stmError && (
        <p className="muted esp-meta">{t("The STM32 did not answer: {error}", { error: status.stmError })}</p>
      )}
      {status && <Reply title={t("ESP STATUS reply")} reply={status.esp} open={false} />}
    </div>
  );
}

function CommandBox({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const commands = commandsFor(device.info?.board);
  const [line, setLine] = useState("");
  const [history, setHistory] = useState<{ cmd: string; reply: Record<string, unknown>; at: string }[]>([]);
  const send = useAction(async (cmd: string) => {
    const ack = await request({ type: "device_command", deviceId: device.id, cmd });
    if (ack.ok)
      setHistory((now) =>
        [{ cmd, reply: ack.reply ?? {}, at: new Date().toISOString() }, ...now].slice(0, 20),
      );
    return ack;
  });
  const typed = line.trim();
  const hint = !typed
    ? undefined
    : !isAllowedCommand(typed)
      ? t("The firmware does not take this command.")
      : isReadOnlyCommand(typed)
        ? t("Only reads.")
        : t("Changes the board.");
  /** Puts the command in the box up to its first placeholder, ready to complete. */
  const pick = (command: CatalogCommand) => {
    const cut = command.syntax.search(/ [<[]/);
    setLine(cut < 0 ? command.syntax : `${command.syntax.slice(0, cut)} `);
  };
  return (
    <div className="esp-detail-section">
      <form
        className="esp-command"
        onSubmit={(event) => {
          event.preventDefault();
          if (line.trim()) void send.trigger(line.trim());
        }}
      >
        <input
          className="mono"
          aria-label={t("Command")}
          list={`esp-commands-${device.id}`}
          placeholder="STATUS, GPIO READ 5, STM BUS STATUS…"
          spellCheck={false}
          value={line}
          onChange={(event) => setLine(event.target.value)}
        />
        <datalist id={`esp-commands-${device.id}`}>
          {commands.map((command) => (
            <option key={command.syntax} value={command.syntax}>
              {command.summary}
            </option>
          ))}
        </datalist>
        <button
          type="submit"
          className="button button-primary button-small"
          disabled={!line.trim() || send.busy}
        >
          {send.busy ? t("Sending…") : t("Send")}
        </button>
      </form>
      {hint && <p className="field-hint">{hint}</p>}
      <ErrorLine error={send.error} />
      {history.map((entry, index) => (
        <Reply key={entry.at} title={entry.cmd} reply={entry.reply} open={index === 0} />
      ))}
      <details className="esp-reply" open={history.length === 0}>
        <summary>{t("Commands of this board ({count})", { count: commands.length })}</summary>
        <ul className="esp-catalog" aria-label={t("Commands of this board")}>
          {commands.map((command) => (
            <li key={command.syntax}>
              <button type="button" className="esp-catalog-item" onClick={() => pick(command)}>
                <span className="mono">{command.syntax}</span>
                <span className="muted">{command.summary}</span>
                <span className="esp-badge" data-change={!command.reads || undefined}>
                  {command.reads ? t("read") : t("change")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function DisplayForm({ device }: { device: DeviceSummary }) {
  const [lines, setLines] = useState<string[]>(["", "", "", "", "", ""]);
  const [clear, setClear] = useState(true);
  const display = useDeviceRequest(device.id);
  const used = lines.map((text, index) => ({ text, index })).filter((line) => line.text !== "");
  const last = used.at(-1)?.index ?? -1;
  return (
    <form
      className="esp-detail-section"
      onSubmit={(event) => {
        event.preventDefault();
        if (last >= 0)
          void display.trigger({ type: "display", lines: lines.slice(0, last + 1), start: 2, clear });
      }}
    >
      <p className="field-hint">
        {t(
          "Rows 2-7 of the 128×64 OLED for whoever is at the board; rows 0-1 are its own header. 21 characters a row, Turkish letters are folded to ASCII.",
        )}
      </p>
      <div className="esp-oled">
        {lines.map((text, index) => (
          <input
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows are fixed
            key={index}
            className="mono"
            aria-label={t("Row {n}", { n: index + 2 })}
            maxLength={21}
            value={text}
            onChange={(event) =>
              setLines((now) => now.map((old, at) => (at === index ? event.target.value : old)))
            }
          />
        ))}
      </div>
      <div className="row-actions">
        <label className="checkbox">
          <input type="checkbox" checked={clear} onChange={(event) => setClear(event.target.checked)} />
          {t("Clear the rows below")}
        </label>
        <button
          type="submit"
          className="button button-primary button-small"
          disabled={last < 0 || display.busy}
        >
          {display.busy ? t("Showing…") : t("Show")}
        </button>
        <ErrorLine error={display.error} />
      </div>
    </form>
  );
}

function WifiPanel({ device }: { device: DeviceSummary }) {
  const wifi = useDeviceRequest(device.id);
  const [form, setForm] = useState({ ssid: "", pass: "" });
  const reply = wifi.reply;
  const saved = Array.isArray(reply?.saved) ? (reply.saved as string[]) : [];
  const visible = Array.isArray(reply?.visible) ? (reply.visible as { ssid: string; rssi: number }[]) : [];
  return (
    <div className="esp-detail-section">
      <div className="row-actions">
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={wifi.busy}
          onClick={() => void wifi.trigger({ type: "wifi", op: "list" })}
        >
          {t("Saved networks")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={wifi.busy}
          onClick={() => void wifi.trigger({ type: "wifi", op: "scan" })}
        >
          {wifi.busy ? t("Asking…") : t("Scan")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={wifi.busy}
          onClick={() => void wifi.trigger({ type: "wifi", op: "ap" })}
        >
          {t("Setup portal password")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={wifi.busy}
          onClick={() => void wifi.trigger({ type: "wifi", op: "ap_open" })}
        >
          {t("Open the box's network")}
        </button>
        <ErrorLine error={wifi.error} />
      </div>
      {reply && (
        <dl className="esp-facts">
          <div className="esp-fact">
            <dt>{t("Connected to")}</dt>
            <dd>
              {shown(reply.current)}{" "}
              {typeof reply.rssi === "number" && reply.rssi !== 0 ? `(${reply.rssi} dBm)` : ""}
            </dd>
          </div>
          <div className="esp-fact">
            <dt>{t("Preferred")}</dt>
            <dd>{shown(reply.preferred)}</dd>
          </div>
          {typeof reply.ap_ssid === "string" && (
            <div className="esp-fact">
              <dt>{t("Setup portal")}</dt>
              <dd className="mono">
                {reply.ap_ssid} · {shown(reply.ap_pass)}
              </dd>
            </div>
          )}
        </dl>
      )}
      {saved.length > 0 && (
        <ul className="esp-events" aria-label={t("Saved networks")}>
          {saved.map((ssid) => (
            <li key={ssid}>
              <span>{ssid}</span>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={wifi.busy || ssid === reply?.current}
                onClick={() => void wifi.trigger({ type: "wifi", op: "use", ssid })}
              >
                {ssid === reply?.current ? t("In use") : t("Use this one")}
              </button>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={wifi.busy}
                onClick={() => {
                  if (window.confirm(t("Forget {ssid} on the box?", { ssid })))
                    void wifi.trigger({ type: "wifi", op: "forget", ssid });
                }}
              >
                {t("Forget")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {visible.length > 0 && (
        <ul className="esp-events" aria-label={t("Visible networks")}>
          {visible.map((network) => (
            <li key={`${network.ssid}-${network.rssi}`}>
              <span>{network.ssid || t("(hidden)")}</span>
              <span className="muted">{network.rssi} dBm</span>
            </li>
          ))}
        </ul>
      )}
      <form
        className="esp-fields"
        onSubmit={(event) => {
          event.preventDefault();
          if (form.ssid.trim())
            void wifi
              .trigger({ type: "wifi", op: "add", ssid: form.ssid.trim(), pass: form.pass })
              .then(() => setForm({ ssid: "", pass: "" }));
        }}
      >
        <label className="field">
          <span className="field-label">{t("Save a network")}</span>
          <input
            value={form.ssid}
            placeholder={t("Network name")}
            maxLength={32}
            onChange={(event) => setForm((now) => ({ ...now, ssid: event.target.value }))}
          />
        </label>
        <label className="field">
          <span className="field-label">{t("Password (8-63, empty for open)")}</span>
          <span className="esp-command">
            <input
              type="password"
              autoComplete="off"
              maxLength={63}
              value={form.pass}
              onChange={(event) => setForm((now) => ({ ...now, pass: event.target.value }))}
            />
            <button
              type="submit"
              className="button button-secondary button-small"
              disabled={!form.ssid.trim()}
            >
              {t("Save")}
            </button>
          </span>
        </label>
      </form>
      <p className="field-hint">
        {t(
          "A saved network's password goes to the board inside its encrypted envelope and never comes back. Switching keeps the other saved networks as fallbacks.",
        )}
      </p>
    </div>
  );
}

function CameraPanel({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const [options, setOptions] = useState<{ resolution: (typeof RESOLUTIONS)[number]; quality: number }>({
    resolution: "VGA",
    quality: 12,
  });
  const [photo, setPhoto] = useState<DevicePhoto>();
  const snap = useAction(
    () => request({ type: "device_camera", deviceId: device.id, ...options }),
    (ack) => setPhoto(ack.photo),
  );
  return (
    <div className="esp-detail-section">
      <div className="row-actions">
        <label className="esp-inline-field">
          <span className="field-label">{t("Size")}</span>
          <select
            value={options.resolution}
            onChange={(event) =>
              setOptions((now) => ({
                ...now,
                resolution: event.target.value as (typeof RESOLUTIONS)[number],
              }))
            }
          >
            {RESOLUTIONS.map((resolution) => (
              <option key={resolution}>{resolution}</option>
            ))}
          </select>
        </label>
        <label className="esp-inline-field">
          <span className="field-label">{t("Quality (4 best – 63)")}</span>
          <input
            type="number"
            min={4}
            max={63}
            value={options.quality}
            onChange={(event) => setOptions((now) => ({ ...now, quality: Number(event.target.value) || 12 }))}
          />
        </label>
        <button
          type="button"
          className="button button-primary button-small"
          disabled={snap.busy}
          onClick={() => void snap.trigger()}
        >
          {snap.busy ? t("Taking…") : t("Take a photo")}
        </button>
        <ErrorLine error={snap.error} />
      </div>
      {photo && (
        <figure className="esp-photo">
          <img
            src={photo.dataUrl}
            alt={t("Photo from {name}", { name: device.label })}
            width={photo.width}
            height={photo.height}
          />
          <figcaption className="muted esp-meta">
            {photo.width}×{photo.height} · {Math.round(photo.size / 1024)} KB · {t("saved to")}{" "}
            <span className="mono">{photo.path}</span>
          </figcaption>
        </figure>
      )}
    </div>
  );
}

function ArmPanel({ device }: { device: DeviceSummary }) {
  const arm = useDeviceRequest(device.id);
  const [status, setStatus] = useState<Record<string, unknown>>();
  const [poses, setPoses] = useState<Record<string, number[]>>({});
  const [targets, setTargets] = useState<string[]>([]);
  const [speed, setSpeed] = useState("30");
  const [poseName, setPoseName] = useState("");
  const { request } = useStore();
  const read = useAction(
    async () => {
      const [state, saved] = await Promise.all([
        request({ type: "device_request", deviceId: device.id, message: { type: "arm", op: "status" } }),
        request({ type: "device_request", deviceId: device.id, message: { type: "arm", op: "poses" } }),
      ]);
      if (saved.ok) setPoses((saved.reply?.poses ?? {}) as Record<string, number[]>);
      return state;
    },
    (ack) => {
      setStatus(ack.reply);
      const deg = Array.isArray(ack.reply?.deg) ? (ack.reply.deg as unknown[]) : [];
      setTargets(deg.map((value) => (typeof value === "number" ? String(value) : "")));
    },
  );
  const joints = targets.length;
  const send = (message: DeviceRequestMessage) => void arm.trigger(message).then(() => void read.trigger());
  return (
    <div className="esp-detail-section">
      <div className="row-actions">
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={read.busy}
          onClick={() => void read.trigger()}
        >
          {read.busy ? t("Reading…") : t("Read the arm")}
        </button>
        <button
          type="button"
          className="button button-primary button-small esp-stop"
          onClick={() => void arm.trigger({ type: "arm", op: "stop" })}
        >
          {t("Stop")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={arm.busy}
          onClick={() => send({ type: "arm", op: "torque", on: true })}
        >
          {t("Torque on")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={arm.busy}
          onClick={() => send({ type: "arm", op: "torque", on: false })}
        >
          {t("Torque off (arm goes limp)")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={arm.busy}
          onClick={() => void arm.trigger({ type: "arm", op: "scan", from: 1, to: 20 })}
        >
          {t("Scan servos 1-20")}
        </button>
        <ErrorLine error={read.error ?? arm.error} />
      </div>
      {joints > 0 && (
        <form
          className="esp-arm-move"
          onSubmit={(event) => {
            event.preventDefault();
            send({
              type: "arm",
              op: "move",
              deg: targets.map((value) => (value.trim() === "" ? null : Number(value))),
              ...(Number(speed) > 0 ? { speed: Number(speed) } : {}),
            });
          }}
        >
          {targets.map((value, index) => (
            <label
              // biome-ignore lint/suspicious/noArrayIndexKey: joints are positional
              key={index}
              className="esp-inline-field"
            >
              <span className="field-label">{t("Joint {n}", { n: index })}</span>
              <input
                type="number"
                step="0.1"
                value={value}
                onChange={(event) =>
                  setTargets((now) => now.map((old, at) => (at === index ? event.target.value : old)))
                }
              />
            </label>
          ))}
          <label className="esp-inline-field">
            <span className="field-label">{t("Speed °/s")}</span>
            <input
              type="number"
              min={1}
              max={360}
              value={speed}
              onChange={(event) => setSpeed(event.target.value)}
            />
          </label>
          <button type="submit" className="button button-primary button-small" disabled={arm.busy}>
            {t("Move arm")}
          </button>
        </form>
      )}
      {Object.keys(poses).length > 0 && (
        <ul className="esp-events" aria-label={t("Saved poses")}>
          {Object.entries(poses).map(([name, deg]) => (
            <li key={name}>
              <span>
                <strong>{name}</strong> <span className="muted mono">{deg.join(", ")}</span>
              </span>
              <span className="row-actions">
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={arm.busy}
                  onClick={() => send({ type: "arm", op: "move", pose: name })}
                >
                  {t("Go")}
                </button>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={arm.busy}
                  onClick={() => send({ type: "arm", op: "pose_del", name })}
                >
                  {t("Delete")}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {joints > 0 && (
        <form
          className="esp-command"
          onSubmit={(event) => {
            event.preventDefault();
            if (poseName.trim()) send({ type: "arm", op: "pose_save", name: poseName.trim() });
          }}
        >
          <input
            aria-label={t("Pose name")}
            placeholder={t("Save the current angles as… (a-z 0-9 _ -)")}
            maxLength={15}
            value={poseName}
            onChange={(event) => setPoseName(event.target.value)}
          />
          <button type="submit" className="button button-secondary button-small" disabled={!poseName.trim()}>
            {t("Save pose")}
          </button>
        </form>
      )}
      <Reply title={t("Arm")} reply={status} />
      <Reply title={t("Last answer")} reply={arm.reply} />
    </div>
  );
}

function FirmwarePanel({ device }: { device: DeviceSummary }) {
  const { request, workspace } = useStore();
  const devices = workspace?.devices;
  const [releases, setReleases] = useState<FirmwareRelease[]>();
  const [custom, setCustom] = useState<{ kind: FirmwareKind; path: string; version: string }>({
    kind: "esp",
    path: "",
    version: "",
  });
  const [folder, setFolder] = useState(devices?.releasesDir ?? "");
  const [keyPath, setKeyPath] = useState("");
  const list = useAction(
    () => request({ type: "device_releases", deviceId: device.id }),
    (ack) => setReleases(ack.releases ?? []),
  );
  const start = useAction((kind: FirmwareKind, path: string, version?: string) =>
    request({ type: "device_firmware", deviceId: device.id, kind, path, ...(version ? { version } : {}) }),
  );
  const cancel = useAction(() => request({ type: "device_firmware_cancel", deviceId: device.id }));
  const settings = useAction(
    (change: { releasesDir?: string; signingKeyPath?: string; removeSigningKey?: boolean }) =>
      request({ type: "device_firmware_settings", ...change }),
  );
  const job = device.job;
  const running = job?.state === "running";
  const percent = job?.done !== undefined && job.total ? Math.round((job.done / job.total) * 100) : undefined;
  const busy = running || start.busy || servedRemotely;
  return (
    <div className="esp-detail-section">
      {job && (
        <section className="esp-job" data-state={job.state} aria-label={t("Firmware update")}>
          <div className="row-actions">
            <strong>
              {t(KIND_TITLES[job.kind])} {job.version}
            </strong>
            <span className="muted">
              {job.state === "running"
                ? `${job.stage}${percent === undefined ? "" : ` ${formatPercent(percent)}`}`
                : job.state}
            </span>
            {running && (
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={cancel.busy}
                onClick={() => void cancel.trigger()}
              >
                {t("Cancel")}
              </button>
            )}
          </div>
          {running && (
            <progress max={100} value={percent ?? undefined} aria-label={t("Progress")}>
              {percent ?? ""}
            </progress>
          )}
          {job.note && <p className="muted esp-meta">{job.note}</p>}
          {job.error && (
            <p className="inline-error" role="alert">
              {t("Failed at {stage}: {error}", { stage: job.stage, error: job.error })}
              {job.detail?.restored
                ? ` ${t("The last good app ({version}) went back.", { version: String(job.detail.restored) })}`
                : ""}
              {job.detail?.manualSwdRequired ? ` ${t("The board needs a cable (SWD) to recover.")}` : ""}
            </p>
          )}
        </section>
      )}
      {servedRemotely && (
        <p className="field-hint">
          {t("Firmware is flashed only from the app on the computer Vidar runs on.")}
        </p>
      )}
      {!device.info?.board && (
        <p className="esp-warning">
          {t("Set the board on the Overview tab first: the firmware depends on it.")}
        </p>
      )}
      <div className="row-actions">
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={list.busy}
          onClick={() => void list.trigger()}
        >
          {releases ? t("Look again") : t("Show signed releases")}
        </button>
        <span className="muted esp-meta">
          {devices?.releasesDir
            ? t("From {folder}", { folder: devices.releasesDir })
            : t("No releases folder set")}
        </span>
        <ErrorLine error={list.error ?? start.error ?? cancel.error} />
      </div>
      {releases && releases.length === 0 && (
        <p className="muted esp-meta">{t("No release fits this board.")}</p>
      )}
      {releases && releases.length > 0 && (
        <ul className="esp-events" aria-label={t("Signed releases")}>
          {releases.map((release) => (
            <li key={release.path}>
              <span>
                {t(KIND_TITLES[release.kind])} <strong>{release.version}</strong>{" "}
                <span className="muted mono">
                  {release.target} · {Math.round(release.size / 1024)} KB
                </span>
              </span>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => void start.trigger(release.kind, release.path)}
              >
                {t("Install")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="esp-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (custom.path.trim())
            void start.trigger(custom.kind, custom.path.trim(), custom.version.trim() || undefined);
        }}
      >
        <div className="esp-fields">
          <label className="field">
            <span className="field-label">{t("Image on this computer (.bin)")}</span>
            <input
              className="mono"
              spellCheck={false}
              value={custom.path}
              placeholder="C:\…\firmware.bin"
              onChange={(event) => setCustom((now) => ({ ...now, path: event.target.value }))}
            />
          </label>
          <div className="esp-command">
            <label className="esp-inline-field">
              <span className="field-label">{t("What")}</span>
              <select
                value={custom.kind}
                onChange={(event) =>
                  setCustom((now) => ({ ...now, kind: event.target.value as FirmwareKind }))
                }
              >
                {(Object.keys(KIND_TITLES) as FirmwareKind[]).map((kind) => (
                  <option key={kind} value={kind}>
                    {t(KIND_TITLES[kind])}
                  </option>
                ))}
              </select>
            </label>
            <label className="esp-inline-field">
              <span className="field-label">{t("Version (unsigned only)")}</span>
              <input
                value={custom.version}
                maxLength={32}
                onChange={(event) => setCustom((now) => ({ ...now, version: event.target.value }))}
              />
            </label>
          </div>
        </div>
        <span className="field-hint">
          {t(
            "Its .manifest.json beside it is used; without one, Vidar signs it with the signing key. The ESP rolls back by itself if the new image never reaches the cloud; a failed STM app is replaced by the last good one. A bootloader update is backed up first, but power loss during its copy needs a cable.",
          )}
        </span>
        <div className="row-actions">
          <button
            type="submit"
            className="button button-primary button-small"
            disabled={busy || !custom.path.trim()}
          >
            {t("Install")}
          </button>
        </div>
      </form>
      {!servedRemotely && (
        <details className="esp-reply">
          <summary>{t("Releases folder and signing key")}</summary>
          <div className="esp-form">
            <form
              className="esp-command"
              onSubmit={(event) => {
                event.preventDefault();
                void settings.trigger({ releasesDir: folder.trim() });
              }}
            >
              <input
                className="mono"
                aria-label={t("Releases folder")}
                spellCheck={false}
                placeholder="C:\firmware\releases"
                value={folder}
                onChange={(event) => setFolder(event.target.value)}
              />
              <button type="submit" className="button button-secondary button-small" disabled={settings.busy}>
                {t("Save folder")}
              </button>
            </form>
            <p className="muted esp-meta">
              {devices?.signingKey
                ? t("The firmware signing key is in this computer's credential store.")
                : t(
                    "No signing key: only images with a signed manifest can be installed, and no bootloader.",
                  )}
            </p>
            <form
              className="esp-command"
              onSubmit={(event) => {
                event.preventDefault();
                if (keyPath.trim())
                  void settings.trigger({ signingKeyPath: keyPath.trim() }).then(() => setKeyPath(""));
              }}
            >
              <input
                className="mono"
                aria-label={t("Signing key file")}
                spellCheck={false}
                placeholder="C:\keys\fw_signing.pem"
                value={keyPath}
                onChange={(event) => setKeyPath(event.target.value)}
              />
              <button type="submit" className="button button-secondary button-small" disabled={settings.busy}>
                {t("Import key")}
              </button>
              {devices?.signingKey && (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={settings.busy}
                  onClick={() => void settings.trigger({ removeSigningKey: true })}
                >
                  {t("Remove key")}
                </button>
              )}
            </form>
            <ErrorLine error={settings.error} />
          </div>
        </details>
      )}
    </div>
  );
}

/** What the box said lately: its events, and a telemetry sample every 15 minutes (ADR 0022). */
function BoxHistory({ deviceId }: { deviceId: string }) {
  const { request } = useStore();
  const now = useNow(60_000);
  const [samples, setSamples] = useState(false);
  const [records, setRecords] = useState<readonly DeviceEventRecord[]>();
  const load = useAction(
    () => request({ type: "device_events_list", deviceId, limit: 500 }),
    (ack) => setRecords(ack.deviceEvents ?? []),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per box; Refresh loads again.
  useEffect(() => {
    void load.trigger();
  }, [deviceId]);
  const shown = (records ?? []).filter((r) => samples || r.kind === "event");
  return (
    <div className="box-history">
      <div className="row-actions">
        <label className="check">
          <input type="checkbox" checked={samples} onChange={(event) => setSamples(event.target.checked)} />
          {t("Show telemetry samples")}
        </label>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={load.busy}
          onClick={() => void load.trigger()}
        >
          {t("Refresh")}
        </button>
      </div>
      {load.error && <p className="inline-error">{load.error}</p>}
      {records !== undefined && shown.length === 0 && (
        <p className="muted">{t("Nothing yet. Events are kept from now on, the newest 2000 per device.")}</p>
      )}
      <ol className="box-history-list">
        {shown.map((record) => (
          <li key={`${record.at}:${record.name}`} data-kind={record.kind} data-name={record.name}>
            <span className="box-history-when" title={new Date(record.at).toLocaleString(locale())}>
              {timeAgo(record.at, now)}
            </span>
            <span className="box-history-name">{record.kind === "sample" ? t("sample") : record.name}</span>
            <code className="box-history-data">
              {Object.entries(record.data)
                .map(
                  ([key, value]) =>
                    `${key}=${typeof value === "object" ? JSON.stringify(value) : String(value)}`,
                )
                .join("  ")}
            </code>
          </li>
        ))}
      </ol>
      <BoxBackups deviceId={deviceId} />
    </div>
  );
}

/** The box's backups (status and Wi-Fi networks), taken daily, before updates and on demand. */
function BoxBackups({ deviceId }: { deviceId: string }) {
  const { request } = useStore();
  const now = useNow(60_000);
  const [backups, setBackups] = useState<readonly BoxSnapshot[]>();
  const [open, setOpen] = useState<string>();
  const load = useAction(
    () => request({ type: "box_snapshots_list", deviceId }),
    (ack) => setBackups(ack.boxSnapshots ?? []),
  );
  const take = useAction(
    () => request({ type: "box_snapshot_take", deviceId }),
    () => void load.trigger(),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per box.
  useEffect(() => {
    void load.trigger();
  }, [deviceId]);
  return (
    <section className="box-backups">
      <div className="row-actions">
        <span className="agent-section-label">{t("Backups")}</span>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={take.busy}
          onClick={() => void take.trigger()}
        >
          {t("Back up now")}
        </button>
      </div>
      {(take.error ?? load.error) && <p className="inline-error">{take.error ?? load.error}</p>}
      {backups?.length === 0 && (
        <p className="muted">
          {t("None yet. Every online device is backed up once a day and before each update.")}
        </p>
      )}
      <ol className="box-history-list">
        {(backups ?? []).map((backup) => (
          <li key={backup.id}>
            <span className="box-history-when" title={new Date(backup.at).toLocaleString(locale())}>
              {timeAgo(backup.at, now)}
            </span>
            <span className="box-history-name">{backup.reason}</span>
            <span className="box-history-data">
              {[backup.firmware, backup.ssid && t("Wi-Fi {ssid}", { ssid: backup.ssid }), backup.by]
                .filter(Boolean)
                .join(" · ")}{" "}
              <button
                type="button"
                className="link-button"
                onClick={() => setOpen(open === backup.id ? undefined : backup.id)}
              >
                {open === backup.id ? t("Hide") : t("Show")}
              </button>
              {open === backup.id && (
                <code className="box-history-data">
                  {JSON.stringify({ esp: backup.esp, stm: backup.stm, wifi: backup.wifi }, null, 1)}
                </code>
              )}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function DeviceDetail({ device }: { device: DeviceSummary }) {
  const board = device.info?.board;
  const tabs: [Tab, string][] = [
    [
      "agent",
      device.agent.enabled && device.agent.state !== "listening" && device.agent.state !== "paused"
        ? `${t("Agent")} ●`
        : t("Agent"),
    ],
    ["overview", t("Overview")],
    ["history", t("History")],
    ...(board === "arm" ? [] : ([["label", t("Labeling")]] as [Tab, string][])),
    ["commands", t("Commands")],
    ...(board === "arm" ? [] : ([["display", t("Display")]] as [Tab, string][])),
    ["wifi", t("Wi-Fi")],
    ...(board === "arm"
      ? ([
          ["camera", t("Camera")],
          ["arm", t("Arm")],
        ] as [Tab, string][])
      : []),
    ["firmware", device.job?.state === "running" ? `${t("Firmware")} ●` : t("Firmware")],
  ];
  const [tab, setTab] = useState<Tab>(
    device.job?.state === "running" ? "firmware" : device.agent.enabled ? "agent" : "overview",
  );
  const current = tabs.some(([id]) => id === tab) ? tab : "overview";
  return (
    <section className="esp-detail esp-wide" aria-label={t("{name} in detail", { name: device.label })}>
      <div className="segmented esp-tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <label key={id} className="segment">
            <input
              type="radio"
              name={`esp-tab-${device.id}`}
              checked={current === id}
              onChange={() => setTab(id)}
            />
            {label}
          </label>
        ))}
      </div>
      {current === "agent" && <DeviceAgentPanel device={device} />}
      {current === "overview" && (
        <>
          <DeviceIdentityForm device={device} />
          <DeviceOverview device={device} />
        </>
      )}
      {current === "history" && <BoxHistory deviceId={device.id} />}
      {current === "label" && <DeviceLabeling device={device} />}
      {current === "commands" && <CommandBox device={device} />}
      {current === "display" && <DisplayForm device={device} />}
      {current === "wifi" && <WifiPanel device={device} />}
      {current === "camera" && <CameraPanel device={device} />}
      {current === "arm" && <ArmPanel device={device} />}
      {current === "firmware" && <FirmwarePanel device={device} />}
    </section>
  );
}
