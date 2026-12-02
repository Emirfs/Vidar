/**
 * Where a device is and what it does (ADR 0022 §5), kept with the device itself: one line on its row of the
 * Devices page (site, the system it drives, a maintenance window in force) and its identity card at the top of
 * its Overview (`box_profile_set`). Field records › Sites lists the sites and links each device back here, so
 * a device is described and edited in one place.
 */
import type { DeviceSummary } from "@vidar/protocol";
import { useEffect, useMemo, useState } from "react";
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
          placeholder={t("e.g. MHI VRF outdoor unit 2")}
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
