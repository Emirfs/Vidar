/**
 * Device cameras (ADR 0035 phase 5): an ESP32-CAM's live stream or snapshots, passed through the service
 * (`/camera/<token>/…`, so the desktop app's picture policy and a phone away from home both work), and the
 * board's own camera over MQTT. A device pane shows them as tiles; a camera pane shows one large with the
 * photos kept in the home's `camera/`; Watch cameras puts every camera in a grid.
 */
import type { CameraFeed, DeviceSummary, HomeFile } from "@vidar/protocol";
import { useEffect, useState } from "react";
import { serviceHttp } from "./Artifacts.tsx";
import { t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

/** How often a snapshot camera is asked for a new picture. */
const SNAPSHOT_EVERY_MS = 2_000;
const STRIP = 8;

/** One camera of the device, live: a stream as it comes, a snapshot camera every two seconds. */
export function CameraFeedView({ device, index }: { device: DeviceSummary; index: number }) {
  const feed = device.cameras?.[index];
  const [tick, setTick] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (feed?.kind !== "snapshot" || failed) return;
    const timer = setInterval(() => setTick((n) => n + 1), SNAPSHOT_EVERY_MS);
    return () => clearInterval(timer);
  }, [feed?.kind, failed]);
  if (!feed) return <p className="muted">{t("That camera is not set up on this device.")}</p>;
  const src = `${serviceHttp()}${feed.view}${feed.kind === "snapshot" || tick > 0 ? `?t=${tick}` : ""}`;
  return (
    <div className="cam-view">
      {failed ? (
        <div className="cam-failed">
          <span className="muted">{t("The camera does not answer.")}</span>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => {
              setFailed(false);
              setTick((n) => n + 1);
            }}
          >
            {t("Try again")}
          </button>
        </div>
      ) : (
        <img
          src={src}
          alt={t("{camera} of {device}", { camera: feed.name, device: device.label })}
          onError={() => setFailed(true)}
        />
      )}
      <span className="cam-label">
        <span className="cam-live" data-kind={feed.kind} aria-hidden="true" />
        {feed.name}
      </span>
    </div>
  );
}

/** The newest photos in the home's `camera/`, as small pictures; `stamp` asks for a fresh look. */
function PhotoStrip({ device, stamp }: { device: DeviceSummary; stamp: unknown }) {
  const { request } = useStore();
  const now = useNow(60_000);
  const [photos, setPhotos] = useState<readonly (HomeFile & { dataUrl?: string })[]>([]);
  const [shown, setShown] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` asks for a fresh look.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const list = await request({ type: "device_home_list", deviceId: device.id, folder: "camera" });
      const files = (list.homeFiles ?? [])
        .filter((f) => !f.folder && /\.(jpe?g|png)$/i.test(f.path))
        .slice(0, STRIP);
      const read = await Promise.all(
        files.map(async (file) => {
          const ack = await request({ type: "device_home_read", deviceId: device.id, path: file.path });
          return { ...file, ...(ack.homeFile?.dataUrl ? { dataUrl: ack.homeFile.dataUrl } : {}) };
        }),
      );
      if (alive) setPhotos(read);
    })();
    return () => {
      alive = false;
    };
  }, [device.id, stamp]);
  if (photos.length === 0) return <p className="muted cam-none">{t("No photo kept yet.")}</p>;
  const big = photos.find((p) => p.path === shown);
  return (
    <div className="cam-strip-wrap">
      {big?.dataUrl && (
        <button type="button" className="cam-shown" onClick={() => setShown(undefined)} title={t("Close")}>
          <img src={big.dataUrl} alt={big.path} />
          <span className="muted">{timeAgo(big.modifiedAt, now)}</span>
        </button>
      )}
      <ul className="cam-strip">
        {photos.map((photo) => (
          <li key={photo.path}>
            <button type="button" onClick={() => setShown(photo.path)} title={photo.path}>
              {photo.dataUrl ? (
                <img src={photo.dataUrl} alt={photo.path} />
              ) : (
                <span className="muted">…</span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The board's own camera over MQTT: slow (a photo comes in chunks), so one photo at a time. */
function BoardCamera({ device, onPhoto }: { device: DeviceSummary; onPhoto: () => void }) {
  const { request } = useStore();
  const [photo, setPhoto] = useState<string>();
  const take = useAction(
    () => request({ type: "device_camera", deviceId: device.id }),
    (ack) => {
      if (ack.photo) setPhoto(ack.photo.dataUrl);
      onPhoto();
    },
  );
  return (
    <div className="cam-board">
      <div className="cam-row">
        <span>{t("The board's own camera (over MQTT)")}</span>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={take.busy || !device.online}
          onClick={() => void take.trigger()}
        >
          {take.busy ? t("Taking a photo…") : t("Take a photo")}
        </button>
      </div>
      {photo && (
        <img className="cam-photo" src={photo} alt={t("Photo from {device}", { device: device.label })} />
      )}
      {take.error && (
        <span className="inline-error" role="alert">
          {take.error}
        </span>
      )}
    </div>
  );
}

/** Adds, changes and removes the device's cameras. */
function CameraEditor({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const [draft, setDraft] = useState<CameraFeed>({ name: "", url: "", kind: "stream" });
  const current: CameraFeed[] = (device.cameras ?? []).map(({ name, url, kind }) => ({ name, url, kind }));
  const save = useAction((cameras: CameraFeed[]) =>
    request({ type: "device_cameras_set", deviceId: device.id, cameras }),
  );
  return (
    <details className="cam-editor">
      <summary>{t("Cameras on the network ({count})", { count: current.length })}</summary>
      <ul className="cam-feeds">
        {current.map((feed, index) => (
          <li key={`${feed.name} ${feed.url}`}>
            <span>{feed.name}</span>
            <span className="muted mono">{feed.url}</span>
            <span className="muted">{feed.kind === "stream" ? t("stream") : t("snapshots")}</span>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => void save.trigger(current.filter((_, i) => i !== index))}
            >
              {t("Remove")}
            </button>
          </li>
        ))}
      </ul>
      <form
        className="cam-add"
        onSubmit={(event) => {
          event.preventDefault();
          if (!draft.name.trim() || !draft.url.trim()) return;
          void save
            .trigger([...current, { ...draft, name: draft.name.trim(), url: draft.url.trim() }])
            .then(() => setDraft({ name: "", url: "", kind: "stream" }));
        }}
      >
        <input
          aria-label={t("Camera name")}
          placeholder={t("Gripper")}
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
        <input
          className="mono"
          aria-label={t("Camera address")}
          placeholder="http://192.168.1.50:81/stream"
          value={draft.url}
          onChange={(e) => setDraft({ ...draft, url: e.target.value })}
        />
        <select
          aria-label={t("Kind of camera address")}
          value={draft.kind}
          onChange={(e) => setDraft({ ...draft, kind: e.target.value as CameraFeed["kind"] })}
        >
          <option value="stream">{t("MJPEG stream")}</option>
          <option value="snapshot">{t("Snapshot address")}</option>
        </select>
        <button type="submit" className="button button-secondary button-small" disabled={save.busy}>
          {t("Add camera")}
        </button>
      </form>
      {save.error && (
        <span className="inline-error" role="alert">
          {save.error}
        </span>
      )}
    </details>
  );
}

/** A camera tile's actions: keep a frame in the home, open it large. */
function FeedActions({
  device,
  index,
  onSaved,
}: {
  device: DeviceSummary;
  index: number;
  onSaved: () => void;
}) {
  const { request } = useStore();
  const { open } = useNav();
  const snapshot = useAction(
    () => request({ type: "device_camera_snapshot", deviceId: device.id, camera: index }),
    onSaved,
  );
  return (
    <div className="cam-actions">
      <button
        type="button"
        className="button button-secondary button-small"
        disabled={snapshot.busy}
        onClick={() => void snapshot.trigger()}
      >
        {t("Keep a frame")}
      </button>
      <button
        type="button"
        className="button button-secondary button-small"
        onClick={() => open({ page: "camera", deviceId: device.id, camera: index }, "right")}
      >
        {t("Large")}
      </button>
      {snapshot.error && (
        <span className="inline-error" role="alert">
          {snapshot.error}
        </span>
      )}
    </div>
  );
}

/** The cameras tab of a device pane: every camera as a tile, the board's own camera, the photos and the setup. */
export function DeviceCameras({ device }: { device: DeviceSummary }) {
  const [stamp, setStamp] = useState(0);
  const saved = () => setStamp((n) => n + 1);
  const feeds = device.cameras ?? [];
  return (
    <div className="cam-tab">
      {feeds.length > 0 && (
        <div className="cam-tiles">
          {feeds.map((feed, index) => (
            <div key={feed.view} className="cam-tile">
              <CameraFeedView device={device} index={index} />
              <FeedActions device={device} index={index} onSaved={saved} />
            </div>
          ))}
        </div>
      )}
      <BoardCamera device={device} onPhoto={saved} />
      <h3 className="cam-heading">{t("Kept photos")}</h3>
      <PhotoStrip device={device} stamp={stamp} />
      <CameraEditor device={device} />
    </div>
  );
}

/** One camera, large, in a pane of its own (-1: the board's own camera). */
export function CameraPane({ deviceId, camera }: { deviceId: string; camera: number }) {
  const { workspace, request } = useStore();
  const [stamp, setStamp] = useState(0);
  const device = workspace?.devices.list.find((d) => d.id === deviceId);
  const snapshot = useAction(
    () => request({ type: "device_camera_snapshot", deviceId, camera }),
    () => setStamp((n) => n + 1),
  );
  if (!workspace) return null;
  if (!device)
    return (
      <div className="cam-pane">
        <p className="muted">{t("This device was removed from Vidar.")}</p>
      </div>
    );
  const feed = camera >= 0 ? device.cameras?.[camera] : undefined;
  return (
    <div className="cam-pane">
      <header className="dp-head">
        <span className="esp-dot" data-online={device.online || undefined} aria-hidden="true" />
        <div className="dp-title">
          <strong>{feed?.name ?? t("Board camera")}</strong>
          <span className="muted">{device.label}</span>
        </div>
        {feed && (
          <div className="dp-actions">
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={snapshot.busy}
              onClick={() => void snapshot.trigger()}
            >
              {t("Keep a frame")}
            </button>
          </div>
        )}
        {snapshot.error && (
          <span className="inline-error dp-error" role="alert">
            {snapshot.error}
          </span>
        )}
      </header>
      <div className="cam-stage">
        {feed ? (
          <CameraFeedView device={device} index={camera} />
        ) : (
          <BoardCamera device={device} onPhoto={() => setStamp((n) => n + 1)} />
        )}
      </div>
      <PhotoStrip device={device} stamp={stamp} />
    </div>
  );
}
