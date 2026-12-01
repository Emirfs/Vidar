import type { LoginEvent, ProviderView } from "@cockpit/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { msg, t } from "./i18n.tsx";
import { matchesQuery, Picker } from "./Picker.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

type Method = ProviderView["methods"][number];

const METHOD_LABEL: Record<Method, string> = {
  api_key: msg("API key"),
  oauth: msg("Log in with subscription"),
  local: msg("Local server"),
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

const PROVIDER_PRODUCTS: Record<string, string> = {
  anthropic: "Claude",
  openai: "ChatGPT",
  google: "Gemini",
  local: LOCAL_PRESETS.map((preset) => preset.label).join(", "),
};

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
          <p className="login-result">{t("Logged in. The account is ready to use.")}</p>
        ) : (
          <p className="inline-error" role="alert">
            {login.done.error ?? t("The login did not finish.")}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="button button-primary" onClick={onClose}>
            {t("Done")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="login-flow">
      {authUrl?.kind === "auth_url" && (
        <div className="login-step">
          <strong>{t("1. Open the login page")}</strong>
          {authUrl.instructions && <span className="muted">{authUrl.instructions}</span>}
          <div className="row-actions">
            <button type="button" className="button button-primary" onClick={() => open(authUrl.url)}>
              {t("Open login page")}
            </button>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => void navigator.clipboard.writeText(authUrl.url)}
            >
              {t("Copy link")}
            </button>
          </div>
        </div>
      )}
      {device?.kind === "device_code" && (
        <div className="login-step">
          <strong>{t("Enter this code on the provider's page")}</strong>
          <code className="device-code">{device.userCode}</code>
          <div className="row-actions">
            <button
              type="button"
              className="button button-primary"
              onClick={() => open(device.verificationUri)}
            >
              {t("Open {host}", { host: new URL(device.verificationUri).host })}
            </button>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => void navigator.clipboard.writeText(device.userCode)}
            >
              {t("Copy code")}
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
            {prompt.input === "manual_code" ? t("2. Paste the code from the page") : prompt.message}
          </strong>
          {prompt.input === "manual_code" && <span className="muted">{prompt.message}</span>}
          {prompt.input === "select" ? (
            <select
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              aria-label={prompt.message}
            >
              <option value="">{t("Choose…")}</option>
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
              {t("Continue")}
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
      {!authUrl && !device && !prompt && <p className="muted">{t("Starting the login…")}</p>}
      <div className="dialog-actions">
        <button
          type="button"
          className="button button-secondary"
          disabled={cancel.busy}
          onClick={() => cancel.trigger()}
        >
          {t("Cancel login")}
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
  const { workspace, connection, reconnect, request } = useStore();
  const providers = useMemo(() => sortProviders(workspace?.providers ?? []), [workspace?.providers]);
  const [providerId, setProviderId] = useState(relogin?.provider);
  const provider = providers.find((p) => p.id === providerId);
  const [preferredMethod, setPreferredMethod] = useState<Method>();
  const method = relogin
    ? provider?.methods.find((m) => m === "oauth")
    : preferredMethod && provider?.methods.includes(preferredMethod)
      ? preferredMethod
      : provider?.methods[0];
  const [label, setLabel] = useState(relogin?.label ?? t("Personal"));
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(LOCAL_PRESETS[0]?.url ?? "");
  const [loginId, setLoginId] = useState<string>();
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    form.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    return () => previous?.focus();
  }, []);

  const save = useAction(
    (id: string, selected: Method) => {
      if (selected === "api_key") return request({ type: "account_add_key", provider: id, label, key });
      if (selected === "local") return request({ type: "account_add_local", label, baseUrl });
      return request({ type: "account_login", provider: id, label, accountId: relogin?.accountId });
    },
    (ack) => {
      if (method === "oauth" && ack.createdId) setLoginId(ack.createdId);
      else onClose();
    },
  );

  let catalogNotice: string | undefined;
  switch (connection.state) {
    case "incompatible":
      catalogNotice = t("{reason} Update cockpit, then reconnect.", { reason: connection.reason });
      break;
    case "retrying":
      catalogNotice = t(
        "Cannot reach the cockpit service. Start the service on your computer, then reconnect.",
      );
      break;
    case "connecting":
      catalogNotice = t("Connecting to the cockpit service…");
      break;
    case "connected":
      if (!workspace) catalogNotice = t("Loading providers from the service…");
      else if (!providers.length)
        catalogNotice = t("The service listed no providers. Reconnect to refresh the list.");
      else if (relogin && !method)
        catalogNotice = t(
          "Subscription login is unavailable for this provider. Reconnect to refresh the list.",
        );
      break;
  }
  const ready =
    !catalogNotice &&
    Boolean(provider && method && label.trim()) &&
    (method === "api_key" ? key.trim().length > 0 : method === "local" ? baseUrl.trim().length > 0 : true);

  return (
    <div className="palette-layer">
      <button
        type="button"
        className="palette-backdrop"
        aria-label={t("Close")}
        tabIndex={-1}
        onClick={loginId ? undefined : onClose}
      />
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="account-dialog-title">
        <h2 id="account-dialog-title" className="dialog-title">
          {relogin
            ? t("Log in again: {label}", { label: relogin.label })
            : loginId
              ? t("Log in to {provider}", { provider: provider?.name ?? "" })
              : t("Add account")}
        </h2>

        {loginId ? (
          <LoginFlow loginId={loginId} onClose={onClose} />
        ) : (
          <form
            ref={form}
            className="dialog-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (ready && provider && method && !save.busy) void save.trigger(provider.id, method);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") onClose();
            }}
          >
            {catalogNotice ? (
              <p className="field-hint" role="status">
                {catalogNotice}
              </p>
            ) : (
              <fieldset className="field" disabled={save.busy}>
                <legend className="field-label">{t("Provider")}</legend>
                {relogin ? (
                  <span>{provider?.name}</span>
                ) : (
                  <Picker
                    label={t("Provider")}
                    chip={provider?.name ?? t("Choose a provider")}
                    placeholder={t("Search providers…")}
                    current={provider?.id}
                    options={(query) =>
                      providers.flatMap((p) => {
                        const hint = p.methods.map((m) => t(METHOD_LABEL[m])).join(" · ");
                        const product = PROVIDER_PRODUCTS[p.id];
                        if (!matchesQuery(`${p.id} ${p.name} ${product ?? ""} ${hint}`, query)) return [];
                        return [
                          {
                            id: p.id,
                            label: p.name,
                            group: t("Providers"),
                            hint: product ?? hint,
                            disabled: !p.methods.length,
                          },
                        ];
                      })
                    }
                    onPick={(option) => {
                      if (option.id !== providerId) setKey("");
                      setProviderId(option.id);
                      save.clear();
                    }}
                  />
                )}
              </fieldset>
            )}

            {!catalogNotice && !relogin && provider && provider.methods.length > 1 && (
              <fieldset className="field" disabled={save.busy}>
                <legend className="field-label">{t("How to connect")}</legend>
                <div className="segmented">
                  {provider.methods.map((m) => (
                    <label key={m} className="segment">
                      <input
                        type="radio"
                        name="method"
                        value={m}
                        checked={method === m}
                        onChange={() => setPreferredMethod(m)}
                      />
                      {t(METHOD_LABEL[m])}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            {!catalogNotice && !relogin && method && (
              <label className="field">
                <span className="field-label">{t("Name")}</span>
                <input
                  value={label}
                  placeholder={t("e.g. Personal, Work")}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </label>
            )}

            {!catalogNotice && method === "api_key" && (
              <label className="field">
                <span className="field-label">{t("API key")}</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                />
                <span className="field-hint">
                  {t("Stored in Windows Credential Manager, never in cockpit's database.")}
                </span>
              </label>
            )}

            {!catalogNotice && method === "local" && (
              <label className="field">
                <span className="field-label">{t("Server address")}</span>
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

            {!catalogNotice && method === "oauth" && (
              <p className="field-hint">
                {t(
                  "Your browser opens the provider's login page. Using a subscription outside the provider's own apps may be against its terms; an API key has no such risk.",
                )}
              </p>
            )}

            <div className="dialog-actions">
              {save.error && (
                <span className="inline-error" role="alert">
                  {save.error}
                </span>
              )}
              <button type="button" className="button button-secondary" onClick={onClose}>
                {t("Cancel")}
              </button>
              {catalogNotice ? (
                connection.state !== "connecting" && (
                  <button type="button" className="button button-primary" onClick={reconnect}>
                    {t("Reconnect now")}
                  </button>
                )
              ) : (
                <button type="submit" className="button button-primary" disabled={!ready || save.busy}>
                  {save.busy
                    ? t("Working…")
                    : method === "oauth"
                      ? t("Log in")
                      : method === "local"
                        ? t("Connect")
                        : t("Save")}
                </button>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
