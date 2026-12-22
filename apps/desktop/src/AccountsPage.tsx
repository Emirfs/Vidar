import type { AccountView, ProviderView, RotationMode } from "@vidar/protocol";
import { weeklyPace } from "@vidar/protocol";
import { useState } from "react";
import { locale, msg, plural, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { offeredModels } from "./offeredModels.ts";
import { isStale, startedOver, windowLabel } from "./quota.ts";
import { useStore } from "./store.tsx";
import { useAction, useNow } from "./ui.tsx";

const KIND_LABEL: Record<AccountView["kind"], string> = {
  api_key: msg("API key"),
  oauth: msg("Subscription"),
  local: msg("Local"),
};

function accountStatus(
  account: AccountView,
  now = Date.now(),
): { text: string; tone?: "warning" | "negative" } {
  if (account.needsLogin) return { text: t("Needs login"), tone: "negative" };
  if (account.limitedUntil && Date.parse(account.limitedUntil) > now) {
    const until = new Date(account.limitedUntil).toLocaleTimeString(locale(), {
      hour: "2-digit",
      minute: "2-digit",
    });
    return { text: t("Limited until {time}", { time: until }), tone: "warning" };
  }
  return { text: t("Ready") };
}

function Quota({ account, now }: { account: AccountView; now: number }) {
  const snap = account.quota;
  const supported =
    account.kind === "oauth" && (account.provider === "anthropic" || account.provider === "openai");
  if (!snap)
    return (
      <small className="muted">
        {account.kind === "local"
          ? t("Plan quota: not applicable (local endpoint).")
          : supported
            ? t("Plan quota: unknown until the provider reports a window.")
            : t("Plan quota: short and weekly windows are not supported for this connection.")}
      </small>
    );
  const pace = weeklyPace(snap, now);
  return (
    <details>
      <summary>
        {t("Provider quota · {time}", { time: new Date(snap.observedAt).toLocaleString(locale()) })}
      </summary>
      <ul>
        {[...snap.windows, ...(snap.modelWindows ?? [])].map((w) => {
          const label = "model" in w ? `${windowLabel(w.minutes)} · ${w.model}` : windowLabel(w.minutes);
          return (
            <li key={`${label}:${w.resetAt ?? "unknown"}`}>
              {startedOver(w, now)
                ? t("{label}: started over; the new use shows within minutes", { label })
                : t("{label}: {percent}% used", { label, percent: Number(w.usedPercent.toFixed(2)) })}
              {!startedOver(w, now) && isStale(snap, w, now) ? t(" (stale)") : ""} ·{" "}
              {w.resetAt
                ? t("resets {time}", { time: new Date(w.resetAt).toLocaleString(locale()) })
                : t("reset unknown")}
            </li>
          );
        })}
      </ul>
      {!snap.windows.some((w) => w.minutes <= 300) && <small>{t("Short window not reported. ")}</small>}
      {!snap.windows.some((w) => w.minutes === 10080) && <small>{t("Weekly window not reported. ")}</small>}
      <small>
        {t("Source: the plan's usage endpoint every 5 minutes, and each call's response headers.")}
      </small>
      <p className="field-hint">
        {"reason" in pace
          ? t("Forecast unavailable: {reason}", { reason: pace.reason })
          : t(
              "At this week's average pace: about {percent}% demand by reset in {days} days. Estimate, not a guarantee.",
              { percent: Math.round(pace.projected), days: pace.daysLeft.toFixed(1) },
            )}
      </p>
    </details>
  );
}

function AccountRow({
  account,
  index,
  count,
  now,
}: {
  account: AccountView;
  index: number;
  count: number;
  now: number;
}) {
  const { request } = useStore();
  const { reloginAccount } = useNav();
  const move = useAction((position: number) =>
    request({ type: "account_move", accountId: account.id, position }),
  );
  const remove = useAction(() => request({ type: "account_remove", accountId: account.id }));
  const share = useAction(() =>
    request({ type: "account_share", accountId: account.id, shared: !account.shared }),
  );
  const [renaming, setRenaming] = useState(false);
  const [label, setLabel] = useState(account.label);
  const rename = useAction(
    () => request({ type: "account_rename", accountId: account.id, label: label.trim() }),
    () => setRenaming(false),
  );
  const status = accountStatus(account, now);
  return (
    <li className="account-row">
      <span className="account-order num">{index + 1}</span>
      <div className="account-text">
        {renaming ? (
          <form
            className="account-rename"
            onSubmit={(event) => {
              event.preventDefault();
              if (label.trim()) void rename.trigger();
            }}
          >
            <input
              // biome-ignore lint/a11y/noAutofocus: the user just asked to type a new name here.
              autoFocus
              aria-label={t("New name for {label}", { label: account.label })}
              value={label}
              maxLength={80}
              onChange={(event) => setLabel(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setLabel(account.label);
                  setRenaming(false);
                }
              }}
            />
            <button
              type="submit"
              className="button button-primary button-small"
              disabled={rename.busy || !label.trim()}
            >
              {t("Save")}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => {
                setLabel(account.label);
                setRenaming(false);
              }}
            >
              {t("Cancel")}
            </button>
            {rename.error && <span className="inline-error">{rename.error}</span>}
          </form>
        ) : (
          <span className="account-label">
            {account.label}
            <button
              type="button"
              className="link-button account-rename-button"
              aria-label={t("Rename {label}", { label: account.label })}
              onClick={() => {
                setLabel(account.label);
                setRenaming(true);
              }}
            >
              {t("Rename")}
            </button>
          </span>
        )}
        <span className="muted account-meta">
          {t(KIND_LABEL[account.kind])}
          {account.baseUrl ? ` · ${account.baseUrl}` : ""}
        </span>
        <Quota account={account} now={now} />
      </div>
      <span className="account-status" data-tone={status.tone}>
        {status.text}
      </span>
      <div className="row-actions">
        {count > 1 && (
          <>
            <button
              type="button"
              className="button button-secondary button-small"
              aria-label={t("Move {label} up", { label: account.label })}
              disabled={index === 0 || move.busy}
              onClick={() => move.trigger(index - 1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              aria-label={t("Move {label} down", { label: account.label })}
              disabled={index === count - 1 || move.busy}
              onClick={() => move.trigger(index + 1)}
            >
              ↓
            </button>
          </>
        )}
        {account.kind === "oauth" && (
          <button
            type="button"
            className={
              account.needsLogin
                ? "button button-primary button-small"
                : "button button-secondary button-small"
            }
            onClick={() => reloginAccount(account)}
          >
            {t("Log in again")}
          </button>
        )}
        {account.kind === "oauth" ? (
          <span className="muted">{t("Personal login · not shareable")}</span>
        ) : (
          <label
            className="check"
            title={t(
              "Members can run billed calls through this service. Share only capacity you are authorized to provide.",
            )}
          >
            <input
              type="checkbox"
              checked={account.shared}
              disabled={share.busy}
              onChange={() => share.trigger()}
            />
            {account.kind === "local" ? t("Share local capacity") : t("Authorize team use of this API key")}
          </label>
        )}
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={remove.busy}
          onClick={() => remove.trigger()}
        >
          {t("Remove")}
        </button>
      </div>
      {(move.error || remove.error || share.error) && (
        <span className="inline-error account-error" role="alert">
          {move.error ?? remove.error ?? share.error}
        </span>
      )}
    </li>
  );
}

function ProviderPanel({
  provider,
  accounts,
  now,
}: {
  provider: ProviderView;
  accounts: AccountView[];
  now: number;
}) {
  const { request, models } = useStore();
  const rotation = useAction((mode: RotationMode) =>
    request({ type: "rotation_set", provider: provider.id, mode }),
  );
  const fallback = useAction((model: string | null) =>
    request({ type: "provider_fallback_set", provider: provider.id, model }),
  );
  const current = provider.fallbackModel;
  const choices = offeredModels(models, current).filter((m) => m.provider !== provider.id);
  return (
    <section className="panel" aria-labelledby={`provider-${provider.id}`}>
      <div className="panel-head">
        <h2 className="panel-title" id={`provider-${provider.id}`}>
          {provider.name}
        </h2>
        {accounts.length > 1 && (
          <fieldset className="rotation">
            <legend className="field-label">{t("When an account hits its limit")}</legend>
            <div className="segmented">
              {(
                [
                  ["failover", msg("Use the next one")],
                  ["spread", msg("Spread evenly")],
                ] as const
              ).map(([mode, text]) => (
                <label key={mode} className="segment">
                  <input
                    type="radio"
                    name={`rotation-${provider.id}`}
                    checked={provider.rotation === mode}
                    disabled={rotation.busy}
                    onChange={() => rotation.trigger(mode)}
                  />
                  {t(text)}
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </div>
      <ul className="account-list">
        {accounts.map((account, index) => (
          <AccountRow key={account.id} account={account} index={index} count={accounts.length} now={now} />
        ))}
      </ul>
      {accounts.length > 1 && (
        <p className="field-hint">
          {provider.rotation === "failover"
            ? t(
                "Runs use the first ready account; when it hits a limit they move to the next one. A chat or run set to one account starts there and moves on the same way.",
              )
            : t("Runs take turns across ready accounts, so limits fill evenly.")}
        </p>
      )}
      <label className="field">
        <span className="field-label">
          {t("When every {provider} account is limited", { provider: provider.name })}
        </span>
        <select
          value={current ?? ""}
          disabled={fallback.busy}
          onChange={(event) => fallback.trigger(event.target.value === "" ? null : event.target.value)}
        >
          <option value="">{t("Stop with an error")}</option>
          {current !== undefined && !choices.some((m) => m.ref === current) && (
            <option value={current}>{t("Switch to {model}", { model: current })}</option>
          )}
          {choices.map((m) => (
            <option key={m.ref} value={m.ref}>
              {t("Switch to {model}", { model: m.ref })}
            </option>
          ))}
        </select>
      </label>
      {fallback.error && (
        <span className="inline-error" role="alert">
          {fallback.error}
        </span>
      )}
    </section>
  );
}

export function AccountsPage() {
  const { connection, workspace } = useStore();
  const { addAccount } = useNav();
  const now = useNow(60_000);
  const accounts = workspace?.accounts ?? [];
  const providers = (workspace?.providers ?? []).filter((p) => accounts.some((a) => a.provider === p.id));

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Accounts")}</h1>
          <p className="title-line">
            {!workspace
              ? connection.state === "connected"
                ? t("Loading accounts…")
                : t("Connect to the Vidar service to see your accounts.")
              : accounts.length === 0
                ? t("Connect a model provider to run Vidar's own agent.")
                : t("{accounts} across {providers}.", {
                    accounts: plural(accounts.length, "{count} account", "{count} accounts"),
                    providers: plural(providers.length, "{count} provider", "{count} providers"),
                  })}
          </p>
        </div>
        <button type="button" className="button button-primary" onClick={() => addAccount()}>
          {t("Add account")}
        </button>
      </div>
      {workspace && accounts.length === 0 ? (
        <section className="panel">
          <div className="empty">
            <strong>{t("No accounts yet.")}</strong>
            <span className="muted">
              {t(
                "Add an API key, log in with a subscription (Claude, ChatGPT, Copilot), or connect a local model server such as Ollama. You can add several accounts for the same provider.",
              )}
            </span>
            <div>
              <button type="button" className="button button-primary" onClick={() => addAccount()}>
                {t("Add account")}
              </button>
            </div>
          </div>
        </section>
      ) : (
        providers.map((provider) => (
          <ProviderPanel
            key={provider.id}
            provider={provider}
            now={now}
            accounts={accounts.filter((a) => a.provider === provider.id).sort((a, b) => a.order - b.order)}
          />
        ))
      )}
    </div>
  );
}
