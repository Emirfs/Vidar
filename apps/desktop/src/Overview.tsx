import type { ServiceStatus } from "@cockpit/protocol";
import { useEffect, useState } from "react";
import { formatClock, formatDuration } from "./format.ts";
import { useNav } from "./nav.tsx";
import { RunRow } from "./RunsPage.tsx";
import { type Connection, SERVICE_URL, useStore } from "./store.tsx";
import { isLive, needsYou, StatusMark } from "./ui.tsx";

/** Re-renders every `ms` so durations computed from timestamps stay current without asking the service. */
function useNow(ms: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}

function connectionLine(connection: Connection, now: number): string {
  switch (connection.state) {
    case "connecting":
      return "Connecting to the service…";
    case "connected":
      return `The service has been running for ${formatDuration(now - Date.parse(connection.status.startedAt))}.`;
    case "retrying": {
      const seconds = Math.max(0, Math.ceil((connection.retryAt - now) / 1000));
      return `The service is not reachable. Trying again in ${seconds} s.`;
    }
    case "incompatible":
      return connection.reason;
  }
}

const STATE_LABEL: Record<Connection["state"], string> = {
  connecting: "Connecting",
  connected: "Running",
  retrying: "Unreachable",
  incompatible: "Needs update",
};

export function Overview() {
  const { connection, reconnect: onReconnect, workspace } = useStore();
  const { go, newRun } = useNav();
  const now = useNow(1000);
  const runs = workspace?.runs ?? [];
  const waiting = runs.filter(needsYou);
  const working = runs.filter((r) => isLive(r) && !needsYou(r));
  const status: ServiceStatus | undefined =
    connection.state === "connected"
      ? connection.status
      : connection.state === "retrying"
        ? connection.lastStatus
        : undefined;
  const live = connection.state === "connected";

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>Overview</h1>
          <p className="title-line" aria-live="polite">
            {connectionLine(connection, now)}
          </p>
        </div>
        {(connection.state === "retrying" || connection.state === "incompatible") && (
          <button type="button" className="button button-primary" onClick={onReconnect}>
            Reconnect now
          </button>
        )}
      </div>

      <section className="panel" aria-labelledby="service-title">
        <div className="panel-head">
          <h2 className="panel-title" id="service-title">
            Service
          </h2>
          <span className="panel-note mono">{SERVICE_URL}</span>
        </div>
        <div className="strip">
          <div className="cell">
            <div className="cell-label">State</div>
            <div className="cell-value state">
              <span className="state-dot" data-state={connection.state} />
              {STATE_LABEL[connection.state]}
            </div>
            <div className="cell-sub">
              {status ? `Up since ${formatClock(status.startedAt)}` : "No contact yet"}
            </div>
          </div>
          <div className="cell">
            <div className="cell-label">Uptime</div>
            <div className="cell-value">
              {status && live ? formatDuration(now - Date.parse(status.startedAt)) : "—"}
            </div>
            <div className="cell-sub">{status ? `Version ${status.serviceVersion}` : "—"}</div>
          </div>
          <div className="cell">
            <div className="cell-label">Connected clients</div>
            <div className="cell-value">{status && live ? status.clients : "—"}</div>
            <div className="cell-sub">Including this window</div>
          </div>
          <div className="cell">
            <div className="cell-label">Database schema</div>
            <div className="cell-value">{status ? `v${status.database.schemaVersion}` : "—"}</div>
            <div className="cell-sub">
              {status
                ? `${status.database.workspaces} workspace${status.database.workspaces === 1 ? "" : "s"}`
                : "—"}
            </div>
          </div>
        </div>
      </section>

      <div className="grid">
        <section className="panel span-8" aria-labelledby="waiting-title">
          <div className="panel-head">
            <h2 className="panel-title" id="waiting-title">
              Waiting for you
            </h2>
            <span className="pill">{waiting.length}</span>
          </div>
          {waiting.length === 0 ? (
            <div className="empty">
              <strong>Nothing is waiting.</strong>
              <span className="muted">Runs that need an approval or finished their turn show up here.</span>
              <div>
                <button type="button" className="button button-primary" onClick={() => newRun()}>
                  New run
                </button>
              </div>
            </div>
          ) : (
            <ul className="run-list">
              {waiting.slice(0, 5).map((run) => (
                <RunRow key={run.id} run={run} />
              ))}
            </ul>
          )}
          {waiting.length > 5 && (
            <button type="button" className="link-button" onClick={() => go({ page: "runs" })}>
              View all {waiting.length}
            </button>
          )}
        </section>

        <section className="panel span-4" aria-labelledby="working-title">
          <div className="panel-head">
            <h2 className="panel-title" id="working-title">
              Working
            </h2>
            <span className="pill">{working.length}</span>
          </div>
          {working.length === 0 ? (
            <p className="muted empty-line">No run is busy right now.</p>
          ) : (
            <ul className="compact-list">
              {working.slice(0, 6).map((run) => (
                <li key={run.id}>
                  <button
                    type="button"
                    className="compact-row"
                    onClick={() => go({ page: "run", runId: run.id })}
                  >
                    <StatusMark status={run.status} />
                    <span className="compact-title">{run.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="link-button" onClick={() => go({ page: "runs" })}>
            All runs
          </button>
        </section>

        <section className="panel span-6" aria-labelledby="spend-title">
          <div className="panel-head">
            <h2 className="panel-title" id="spend-title">
              Spend today
            </h2>
          </div>
          <dl className="details">
            <dt>Tokens</dt>
            <dd className="muted">Not tracked yet</dd>
            <dt>Estimated cost</dt>
            <dd className="muted">—</dd>
            <dt>Budgets</dt>
            <dd className="muted">None set</dd>
          </dl>
        </section>

        <section className="panel span-6" aria-labelledby="channels-title">
          <div className="panel-head">
            <h2 className="panel-title" id="channels-title">
              Channels
            </h2>
          </div>
          <dl className="details">
            <dt>Telegram</dt>
            <dd>
              <span className="pill">Not configured</span>
            </dd>
            <dt>WhatsApp</dt>
            <dd>
              <span className="pill">Not configured</span>
            </dd>
            <dt>Autopilots</dt>
            <dd className="muted">None scheduled</dd>
          </dl>
        </section>
      </div>
    </div>
  );
}
