/**
 * Where a device is and what it does (ADR 0022 §5), kept with the device itself: one line on its row of the
 * Devices page (site, the system it drives, a maintenance window in force) and its identity card at the top of
 * its Overview (`box_profile_set`). Field records › Sites lists the sites and links each device back here, so
 * a device is described and edited in one place.
 */
import type { DeviceSummary } from "@vidar/protocol";
import { type CSSProperties, useEffect, useMemo, useState } from "react";
import { useField } from "./fieldData.ts";
import { locale, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

/** The device's site, what it drives and the maintenance window over it (its own or its site's), if any. */
export function useDevicePlace(deviceId: string) {
  const { field } = useField();
  const profile = field.boxes.find((b) => b.deviceId === deviceId);
  const site = profile?.siteId ? field.sites.find((s) => s.id === profile.siteId) : undefined;
  const maintenance = field.maintenance.find(
    (m) =>
      (m.target.kind === "device" && m.target.id === deviceId) ||
      (m.target.kind === "site" && site !== undefined && m.target.id === site.id),
  );
  return { profile, site, maintenance, sites: field.sites };
}

/** One line on the device's row: where it is, what it drives, and a maintenance window in force. */
export function DevicePlaceLine({ deviceId }: { deviceId: string }) {
  const { profile, site, maintenance } = useDevicePlace(deviceId);
  const parts = [
    site ? t("at {site}", { site: site.name }) : t("no site"),
    profile?.system && t("drives {system}", { system: profile.system }),
    maintenance &&
      t("in maintenance until {time}", { time: new Date(maintenance.until).toLocaleString(locale()) }),
  ].filter(Boolean);
  return <span className="muted esp-meta">{parts.join(" · ")}</span>;
}

/** The identity card: site, the system it drives, when it was installed, notes. */
export function DeviceIdentityForm({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const { profile, sites } = useDevicePlace(device.id);
  const initial = useMemo(
    () => ({
      siteId: profile?.siteId ?? "",
      system: profile?.system ?? "",
      installedAt: profile?.installedAt ?? "",
      notes: profile?.notes ?? "",
    }),
    [profile],
  );
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial), [initial]);
  const save = useAction(() =>
    request({
      type: "box_profile_set",
      deviceId: device.id,
      siteId: form.siteId || null,
      system: form.system,
      installedAt: form.installedAt || null,
      notes: form.notes,
    }),
  );
  const changed = JSON.stringify(form) !== JSON.stringify(initial);
  return (
    <form
      className="bots-form device-identity"
      aria-label={t("Identity card of {name}", { name: device.label })}
      onSubmit={(event) => {
        event.preventDefault();
        void save.trigger();
      }}
    >
      <label className="field">
        <span className="field-label">{t("Site")}</span>
        <select value={form.siteId} onChange={(e) => setForm({ ...form, siteId: e.target.value })}>
          <option value="">{t("No site")}</option>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Drives")}</span>
        <input
          value={form.system}
          placeholder={t("e.g. rooftop unit 2")}
          onChange={(e) => setForm({ ...form, system: e.target.value })}
        />
      </label>
      <label className="field">
        <span className="field-label">{t("Installed")}</span>
        <input
          type="date"
          value={form.installedAt}
          onChange={(e) => setForm({ ...form, installedAt: e.target.value })}
        />
      </label>
      <label className="field">
        <span className="field-label">{t("Notes")}</span>
        <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </label>
      <div className="row-actions bots-form-wide">
        <button
          type="submit"
          className="button button-secondary button-small"
          disabled={!changed || save.busy}
        >
          {t("Save")}
        </button>
        {sites.length === 0 && (
          <span className="muted">{t("Sites are added under Field records › Sites.")}</span>
        )}
        {save.error && <span className="inline-error">{save.error}</span>}
      </div>
    </form>
  );
}

/**
 * Hues far apart on the colour wheel, in the order devices get them: the first ten devices never share one.
 * Past ten, the golden angle keeps each new hue away from its neighbours.
 */
const HUES = [24, 212, 140, 300, 62, 178, 340, 252, 100, 4];

/**
 * A device's colour: its place among the devices by when they were added, so it stays the same on every
 * screen and never changes while the device lives. The wall, its pane, its tab and its wire all wear it.
 */
export function deviceHue(devices: readonly DeviceSummary[], deviceId: string): number {
  const order = [...devices].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  const at = Math.max(
    0,
    order.findIndex((d) => d.id === deviceId),
  );
  return HUES[at] ?? Math.round((at * 137.508) % 360);
}

/** Two letters for the avatar: the initials of a two-word name, else its first two letters. */
export function monogram(label: string): string {
  const words = label
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  if (words.length >= 2) return `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`.toUpperCase();
  const word = words[0] ?? "?";
  return `${word[0]?.toUpperCase() ?? "?"}${word.slice(1, 2).toLowerCase()}`;
}

/** The CSS variables that carry a device's colour to everything drawn for it (`--id`, `--id-soft`). */
export function identityStyle(hue: number): CSSProperties {
  return { "--id-hue": hue } as CSSProperties;
}

export function useDeviceHue(deviceId: string): number {
  const { workspace } = useStore();
  const devices = workspace?.devices.list;
  return useMemo(() => deviceHue(devices ?? [], deviceId), [devices, deviceId]);
}

/**
 * A key that changes each time the board says something (an event, a heartbeat, a serial line): the avatar
 * beats once per change, so a wall of boards shows which ones are alive at a glance.
 */
function useBeat(deviceId: string): string {
  const { deviceEvents, deviceSerial } = useStore();
  const event = deviceEvents.get(deviceId)?.at(-1);
  const line = deviceSerial.get(deviceId)?.at(-1);
  return `${event?.at ?? ""}|${line?.at ?? ""}|${line?.text.length ?? 0}`;
}

/**
 * The device's face: its colour and monogram. A ring breathes while its agent works; it beats once with each
 * message from the board; it is grey while the board is offline.
 */
export function DeviceAvatar({
  device,
  size = "large",
}: {
  device: DeviceSummary;
  size?: "large" | "small";
}) {
  const hue = useDeviceHue(device.id);
  const beat = useBeat(device.id);
  const busy = device.agent.state === "thinking" || device.agent.state === "acting";
  return (
    <span
      className="dev-avatar"
      data-size={size}
      data-online={device.online || undefined}
      data-busy={busy || undefined}
      style={identityStyle(hue)}
      aria-hidden="true"
    >
      {monogram(device.label)}
      {size === "large" && <span key={beat} className="dev-avatar-beat" />}
    </span>
  );
}
