/**
 * Boards on USB (ADR 0035 phase 3): the service computer's serial ports, which device each is linked to, a
 * picker per device and "Find boards on USB", which resets the unlinked ESP boards one by one and links each
 * to the device that comes online after its reset. Only on the service computer: the ports are its own.
 */
import type { DeviceSummary } from "@vidar/protocol";
import { t } from "./i18n.tsx";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

/** The port picker of one device: none, or one of the computer's serial ports (ESP ones first). */
export function UsbPortPicker({ device }: { device: DeviceSummary }) {
  const { workspace, request } = useStore();
  const usb = workspace?.devices.usb;
  const link = useAction((port: string | null) =>
    request({ type: "device_port_link", deviceId: device.id, port }),
  );
  if (servedRemotely || !usb) return null;
  const ports = [...usb.ports].sort((a, b) => Number(b.esp) - Number(a.esp));
  const labelOf = (deviceId?: string) =>
    deviceId ? (workspace?.devices.list.find((d) => d.id === deviceId)?.label ?? deviceId) : undefined;
  return (
    <label className="esp-usb-pick">
      <span className="muted">{t("USB")}</span>
      <select
        aria-label={t("Serial port of {device}", { device: device.label })}
        value={device.port ?? ""}
        disabled={link.busy}
        onChange={(event) => void link.trigger(event.target.value || null)}
      >
        <option value="">{t("not linked")}</option>
        {device.port && !ports.some((p) => p.port === device.port) && (
          <option value={device.port}>{t("{port} (not plugged in)", { port: device.port })}</option>
        )}
        {ports.map((port) => {
          const owner = port.deviceId && port.deviceId !== device.id ? labelOf(port.deviceId) : undefined;
          return (
            <option key={port.port} value={port.port}>
              {port.port}
              {port.esp ? " · ESP" : ""}
              {owner ? ` · ${t("now {device}", { device: owner })}` : ""}
            </option>
          );
        })}
      </select>
      {link.error && (
        <span className="inline-error" role="alert">
          {link.error}
        </span>
      )}
    </label>
  );
}

/** The ports at a glance, esptool, and "Find boards on USB". */
export function UsbPanel() {
  const { workspace, request } = useStore();
  const usb = workspace?.devices.usb;
  const identify = useAction(() => request({ type: "device_usb_identify" }));
  if (servedRemotely || !usb) return null;
  const devices = workspace?.devices.list ?? [];
  const esp = usb.ports.filter((port) => port.esp);
  const unlinked = esp.filter((port) => !port.deviceId);
  return (
    <section className="panel esp-usb" aria-label={t("Boards on USB")}>
      <div className="esp-usb-head">
        <div>
          <h2>{t("Boards on USB")}</h2>
          <p className="muted">
            {esp.length === 0
              ? t("No ESP board is plugged into this computer.")
              : t(
                  "{count} ESP boards on this computer's serial ports; each linked board's output is kept in its folder's serial/.",
                  {
                    count: esp.length,
                  },
                )}{" "}
            {usb.esptool
              ? t("esptool: {command}.", { command: usb.esptool })
              : t("esptool is not installed, so flashing over USB waits for it (pip install esptool).")}
          </p>
        </div>
        {unlinked.length > 0 && (
          <button
            type="button"
            className="button button-secondary"
            disabled={identify.busy || usb.identifying}
            title={t("Resets each unlinked board and links it to the device that comes online right after.")}
            onClick={() => void identify.trigger()}
          >
            {usb.identifying ? t("Finding boards… (they reboot)") : t("Find boards on USB")}
          </button>
        )}
      </div>
      {esp.length > 0 && (
        <ul className="esp-usb-ports">
          {esp.map((port) => {
            const device = devices.find((d) => d.id === port.deviceId);
            return (
              <li key={port.port}>
                <span className="esp-dot" data-online={port.open || undefined} aria-hidden="true" />
                <span className="mono">{port.port}</span>
                <span className="muted">
                  {port.vid}:{port.pid}
                </span>
                <span>
                  {device
                    ? port.open
                      ? t("{device}, reading", { device: device.label })
                      : t("{device}, closed", { device: device.label })
                    : t("not linked")}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {identify.error && (
        <span className="inline-error" role="alert">
          {identify.error}
        </span>
      )}
    </section>
  );
}
