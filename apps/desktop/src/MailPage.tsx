/**
 * Settings › Mail accounts (ADR 0033): the owner's mailboxes. Gmail signs in through Google in the browser
 * with the owner's own Google Cloud client (set once here); any mailbox, Gmail included, can instead use
 * IMAP and SMTP with an app password. Tokens and passwords go to the service once and stay in the OS
 * credential store; this page never sees them again. Which bot may use which account is set on its page.
 */
import type { MailAccountView, MailView } from "@vidar/protocol";
import { useEffect, useState } from "react";
import { LoginFlow } from "./AccountDialog.tsx";
import { msg, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span className="inline-error" role="alert">
      {error}
    </span>
  ) : null;
}

const STATE: Record<MailAccountView["state"], { text: string; tone?: string }> = {
  ok: { text: msg("Connected") },
  needs_login: { text: msg("Sign in again"), tone: "negative" },
  error: { text: msg("Last use failed"), tone: "negative" },
};

const PROVIDER: Record<MailAccountView["provider"], string> = {
  gmail: msg("Gmail (Google sign-in)"),
  imap: msg("IMAP with an app password"),
};

/** A Gmail sign-in in progress, in a dialog like a model account's. */
function SignInDialog({ loginId, onClose }: { loginId: string; onClose: () => void }) {
  return (
    <div className="palette-layer">
      <button type="button" className="palette-backdrop" aria-label={t("Close")} tabIndex={-1} />
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="mail-login-title">
        <h2 id="mail-login-title" className="dialog-title">
          {t("Sign in to Gmail")}
        </h2>
        <LoginFlow loginId={loginId} onClose={onClose} />
      </div>
    </div>
  );
}

function GoogleClientSection({ mail }: { mail: MailView }) {
  const { request } = useStore();
  const set = mail.google.clientId !== undefined;
  const [clientId, setClientId] = useState(mail.google.clientId ?? "");
  const [secret, setSecret] = useState("");
  useEffect(() => setClientId(mail.google.clientId ?? ""), [mail.google.clientId]);
  const save = useAction(
    () =>
      request({
        type: "mail_client_set",
        provider: "gmail",
        clientId: clientId.trim(),
        ...(secret.trim() ? { clientSecret: secret.trim() } : {}),
      }),
    () => setSecret(""),
  );
  const ready = clientId.trim().length > 0 && (set || secret.trim().length > 0);
  return (
    <section className="panel" aria-labelledby="mail-google-title">
      <div className="panel-head">
        <h2 className="panel-title" id="mail-google-title">
          {t("Google client")}
        </h2>
        <span className="account-status" data-tone={set ? undefined : "negative"}>
          {set ? t("Set") : t("Not set")}
        </span>
      </div>
      <p className="field-hint">
        {t(
          "Gmail sign-in needs your own OAuth client: in Google Cloud Console make a project, turn on the Gmail API, set up the OAuth consent screen (External, published In production so sign-ins do not end after 7 days), then Credentials › Create OAuth client ID › Desktop app. Paste its client ID and secret here once; every Gmail account uses it.",
        )}
      </p>
      <form
        className="cloud-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !save.busy) void save.trigger();
        }}
      >
        <label className="field">
          <span className="field-label">{t("Client ID")}</span>
          <input
            value={clientId}
            autoComplete="off"
            spellCheck={false}
            placeholder="1234-abc.apps.googleusercontent.com"
            onChange={(event) => setClientId(event.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">{t("Client secret")}</span>
          <input
            type="password"
            value={secret}
            autoComplete="off"
            spellCheck={false}
            placeholder={set ? t("A secret is stored; type a new one to replace it") : "GOCSPX-…"}
            onChange={(event) => setSecret(event.target.value)}
          />
          <span className="field-hint">
            {t("Kept in this computer's credential store and never shown again.")}
          </span>
        </label>
        <div className="row-actions">
          <button type="submit" className="button button-primary" disabled={!ready || save.busy}>
            {t("Save")}
          </button>
        </div>
        <ErrorLine error={save.error} />
      </form>
    </section>
  );
}

function AccountRow({
  account,
  onSignIn,
}: {
  account: MailAccountView;
  onSignIn: (loginId: string) => void;
}) {
  const { request, workspace } = useStore();
  const [renaming, setRenaming] = useState(false);
  const [label, setLabel] = useState(account.label);
  const [confirming, setConfirming] = useState(false);
  const [tested, setTested] = useState<string>();
  const rename = useAction(
    () => request({ type: "mail_account_rename", accountId: account.id, label: label.trim() }),
    () => setRenaming(false),
  );
  const remove = useAction(() => request({ type: "mail_account_remove", accountId: account.id }));
  const test = useAction(
    () => request({ type: "mail_account_test", accountId: account.id }),
    (ack) => setTested(ack.text),
  );
  const signIn = useAction(
    () => request({ type: "mail_login", label: account.label, accountId: account.id }),
    (ack) => {
      if (ack.createdId) onSignIn(ack.createdId);
    },
  );
  const bots = (workspace?.bots ?? []).filter((bot) => bot.mailAccounts?.includes(account.id));
  const state = STATE[account.state];
  return (
    <li className="account-row">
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
          {account.address} · {t(PROVIDER[account.provider])}
          {account.server ? ` · ${account.server.host}` : ""}
          {bots.length > 0
            ? ` · ${t("used by {bots}", { bots: bots.map((b) => `@${b.handle}`).join(", ") })}`
            : ""}
        </span>
        {account.state !== "ok" && account.error && (
          <span className="muted account-meta">{account.error}</span>
        )}
        {tested && (
          <span className="field-hint" role="status">
            {tested}
          </span>
        )}
      </div>
      <span className="account-status" data-tone={state.tone}>
        {t(state.text)}
      </span>
      <div className="row-actions">
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={test.busy}
          onClick={() => void test.trigger()}
        >
          {test.busy ? t("Testing…") : t("Test")}
        </button>
        {account.provider === "gmail" && (
          <button
            type="button"
            className={
              account.state === "needs_login"
                ? "button button-primary button-small"
                : "button button-secondary button-small"
            }
            disabled={signIn.busy}
            onClick={() => void signIn.trigger()}
          >
            {t("Sign in again")}
          </button>
        )}
        {confirming ? (
          <>
            <button
              type="button"
              className="button button-primary button-small"
              disabled={remove.busy}
              onClick={() => void remove.trigger()}
            >
              {t("Remove {label}", { label: account.label })}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setConfirming(false)}
            >
              {t("Keep")}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => setConfirming(true)}
          >
            {t("Remove")}
          </button>
        )}
      </div>
      {confirming && (
        <span className="field-hint">
          {t("Removing deletes the stored sign-in or password. Nothing in the mailbox changes.")}
        </span>
      )}
      <ErrorLine error={rename.error ?? remove.error ?? test.error ?? signIn.error} />
    </li>
  );
}

/** Gmail's servers, the default for the IMAP form. */
const GMAIL_SERVERS = { host: "imap.gmail.com", port: "993", smtpHost: "smtp.gmail.com", smtpPort: "465" };

function ImapForm({ onDone }: { onDone: () => void }) {
  const { request } = useStore();
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [host, setHost] = useState(GMAIL_SERVERS.host);
  const [port, setPort] = useState(GMAIL_SERVERS.port);
  const [smtpHost, setSmtpHost] = useState(GMAIL_SERVERS.smtpHost);
  const [smtpPort, setSmtpPort] = useState(GMAIL_SERVERS.smtpPort);
  const add = useAction(
    () =>
      request({
        type: "mail_imap_add",
        label: label.trim(),
        address: address.trim(),
        password,
        server: {
          host: host.trim(),
          port: Number(port),
          smtpHost: smtpHost.trim(),
          smtpPort: Number(smtpPort),
          username: (username.trim() || address).trim(),
        },
      }),
    () => onDone(),
  );
  const ready =
    label.trim() !== "" &&
    address.includes("@") &&
    password !== "" &&
    host.trim() !== "" &&
    smtpHost.trim() !== "" &&
    Number(port) > 0 &&
    Number(smtpPort) > 0;
  return (
    <form
      className="cloud-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !add.busy) void add.trigger();
      }}
    >
      <p className="field-hint">
        {t(
          "For Gmail: turn on 2-Step Verification in your Google account, then make an app password at myaccount.google.com › Security › App passwords and paste it below. Other providers: fill in their IMAP and SMTP servers. Outlook.com and Microsoft 365 no longer take app passwords.",
        )}
      </p>
      <label className="field">
        <span className="field-label">{t("Name")}</span>
        <input
          value={label}
          placeholder={t("e.g. Personal, Work")}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <label className="field">
        <span className="field-label">{t("Address")}</span>
        <input
          type="email"
          value={address}
          autoComplete="off"
          spellCheck={false}
          placeholder="you@gmail.com"
          onChange={(e) => setAddress(e.target.value)}
        />
      </label>
      <label className="field">
        <span className="field-label">{t("App password")}</span>
        <input
          type="password"
          value={password}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setPassword(e.target.value)}
        />
        <span className="field-hint">
          {t("Kept in this computer's credential store and never shown again.")}
        </span>
      </label>
      <details>
        <summary>{t("Servers (Gmail's by default)")}</summary>
        <label className="field">
          <span className="field-label">{t("IMAP server and port")}</span>
          <span className="row-actions">
            <input value={host} spellCheck={false} onChange={(e) => setHost(e.target.value)} />
            <input
              type="number"
              value={port}
              aria-label={t("IMAP port")}
              onChange={(e) => setPort(e.target.value)}
            />
          </span>
        </label>
        <label className="field">
          <span className="field-label">{t("SMTP server and port")}</span>
          <span className="row-actions">
            <input value={smtpHost} spellCheck={false} onChange={(e) => setSmtpHost(e.target.value)} />
            <input
              type="number"
              value={smtpPort}
              aria-label={t("SMTP port")}
              onChange={(e) => setSmtpPort(e.target.value)}
            />
          </span>
        </label>
        <label className="field">
          <span className="field-label">{t("User name")}</span>
          <input
            value={username}
            spellCheck={false}
            placeholder={t("The address, when empty")}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
      </details>
      <div className="row-actions">
        <button type="submit" className="button button-primary" disabled={!ready || add.busy}>
          {add.busy ? t("Checking the servers…") : t("Add account")}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          {t("Cancel")}
        </button>
      </div>
      <ErrorLine error={add.error} />
    </form>
  );
}

function AccountsSection({ mail }: { mail: MailView }) {
  const { request } = useStore();
  const [loginId, setLoginId] = useState<string>();
  const [adding, setAdding] = useState<"gmail" | "imap">();
  const [label, setLabel] = useState("");
  const signIn = useAction(
    () => request({ type: "mail_login", label: label.trim() }),
    (ack) => {
      if (ack.createdId) setLoginId(ack.createdId);
      setAdding(undefined);
      setLabel("");
    },
  );
  const googleSet = mail.google.clientId !== undefined;
  return (
    <section className="panel" aria-labelledby="mail-accounts-title">
      <div className="panel-head">
        <h2 className="panel-title" id="mail-accounts-title">
          {t("Accounts")}
        </h2>
        <div className="row-actions">
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={!googleSet}
            title={googleSet ? undefined : t("Set the Google client first")}
            onClick={() => setAdding("gmail")}
          >
            {t("Add Gmail")}
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => setAdding("imap")}
          >
            {t("Add with IMAP")}
          </button>
        </div>
      </div>
      {adding === "gmail" && (
        <form
          className="cloud-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (label.trim() && !signIn.busy) void signIn.trigger();
          }}
        >
          <label className="field">
            <span className="field-label">{t("Name")}</span>
            <input
              // biome-ignore lint/a11y/noAutofocus: the user just asked to add an account.
              autoFocus
              value={label}
              placeholder={t("e.g. Personal, Work")}
              onChange={(e) => setLabel(e.target.value)}
            />
            <span className="field-hint">
              {t(
                "Your browser opens Google's sign-in. Choose the account, then allow Vidar to read, compose, send and manage its mail. Vidar never deletes mail for good.",
              )}
            </span>
          </label>
          <div className="row-actions">
            <button type="submit" className="button button-primary" disabled={!label.trim() || signIn.busy}>
              {t("Sign in with Google")}
            </button>
            <button type="button" className="button button-secondary" onClick={() => setAdding(undefined)}>
              {t("Cancel")}
            </button>
          </div>
          <ErrorLine error={signIn.error} />
        </form>
      )}
      {adding === "imap" && <ImapForm onDone={() => setAdding(undefined)} />}
      {mail.accounts.length === 0 ? (
        <p className="muted empty-line">{t("No mail account yet.")}</p>
      ) : (
        <ul className="account-list">
          {mail.accounts.map((account) => (
            <AccountRow key={account.id} account={account} onSignIn={setLoginId} />
          ))}
        </ul>
      )}
      {loginId && <SignInDialog loginId={loginId} onClose={() => setLoginId(undefined)} />}
    </section>
  );
}

export function MailPage() {
  const { workspace } = useStore();
  if (!workspace) return null;
  const { mail } = workspace;
  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Mail accounts")}</h1>
          <p className="title-line">
            {t(
              "Mailboxes your agents may read and organise. Bots use only the accounts you tick on their page; sending always waits for your approval.",
            )}
          </p>
        </div>
      </div>
      <GoogleClientSection mail={mail} />
      <AccountsSection mail={mail} />
    </div>
  );
}
