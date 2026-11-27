import type { AccountView, ProviderView, RotationMode } from "@cockpit/protocol";
import { weeklyPace } from "@cockpit/protocol";
import { useState } from "react";
import { useNav } from "./nav.tsx";
import { isStale, windowLabel } from "./quota.ts";
import { useStore } from "./store.tsx";
import { useAction, useNow } from "./ui.tsx";

const KIND_LABEL: Record<AccountView["kind"], string> = {
  api_key: "API key",
  oauth: "Subscription",
  local: "Local",
};

function accountStatus(
  account: AccountView,
  now = Date.now(),
): { text: string; tone?: "warning" | "negative" } {
  if (account.needsLogin) return { text: "Needs login", tone: "negative" };
  if (account.limitedUntil && Date.parse(account.limitedUntil) > now) {
    const until = new Date(account.limitedUntil).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
    return { text: `Limited until ${until}`, tone: "warning" };
  }
  return { text: "Ready" };
}

function Quota({ account, now }: { account: AccountView; now: number }) {
  const snap = account.quota;
  const supported =
    account.kind === "oauth" && (account.provider === "anthropic" || account.provider === "openai");
  if (!snap)
    return (
      <small className="muted">
        {account.kind === "local"
          ? "Plan quota: not applicable (local endpoint)."
          : supported
            ? "Plan quota: unknown until the provider reports a window."
            : "Plan quota: short and weekly windows are not supported for this connection."}
      </small>
    );
  const pace = weeklyPace(snap, now);
  return (
    <details>
      <summary>Provider quota · {new Date(snap.observedAt).toLocaleString()}</summary>
      <ul>
        {snap.windows.map((w) => (
          <li key={`${w.minutes}:${w.resetAt ?? "unknown"}`}>
            {windowLabel(w.minutes)}: {Number(w.usedPercent.toFixed(2))}% used
            {isStale(snap, w, now) ? " (stale)" : ""} ·{" "}
            {w.resetAt ? `resets ${new Date(w.resetAt).toLocaleString()}` : "reset unknown"}
          </li>
        ))}
      </ul>
      {!snap.windows.some((w) => w.minutes <= 300) && <small>Short window not reported. </small>}
      {!snap.windows.some((w) => w.minutes === 10080) && <small>Weekly window not reported. </small>}
      <small>Source: provider response headers; no background model calls.</small>
      <p className="field-hint">
        {"reason" in pace
          ? `Forecast unavailable: ${pace.reason}`
          : `At this week's average pace: about ${Math.round(pace.projected)}% demand by reset in ${pace.daysLeft.toFixed(1)} days. Estimate, not a guarantee.`}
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
              aria-label={`New name for ${account.label}`}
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
              Save
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => {
                setLabel(account.label);
                setRenaming(false);
              }}
            >
              Cancel
            </button>
            {rename.error && <span className="inline-error">{rename.error}</span>}
          </form>
        ) : (
          <span className="account-label">
            {account.label}
            <button
              type="button"
              className="link-button account-rename-button"
              aria-label={`Rename ${account.label}`}
              onClick={() => {
                setLabel(account.label);
                setRenaming(true);
              }}
            >
              Rename
            </button>
          </span>
        )}
        <span className="muted account-meta">
          {KIND_LABEL[account.kind]}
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
              aria-label={`Move ${account.label} up`}
              disabled={index === 0 || move.busy}
              onClick={() => move.trigger(index - 1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              aria-label={`Move ${account.label} down`}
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
            Log in again
          </button>
        )}
        {account.kind === "oauth" ? (
          <span className="muted">Personal login · not shareable</span>
        ) : (
          <label
            className="check"
            title="Members can run billed calls through this service. Share only capacity you are authorized to provide."
          >
            <input
              type="checkbox"
              checked={account.shared}
              disabled={share.busy}
              onChange={() => share.trigger()}
            />
            {account.kind === "local" ? "Share local capacity" : "Authorize team use of this API key"}
          </label>
        )}
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={remove.busy}
          onClick={() => remove.trigger()}
        >
          Remove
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
  const choices = models.filter((m) => m.provider !== provider.id);
  const current = provider.fallbackModel;
  return (
    <section className="panel" aria-labelledby={`provider-${provider.id}`}>
      <div className="panel-head">
        <h2 className="panel-title" id={`provider-${provider.id}`}>
          {provider.name}
        </h2>
        {accounts.length > 1 && (
          <fieldset className="rotation">
            <legend className="field-label">When an account hits its limit</legend>
            <div className="segmented">
              {(
                [
                  ["failover", "Use the next one"],
                  ["spread", "Spread evenly"],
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
                  {text}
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
            ? "Runs use the first ready account; when it hits a limit they move to the next one. A chat or run set to one account starts there and moves on the same way."
            : "Runs take turns across ready accounts, so limits fill evenly."}
        </p>
      )}
      <label className="field">
        <span className="field-label">When every {provider.name} account is limited</span>
        <select
          value={current ?? ""}
          disabled={fallback.busy}
          onChange={(event) => fallback.trigger(event.target.value === "" ? null : event.target.value)}
        >
          <option value="">Stop with an error</option>
          {current !== undefined && !choices.some((m) => m.ref === current) && (
            <option value={current}>Switch to {current}</option>
          )}
          {choices.map((m) => (
            <option key={m.ref} value={m.ref}>
              Switch to {m.ref}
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
          <h1>Accounts</h1>
          <p className="title-line">
            {!workspace
              ? connection.state === "connected"
                ? "Loading accounts…"
                : "Connect to the cockpit service to see your accounts."
              : accounts.length === 0
                ? "Connect a model provider to run cockpit's own agent."
                : `${accounts.length} account${accounts.length === 1 ? "" : "s"} across ${providers.length} provider${providers.length === 1 ? "" : "s"}.`}
          </p>
        </div>
        <button type="button" className="button button-primary" onClick={() => addAccount()}>
          Add account
        </button>
      </div>
      {workspace && accounts.length === 0 ? (
        <section className="panel">
          <div className="empty">
            <strong>No accounts yet.</strong>
            <span className="muted">
              Add an API key, log in with a subscription (Claude, ChatGPT, Copilot), or connect a local model
              server such as Ollama. You can add several accounts for the same provider.
            </span>
            <div>
              <button type="button" className="button button-primary" onClick={() => addAccount()}>
                Add account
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
