/**
 * Remote access: cockpit on the phone (ADR 0014). A second listener, off until turned on here, serves
 * the app to paired devices only. Pairing shows a QR code with a one-time code; each paired device gets
 * its own token and can be revoked. Tailscale or Cloudflare's quick tunnel give it an HTTPS address,
 * which browsers need for the microphone.
 */
import { DEFAULT_REMOTE_PORT, DEFAULT_SERVICE_PORT, type RemoteView } from "@cockpit/protocol";
import { useEffect, useState } from "react";
import { formatClock } from "./format.ts";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span className="inline-error" role="alert">
      {error}
    </span>
  ) : null;
}

/** The addresses the listener can bind to, explained. */
function hostOptions(view: RemoteView): { value: string; label: string }[] {
  const options = [
    { value: "127.0.0.1", label: "127.0.0.1 · this computer only (for Tailscale or Cloudflare)" },
    ...view.interfaces
      .filter((i) => i.address !== "127.0.0.1")
      .map((i) => ({
        value: i.address,
        label: `${i.address} · ${i.address.startsWith("100.") ? `${i.name} (Tailscale)` : i.name}`,
      })),
    { value: "0.0.0.0", label: "0.0.0.0 · every network of this computer" },
  ];
  return options.some((o) => o.value === view.host)
    ? options
    : [...options, { value: view.host, label: view.host }];
}

function ListenerSection({ view }: { view: RemoteView }) {
  const { request } = useStore();
  const [form, setForm] = useState({ enabled: view.enabled, host: view.host, port: String(view.port) });
  // The service's settings replace what was typed whenever they change (here or in another window).
  useEffect(
    () => setForm({ enabled: view.enabled, host: view.host, port: String(view.port) }),
    [view.enabled, view.host, view.port],
  );
  const port = Number(form.port);
  const valid = Number.isInteger(port) && port >= 0 && port <= 65_535;
  const save = useAction(() => request({ type: "remote_set", enabled: form.enabled, host: form.host, port }));
  const changed = form.enabled !== view.enabled || form.host !== view.host || port !== view.port;
  const status = view.listening
    ? { text: `On · port ${view.listening}` }
    : view.enabled
      ? { text: "Not listening", tone: "negative" }
      : { text: "Off" };

  return (
    <section className="panel" aria-labelledby="remote-title">
      <div className="panel-head">
        <h2 className="panel-title" id="remote-title">
          Remote access
        </h2>
        <span className="account-status" data-tone={status.tone}>
          {status.text}
        </span>
      </div>
      <p className="field-hint">
        A second address for your phone and other devices. Every request needs a paired device's token, except
        the pairing page and the WhatsApp webhook (which Meta signs). The app on this computer keeps using
        127.0.0.1:{DEFAULT_SERVICE_PORT} without a token.
      </p>
      {view.error && (
        <p className="inline-error" role="alert">
          {view.error}
        </p>
      )}
      {!view.webApp && (
        <p className="pairing-code">
          The web app is not built yet, so a phone would get only the connection. Build it with{" "}
          <code>bun run --cwd apps/desktop build</code>.
        </p>
      )}
      <form
        className="remote-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) void save.trigger();
        }}
      >
        <label className="check">
          <input
            type="checkbox"
            checked={form.enabled}
            disabled={servedRemotely}
            onChange={(event) => setForm((now) => ({ ...now, enabled: event.target.checked }))}
          />
          Turn remote access on
        </label>
        <div className="field-row">
          <label className="field">
            <span className="field-label">Address</span>
            <select
              value={form.host}
              disabled={servedRemotely}
              onChange={(event) => setForm((now) => ({ ...now, host: event.target.value }))}
            >
              {hostOptions(view).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Port</span>
            <input
              inputMode="numeric"
              value={form.port}
              disabled={servedRemotely}
              placeholder={String(DEFAULT_REMOTE_PORT)}
              onChange={(event) => setForm((now) => ({ ...now, port: event.target.value.trim() }))}
            />
          </label>
        </div>
        {form.host !== "127.0.0.1" && (
          <span className="field-hint">
            Devices on that network can open the pairing page directly. Over plain http browsers keep the
            microphone off, so calls need the HTTPS of Tailscale or the Cloudflare tunnel.
          </span>
        )}
        <div className="row-actions">
          <button
            type="submit"
            className="button button-primary"
            disabled={!changed || !valid || save.busy || servedRemotely}
          >
            {save.busy ? "Saving…" : "Save"}
          </button>
          <ErrorLine error={save.error} />
        </div>
      </form>
    </section>
  );
}

function PairSection({ view }: { view: RemoteView }) {
  const { request } = useStore();
  const [base, setBase] = useState("");
  const chosen = view.addresses.includes(base) ? base : view.addresses[0];
  const pair = useAction(() => request({ type: "remote_pair", ...(chosen ? { baseUrl: chosen } : {}) }));
  const pairing = view.pairing;

  return (
    <section className="panel" aria-labelledby="pair-title">
      <div className="panel-head">
        <h2 className="panel-title" id="pair-title">
          Pair a device
        </h2>
      </div>
      <p className="field-hint">
        Scan the QR code with the phone's camera, or open the address and type the code. The device keeps a
        long random token of its own; cockpit stores only a hash of it.
      </p>
      {view.addresses.length > 1 && (
        <label className="field">
          <span className="field-label">The phone opens</span>
          <select value={chosen} onChange={(event) => setBase(event.target.value)}>
            {view.addresses.map((address) => (
              <option key={address} value={address}>
                {address}
              </option>
            ))}
          </select>
        </label>
      )}
      {pairing && (
        <div className="qr-box">
          {pairing.qrSvg && (
            <img
              className="qr-image"
              alt="QR code that opens the pairing page"
              src={`data:image/svg+xml;utf8,${encodeURIComponent(pairing.qrSvg)}`}
            />
          )}
          <p>
            Valid until {formatClock(pairing.expiresAt)}, for one device.
            <br />
            <code className="mono pairing-command">{pairing.url}</code>
            <br />
            Code: <code className="mono">{pairing.code}</code>
          </p>
        </div>
      )}
      <div className="row-actions">
        <button
          type="button"
          className="button button-primary"
          disabled={!view.listening || pair.busy || servedRemotely}
          onClick={() => void pair.trigger()}
        >
          {pairing ? "New code" : "Pair a device"}
        </button>
        <ErrorLine error={pair.error} />
      </div>
    </section>
  );
}

function DevicesSection({ view }: { view: RemoteView }) {
  const { request } = useStore();
  const now = useNow(30_000);
  const revoke = useAction((deviceId: string) => request({ type: "remote_revoke", deviceId }));
  return (
    <section className="panel" aria-labelledby="devices-title">
      <div className="panel-head">
        <h2 className="panel-title" id="devices-title">
          Devices
        </h2>
        <span className="account-status">{view.devices.length} paired</span>
      </div>
      {view.devices.length === 0 ? (
        <p className="muted">No device is paired.</p>
      ) : (
        <ul className="device-list">
          {view.devices.map((device) => (
            <li key={device.id} className="device-row">
              <div className="device-text">
                <strong>{device.name}</strong>
                <span className="muted">
                  Paired {timeAgo(device.pairedAt, now)} ·{" "}
                  {device.lastSeenAt ? `last seen ${timeAgo(device.lastSeenAt, now)}` : "not seen since"}
                </span>
              </div>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={revoke.busy || servedRemotely}
                onClick={() => void revoke.trigger(device.id)}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      <ErrorLine error={revoke.error} />
      <p className="field-hint">Revoking stops the device's token at once and closes its open connections.</p>
    </section>
  );
}

function TunnelsSection({ view }: { view: RemoteView }) {
  const { request } = useStore();
  const { cloudflared, tailscale } = view.tunnels;
  const toggle = useAction((on: boolean) => request({ type: "remote_tunnel", on }));
  const running = cloudflared.state === "on" || cloudflared.state === "starting";

  return (
    <section className="panel" aria-labelledby="tunnels-title">
      <div className="panel-head">
        <h2 className="panel-title" id="tunnels-title">
          From anywhere, with HTTPS
        </h2>
      </div>
      <p className="field-hint">
        Browsers allow the microphone (calls, voice notes) only on HTTPS pages. Both ways below give remote
        access an HTTPS address without opening a port on your router. cockpit never installs them.
      </p>

      <h3 className="remote-subtitle">Tailscale (recommended)</h3>
      {tailscale.installed ? (
        <>
          <p>
            Only your own devices in your tailnet can reach it. With remote access on 127.0.0.1, run once in a
            terminal:
          </p>
          <code className="mono pairing-command">{tailscale.command}</code>
          <p className="field-hint">
            {tailscale.dnsName
              ? `Then open https://${tailscale.dnsName} on the phone (Tailscale installed and signed in there too).`
              : "Then open https://<this computer>.<your tailnet>.ts.net on the phone (MagicDNS and HTTPS certificates on in the Tailscale admin console)."}
          </p>
        </>
      ) : (
        <p className="muted">
          Not installed. Get it from tailscale.com, sign in on this computer and the phone, and turn on
          MagicDNS and HTTPS certificates in its admin console.
        </p>
      )}

      <h3 className="remote-subtitle">Cloudflare quick tunnel</h3>
      {cloudflared.installed ? (
        <>
          <p>
            A random public https://….trycloudflare.com address while it runs, no account needed. Anyone who
            finds it reaches only the pairing page; everything else needs a paired device.
          </p>
          {cloudflared.url && <code className="mono pairing-command">{cloudflared.url}</code>}
          {cloudflared.state === "starting" && <p className="muted">Starting the tunnel…</p>}
          {cloudflared.error && (
            <p className="inline-error" role="alert">
              {cloudflared.error}
            </p>
          )}
          <div className="row-actions">
            <button
              type="button"
              className={running ? "button button-secondary" : "button button-primary"}
              disabled={toggle.busy || (!running && !view.listening) || servedRemotely}
              onClick={() => void toggle.trigger(!running)}
            >
              {running ? "Stop the tunnel" : "Start a quick tunnel"}
            </button>
            <ErrorLine error={toggle.error} />
          </div>
          <p className="field-hint">
            The address changes every time the tunnel starts: pair again after a restart.
          </p>
        </>
      ) : (
        <p className="muted">
          Not installed. Install cloudflared (for example{" "}
          <code>winget install --id Cloudflare.cloudflared</code>
          ), then come back here.
        </p>
      )}
    </section>
  );
}

export function RemotePage() {
  const { workspace } = useStore();
  const view = workspace?.remote;
  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>Remote access</h1>
          <p className="title-line">
            cockpit on your phone: chats, inbox, approvals and calls, from anywhere, for paired devices only.
          </p>
        </div>
      </div>
      {servedRemotely && (
        <p className="pairing-code">
          You are on a paired device. Remote access is changed only on the computer cockpit runs on.
        </p>
      )}
      {view && (
        <>
          <ListenerSection view={view} />
          <PairSection view={view} />
          <DevicesSection view={view} />
          <TunnelsSection view={view} />
        </>
      )}
    </div>
  );
}
