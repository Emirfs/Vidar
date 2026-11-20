import type { LoginEvent, ProviderView } from "@cockpit/protocol";
import { useEffect, useRef, useState } from "react";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

type Method = ProviderView["methods"][number];

const METHOD_LABEL: Record<Method, string> = {
  api_key: "API key",
  oauth: "Log in with subscription",
  local: "Local server",
};

/** Providers people reach for first; the rest follow alphabetically. */
const POPULAR = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "github-copilot",
  "deepseek",
  "moonshotai",
  "local",
];

const LOCAL_PRESETS = [
  { label: "Ollama", url: "http://localhost:11434/v1" },
  { label: "LM Studio", url: "http://localhost:1234/v1" },
];

function sortProviders(providers: readonly ProviderView[]) {
  const rank = (id: string) => (POPULAR.includes(id) ? POPULAR.indexOf(id) : POPULAR.length);
  return [...providers].sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
}

/** Shows one login flow: the page to open, a code to enter, questions to answer, then the result. */
function LoginFlow({ loginId, onClose }: { loginId: string; onClose: () => void }) {
  const { logins, request } = useStore();
  const login = logins.get(loginId);
  const events = login?.events ?? [];
  const closed = new Set(events.flatMap((e) => (e.kind === "prompt_closed" ? [e.promptId] : [])));
  const prompt = [...events]
    .reverse()
    .find(
      (e): e is Extract<LoginEvent, { kind: "prompt" }> => e.kind === "prompt" && !closed.has(e.promptId),
    );
  const authUrl = [...events].reverse().find((e) => e.kind === "auth_url");
  const device = [...events].reverse().find((e) => e.kind === "device_code");
  const notes = events.filter((e) => e.kind === "info" || e.kind === "progress");
  const [answer, setAnswer] = useState("");
  const send = useAction(
    () =>
      request({
        type: "login_answer",
        loginId,
        promptId: prompt?.promptId ?? "",
        value: answer.trim() || answer,
      }),
    () => setAnswer(""),
  );
  const cancel = useAction(() => request({ type: "login_cancel", loginId }));
  const open = (url: string) => void request({ type: "open_external", url });

  if (login?.done) {
    return (
      <div className="login-flow">
        {login.done.ok ? (
          <p className="login-result">Logged in. The account is ready to use.</p>
        ) : (
          <p className="inline-error" role="alert">
            {login.done.error ?? "The login did not finish."}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="button button-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="login-flow">
      {authUrl?.kind === "auth_url" && (
        <div className="login-step">
          <strong>1. Open the login page</strong>
          {authUrl.instructions && <span className="muted">{authUrl.instructions}</span>}
          <div className="row-actions">
            <button type="button" className="button button-primary" onClick={() => open(authUrl.url)}>
              Open login page
            </button>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => void navigator.clipboard.writeText(authUrl.url)}
            >
              Copy link
            </button>
          </div>
        </div>
      )}
      {device?.kind === "device_code" && (
        <div className="login-step">
          <strong>Enter this code on the provider's page</strong>
          <code className="device-code">{device.userCode}</code>
          <div className="row-actions">
            <button
              type="button"
              className="button button-primary"
              onClick={() => open(device.verificationUri)}
            >
              Open {new URL(device.verificationUri).host}
            </button>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => void navigator.clipboard.writeText(device.userCode)}
            >
              Copy code
            </button>
          </div>
        </div>
      )}
      {prompt && (
        <form
          className="login-step"
          onSubmit={(event) => {
            event.preventDefault();
            if (answer.trim() || prompt.input === "select") void send.trigger();
          }}
        >
          <strong>
            {prompt.input === "manual_code" ? "2. Paste the code from the page" : prompt.message}
          </strong>
          {prompt.input === "manual_code" && <span className="muted">{prompt.message}</span>}
          {prompt.input === "select" ? (
            <select
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              aria-label={prompt.message}
            >
              <option value="">Choose…</option>
              {prompt.options?.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={prompt.input === "secret" ? "password" : "text"}
              value={answer}
              placeholder={prompt.placeholder}
              aria-label={prompt.message}
              onChange={(event) => setAnswer(event.target.value)}
            />
          )}
          <div className="row-actions">
            <button type="submit" className="button button-primary" disabled={!answer || send.busy}>
              Continue
            </button>
            {send.error && <span className="inline-error">{send.error}</span>}
          </div>
        </form>
      )}
      {notes.length > 0 && (
        <ul className="login-notes">
          {notes.map((note, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: notes are append-only.
            <li key={index}>{"message" in note ? note.message : ""}</li>
          ))}
        </ul>
      )}
      {!authUrl && !device && !prompt && <p className="muted">Starting the login…</p>}
      <div className="dialog-actions">
        <button
          type="button"
          className="button button-secondary"
          disabled={cancel.busy}
          onClick={() => cancel.trigger()}
        >
          Cancel login
        </button>
      </div>
    </div>
  );
}

/**
 * Add an account (API key, subscription login or local server), or log in again to an existing one
 * when `relogin` is given.
 */
export function AccountDialog({
  relogin,
  onClose,
}: {
  relogin?: { accountId: string; provider: string; label: string };
  onClose: () => void;
}) {
  const { workspace, request } = useStore();
  const providers = sortProviders(workspace?.providers ?? []);
  const [providerId, setProviderId] = useState(relogin?.provider ?? providers[0]?.id ?? "");
  const provider = providers.find((p) => p.id === providerId);
  const [method, setMethod] = useState<Method>(relogin ? "oauth" : (provider?.methods[0] ?? "api_key"));
  const [label, setLabel] = useState(relogin?.label ?? "Personal");
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(LOCAL_PRESETS[0]?.url ?? "");
  const [loginId, setLoginId] = useState<string>();
  const first = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    first.current?.focus();
    return () => previous?.focus();
  }, []);

  const save = useAction(
    () => {
      if (method === "api_key") return request({ type: "account_add_key", provider: providerId, label, key });
      if (method === "local") return request({ type: "account_add_local", label, baseUrl });
      return request({ type: "account_login", provider: providerId, label, accountId: relogin?.accountId });
    },
    (ack) => {
      if (method === "oauth" && ack.createdId) setLoginId(ack.createdId);
      else onClose();
    },
  );

  const ready =
    Boolean(providerId && label.trim()) &&
    (method === "api_key" ? key.trim().length > 0 : method === "local" ? baseUrl.trim().length > 0 : true);

  return (
    <div className="palette-layer">
      <button
        type="button"
        className="palette-backdrop"
        aria-label="Close"
        tabIndex={-1}
        onClick={loginId ? undefined : onClose}
      />
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="account-dialog-title">
        <h2 id="account-dialog-title" className="dialog-title">
          {relogin
            ? `Log in again: ${relogin.label}`
            : loginId
              ? `Log in to ${provider?.name}`
              : "Add account"}
        </h2>

        {loginId ? (
          <LoginFlow loginId={loginId} onClose={onClose} />
        ) : (
          <form
            className="dialog-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (ready && !save.busy) void save.trigger();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") onClose();
            }}
          >
            <label className="field">
              <span className="field-label">Provider</span>
              <select
                ref={first}
                value={providerId}
                disabled={Boolean(relogin)}
                onChange={(event) => {
                  setProviderId(event.target.value);
                  const next = providers.find((p) => p.id === event.target.value);
                  if (next && !next.methods.includes(method)) setMethod(next.methods[0] ?? "api_key");
                }}
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>

            {!relogin && provider && provider.methods.length > 1 && (
              <fieldset className="field">
                <legend className="field-label">How to connect</legend>
                <div className="segmented">
                  {provider.methods.map((m) => (
                    <label key={m} className="segment">
                      <input
                        type="radio"
                        name="method"
                        value={m}
                        checked={method === m}
                        onChange={() => setMethod(m)}
                      />
                      {METHOD_LABEL[m]}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            {!relogin && (
              <label className="field">
                <span className="field-label">Name</span>
                <input
                  value={label}
                  placeholder="e.g. Personal, Work"
                  onChange={(event) => setLabel(event.target.value)}
                />
              </label>
            )}

            {method === "api_key" && (
              <label className="field">
                <span className="field-label">API key</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                />
                <span className="field-hint">
                  Stored in Windows Credential Manager, never in cockpit's database.
                </span>
              </label>
            )}

            {method === "local" && (
              <label className="field">
                <span className="field-label">Server address</span>
                <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
                <span className="row-actions">
                  {LOCAL_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => setBaseUrl(preset.url)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </span>
              </label>
            )}

            {method === "oauth" && (
              <p className="field-hint">
                Your browser opens the provider's login page. Using a subscription outside the provider's own
                apps may be against its terms; an API key has no such risk.
              </p>
            )}

            <div className="dialog-actions">
              {save.error && (
                <span className="inline-error" role="alert">
                  {save.error}
                </span>
              )}
              <button type="button" className="button button-secondary" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="button button-primary" disabled={!ready || save.busy}>
                {save.busy
                  ? "Working…"
                  : method === "oauth"
                    ? "Log in"
                    : method === "local"
                      ? "Connect"
                      : "Save"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
