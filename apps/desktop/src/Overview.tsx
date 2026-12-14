import { isBusy, type ServiceStatus, type TelegramState, type WhatsAppState } from "@vidar/protocol";
import { formatClock, formatDuration } from "./format.ts";
import { msg, percent, plural, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { SERVICE_URL } from "./pwa.ts";
import { RunRow } from "./RunsPage.tsx";
import { budgetScopeLabel, money } from "./SpendPage.tsx";
import { type Connection, useStore } from "./store.tsx";
import { needsYou, StatusMark, useNow } from "./ui.tsx";
import { checkForUpdate, UPDATES_ENABLED, type UpdateState, useAppVersion, useUpdate } from "./updater.ts";

/** What the last look for a newer release found (ADR 0044); also the status bar version's tooltip. */
export function updateLine(update: UpdateState): string {
  switch (update.phase) {
    case "idle":
      return t("Not checked yet");
    case "checking":
      return t("Checking for updates…");
    case "current":
      return t("Up to date · checked at {time}", { time: formatClock(new Date(update.checkedAt)) });
    case "downloading":
      return t("Downloading {version}…", { version: update.version });
    case "ready":
      return t("{version} is ready to install", { version: update.version });
    case "installing":
      return t("Installing {version}…", { version: update.version });
    case "failed":
      return t("Could not check: {error}", { error: update.error });
  }
}

function connectionLine(connection: Connection, now: number): string {
  switch (connection.state) {
    case "connecting":
      return t("Connecting to the service…");
    case "connected":
      return t("The service has been running for {duration}.", {
        duration: formatDuration(now - Date.parse(connection.status.startedAt)),
      });
    case "retrying": {
      const seconds = Math.max(0, Math.ceil((connection.retryAt - now) / 1000));
      return t("The service is not reachable. Trying again in {seconds} s.", { seconds });
    }
    case "incompatible":
      return connection.reason;
  }
}

const STATE_LABEL: Record<Connection["state"], string> = {
  connecting: msg("Connecting"),
  connected: msg("Running"),
  retrying: msg("Unreachable"),
  incompatible: msg("Needs update"),
};

const CHANNEL_LABEL: Record<TelegramState | WhatsAppState, string> = {
  not_configured: msg("Not configured"),
  connecting: msg("Connecting"),
  scan_qr: msg("Waiting for QR scan"),
  connected: msg("Connected"),
  error: msg("Error"),
};

export function Overview() {
  const { connection, reconnect: onReconnect, workspace } = useStore();
  const { go, open, newRun } = useNav();
  const now = useNow(1000);
  const runs = workspace?.runs ?? [];
  const waiting = runs.filter(needsYou);
  const working = runs.filter((r) => isBusy(r.status) && !needsYou(r));
  const status: ServiceStatus | undefined =
    connection.state === "connected"
      ? connection.status
      : connection.state === "retrying"
        ? connection.lastStatus
        : undefined;
  const live = connection.state === "connected";
  const budgets = workspace?.budgets ?? [];
  const update = useUpdate();
  const appVersion = useAppVersion();

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Overview")}</h1>
          <p className="title-line" aria-live="polite">
            {connectionLine(connection, now)}
          </p>
        </div>
        {(connection.state === "retrying" || connection.state === "incompatible") && (
          <button type="button" className="button button-primary" onClick={onReconnect}>
            {t("Reconnect now")}
          </button>
        )}
      </div>

      <section className="panel" aria-labelledby="service-title">
        <div className="panel-head">
          <h2 className="panel-title" id="service-title">
            {t("Service")}
          </h2>
          <span className="panel-note mono">{SERVICE_URL}</span>
        </div>
        <div className="strip">
          <div className="cell">
            <div className="cell-label">{t("State")}</div>
            <div className="cell-value state">
              <span className="state-dot" data-state={connection.state} />
              {t(STATE_LABEL[connection.state])}
            </div>
            <div className="cell-sub">
              {status ? t("Up since {time}", { time: formatClock(status.startedAt) }) : t("No contact yet")}
            </div>
          </div>
          <div className="cell">
            <div className="cell-label">{t("Uptime")}</div>
            <div className="cell-value">
              {status && live ? formatDuration(now - Date.parse(status.startedAt)) : "—"}
            </div>
            <div className="cell-sub">
              {status ? t("Version {version}", { version: status.serviceVersion }) : "—"}
            </div>
          </div>
          {appVersion && (
            <div className="cell">
              <div className="cell-label">{t("App")}</div>
              <div className="cell-value">{`v${appVersion}`}</div>
              <div className="cell-sub">
                {UPDATES_ENABLED ? (
                  <button
                    type="button"
                    className="link-button"
                    title={t("Check for updates")}
                    disabled={update.phase === "checking" || update.phase === "downloading"}
                    onClick={() => void checkForUpdate()}
                  >
                    {updateLine(update)}
                  </button>
                ) : (
                  t("A development build; it does not update itself")
                )}
              </div>
            </div>
          )}
          <div className="cell">
            <div className="cell-label">{t("Connected clients")}</div>
            <div className="cell-value">{status && live ? status.clients : "—"}</div>
            <div className="cell-sub">{t("Including this window")}</div>
          </div>
          <div className="cell">
            <div className="cell-label">{t("Database schema")}</div>
            <div className="cell-value">{status ? `v${status.database.schemaVersion}` : "—"}</div>
            <div className="cell-sub">
              {status ? plural(status.database.workspaces, "{count} workspace", "{count} workspaces") : "—"}
            </div>
          </div>
        </div>
      </section>

      <div className="grid">
        <section className="panel span-8" aria-labelledby="waiting-title">
          <div className="panel-head">
            <h2 className="panel-title" id="waiting-title">
              {t("Waiting for you")}
            </h2>
            <span className="pill">{waiting.length}</span>
          </div>
          {waiting.length === 0 ? (
            <div className="empty">
              <strong>{t("Nothing is waiting.")}</strong>
              <span className="muted">{t("Runs that need an approval or an answer show up here.")}</span>
              <div>
                <button type="button" className="button button-primary" onClick={() => newRun()}>
                  {t("New run")}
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
              {t("View all {count}", { count: waiting.length })}
            </button>
          )}
        </section>

        <section className="panel span-4" aria-labelledby="working-title">
          <div className="panel-head">
            <h2 className="panel-title" id="working-title">
              {t("Working")}
            </h2>
            <span className="pill">{working.length}</span>
          </div>
          {working.length === 0 ? (
            <p className="muted empty-line">{t("No run is busy right now.")}</p>
          ) : (
            <ul className="compact-list">
              {working.slice(0, 6).map((run) => (
                <li key={run.id}>
                  <button
                    type="button"
                    className="compact-row"
                    onClick={(event) => open({ page: "run", runId: run.id }, event)}
                  >
                    <StatusMark status={run.status} />
                    <span className="compact-title">{run.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="link-button" onClick={() => go({ page: "runs" })}>
            {t("All runs")}
          </button>
        </section>

        <section className="panel span-6" aria-labelledby="spend-title">
          <div className="panel-head">
            <h2 className="panel-title" id="spend-title">
              {t("Spend today")}
            </h2>
          </div>
          <dl className="details">
            <dt>{t("Billed")}</dt>
            <dd>{money(workspace?.spendToday.billedUsd ?? 0)}</dd>
            <dt>{t("Estimated")}</dt>
            <dd>≈{money(workspace?.spendToday.estimatedUsd ?? 0)}</dd>
            <dt>{t("Budgets")}</dt>
            <dd className={budgets.length === 0 ? "muted" : undefined}>
              {budgets.length === 0
                ? t("None set")
                : budgets
                    .map(
                      (b) =>
                        `${budgetScopeLabel(b.budget, workspace)} ${percent(Math.round((b.spentUsd / b.budget.dailyUsd) * 100))}`,
                    )
                    .join(" · ")}
            </dd>
          </dl>
          <button type="button" className="link-button" onClick={() => go({ page: "spend" })}>
            {t("Open Spend")}
          </button>
        </section>

        <section className="panel span-6" aria-labelledby="channels-title">
          <div className="panel-head">
            <h2 className="panel-title" id="channels-title">
              {t("Channels")}
            </h2>
          </div>
          <dl className="details">
            <dt>Telegram</dt>
            <dd>
              <span className="pill">{t(CHANNEL_LABEL[workspace?.telegram.state ?? "not_configured"])}</span>
            </dd>
            <dt>WhatsApp</dt>
            <dd>
              <span className="pill">{t(CHANNEL_LABEL[workspace?.whatsapp.state ?? "not_configured"])}</span>
            </dd>
            <dt>{t("Voice")}</dt>
            <dd className="muted">
              {workspace?.voice.speechToText.state === "ready"
                ? t("Speech to text ready")
                : t("Speech to text not downloaded")}
            </dd>
            <dt>{t("Autopilots")}</dt>
            <dd className="muted">{t("None scheduled")}</dd>
          </dl>
        </section>
      </div>
    </div>
  );
}
