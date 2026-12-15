/**
 * The prompt for a downloaded release (ADR 0044, `updater.ts`): "Vidar 0.2.0 is ready", with Restart now and
 * Later. Restart moves the service to the release first, then installs the app; while the app cannot reach
 * the service (another protocol, or none running) it installs the app alone.
 */
import { t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { installUpdate, updateLater, useUpdate } from "./updater.ts";

/** Restart now: the service moves to the release first, unless the app cannot reach it, then the app installs. */
export function useRestartToUpdate(): () => void {
  const { connection, request } = useStore();
  const moveService = async (version: string): Promise<string | undefined> => {
    const ack = await request({ type: "service_update", version });
    return ack.ok ? undefined : (ack.error ?? t("The service could not update."));
  };
  return () => void installUpdate(connection.state === "connected" ? moveService : undefined);
}

export function UpdatePrompt() {
  const update = useUpdate();
  const restart = useRestartToUpdate();

  if (update.phase === "ready" && !update.later) {
    return (
      <div className="update-prompt" role="status">
        <span className="update-prompt-text">
          {t("Vidar {version} is ready. Restart to update the app and the service.", {
            version: update.version,
          })}
        </span>
        <span className="update-prompt-actions">
          <button type="button" className="button button-secondary button-small" onClick={updateLater}>
            {t("Later")}
          </button>
          <button type="button" className="button button-primary button-small" onClick={restart}>
            {t("Restart now")}
          </button>
        </span>
      </div>
    );
  }
  if (update.phase === "installing") {
    return (
      <div className="update-prompt" role="status">
        <span className="update-prompt-text">
          {update.step === "service"
            ? t("Moving the service to Vidar {version}…", { version: update.version })
            : t("Installing Vidar {version}; the app reopens by itself.", { version: update.version })}
        </span>
      </div>
    );
  }
  // A failed check stays on the Overview; only a failed install interrupts.
  if (update.phase === "failed" && update.version) {
    return (
      <div className="update-prompt" role="alert">
        <span className="update-prompt-text">
          {update.service
            ? t("The service did not move to Vidar {version}: {error}", {
                version: update.version,
                error: update.error,
              })
            : t("Vidar {version} did not install: {error}", { version: update.version, error: update.error })}
        </span>
        <span className="update-prompt-actions">
          <button type="button" className="button button-secondary button-small" onClick={updateLater}>
            {t("Close")}
          </button>
          {update.service && (
            <button
              type="button"
              className="button button-secondary button-small"
              title={t("The app may not reach the service until the service is updated too.")}
              onClick={() => void installUpdate()}
            >
              {t("Update the app only")}
            </button>
          )}
        </span>
      </div>
    );
  }
  return null;
}
