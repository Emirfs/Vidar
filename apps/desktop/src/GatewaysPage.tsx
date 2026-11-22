/**
 * Gateways: messaging apps cockpit reaches you through. F4 has Telegram: a bot token from @BotFather, a
 * one-time code that pairs your chat, a test message, and what to be told about.
 */
import type { TelegramNotify, TelegramView } from "@cockpit/protocol";
import { useState } from "react";
import { formatClock } from "./format.ts";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

const NOTIFY_LABEL: Record<keyof TelegramNotify, string> = {
  approvals: "Approvals and questions, with buttons to answer",
  finished: "Finished and failed runs, chat answers",
  budgets: "Daily budgets at 80% and 100%",
  schedules: "Schedule results",
  tasks: "Task results: ready for review or failed",
};

function statusOf(view: TelegramView | undefined): { text: string; tone?: "warning" | "negative" } {
  switch (view?.state) {
    case undefined:
    case "not_configured":
      return { text: "Not set up" };
    case "connecting":
      return { text: "Connecting…", tone: "warning" };
    case "connected":
      return {
        text: view.owner ? "Connected" : "Connected, not paired",
        tone: view.owner ? undefined : "warning",
      };
    case "error":
      return { text: "Error", tone: "negative" };
  }
}

function TokenForm({ replacing }: { replacing: boolean }) {
  const { request } = useStore();
  const [token, setToken] = useState("");
  const save = useAction(
    () => request({ type: "telegram_set_token", token: token.trim() }),
    () => setToken(""),
  );
  return (
    <form
      className="token-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (token.trim()) void save.trigger();
      }}
    >
      <label className="field">
        <span className="field-label">{replacing ? "New bot token" : "Bot token"}</span>
        <input
          type="password"
          value={token}
          autoComplete="off"
          spellCheck={false}
          placeholder="123456789:AA…"
          onChange={(event) => setToken(event.target.value)}
        />
      </label>
      <button type="submit" className="button button-primary" disabled={!token.trim() || save.busy}>
        {save.busy ? "Checking…" : replacing ? "Replace" : "Connect"}
      </button>
      {save.error && (
        <span className="inline-error" role="alert">
          {save.error}
        </span>
      )}
    </form>
  );
}

function Pairing({ view }: { view: TelegramView }) {
  const { request } = useStore();
  const pair = useAction(() => request({ type: "telegram_pair" }));
  const unpair = useAction(() => request({ type: "telegram_unpair" }));
  const test = useAction(() => request({ type: "telegram_test" }));
  const link =
    view.botUsername && view.pairingCode
      ? `https://t.me/${view.botUsername}?start=${view.pairingCode}`
      : undefined;
  const error = pair.error ?? unpair.error ?? test.error;

  return (
    <div className="pairing">
      {view.owner ? (
        <p>
          Paired with <strong>{view.owner}</strong>. Only this chat can command cockpit; messages from anyone
          else are ignored.
        </p>
      ) : (
        <p>No chat is paired yet. Pairing makes one Telegram chat, yours, the only one the bot listens to.</p>
      )}
      {view.pairingCode && (
        <div className="pairing-code">
          <span className="field-label">
            Send this to @{view.botUsername ?? "your bot"} within 10 minutes (valid until{" "}
            {view.pairingExpiresAt ? formatClock(view.pairingExpiresAt) : "soon"}):
          </span>
          <code className="mono pairing-command">/start {view.pairingCode}</code>
          {link && (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => void request({ type: "open_external", url: link })}
            >
              Open in Telegram
            </button>
          )}
        </div>
      )}
      <div className="row-actions">
        <button
          type="button"
          className={view.owner ? "button button-secondary" : "button button-primary"}
          disabled={pair.busy || view.state !== "connected"}
          onClick={() => void pair.trigger()}
        >
          {view.owner ? "Pair another chat" : view.pairingCode ? "New code" : "Pair a chat"}
        </button>
        {view.owner && (
          <>
            <button
              type="button"
              className="button button-secondary"
              disabled={test.busy}
              onClick={() => void test.trigger()}
            >
              {test.busy ? "Sending…" : "Send test message"}
            </button>
            <button
              type="button"
              className="button button-secondary"
              disabled={unpair.busy}
              onClick={() => void unpair.trigger()}
            >
              Unpair
            </button>
          </>
        )}
      </div>
      {error && (
        <span className="inline-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

function Notifications({ view }: { view: TelegramView }) {
  const { request } = useStore();
  const set = useAction((notify: TelegramNotify) => request({ type: "telegram_notify", notify }));
  return (
    <fieldset className="field notify-list">
      <legend className="field-label">Tell me about</legend>
      {(Object.keys(NOTIFY_LABEL) as (keyof TelegramNotify)[]).map((key) => (
        <label key={key} className="check">
          <input
            type="checkbox"
            checked={view.notify[key]}
            disabled={set.busy}
            onChange={(event) => void set.trigger({ ...view.notify, [key]: event.target.checked })}
          />
          {NOTIFY_LABEL[key]}
        </label>
      ))}
      {set.error && <span className="inline-error">{set.error}</span>}
    </fieldset>
  );
}

export function GatewaysPage() {
  const { workspace, request } = useStore();
  const view = workspace?.telegram;
  const status = statusOf(view);
  const configured = view !== undefined && view.state !== "not_configured";
  const remove = useAction(() => request({ type: "telegram_remove" }));

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>Gateways</h1>
          <p className="title-line">Reach cockpit from your phone: approvals, results and questions.</p>
        </div>
      </div>

      <section className="panel" aria-labelledby="telegram-title">
        <div className="panel-head">
          <h2 className="panel-title" id="telegram-title">
            Telegram
          </h2>
          <span className="account-status" data-tone={status.tone}>
            {status.text}
            {view?.botUsername && configured ? ` · @${view.botUsername}` : ""}
          </span>
        </div>
        {view?.state === "error" && view.error && (
          <p className="inline-error" role="alert">
            {view.error}
          </p>
        )}

        {!configured ? (
          <>
            <ol className="steps">
              <li>
                In Telegram, open a chat with <strong>@BotFather</strong>, send <code>/newbot</code> and
                follow its questions.
              </li>
              <li>Copy the token it gives you and paste it here.</li>
              <li>Pair your chat with the code cockpit shows next.</li>
            </ol>
            <TokenForm replacing={false} />
          </>
        ) : (
          view && (
            <>
              <Pairing view={view} />
              <Notifications view={view} />
              <details className="token-details">
                <summary>Bot token</summary>
                <TokenForm replacing />
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={remove.busy}
                  onClick={() => void remove.trigger()}
                >
                  Remove Telegram
                </button>
                {remove.error && <span className="inline-error">{remove.error}</span>}
              </details>
            </>
          )
        )}
        <p className="field-hint">
          The token is kept in the system's credential store, not in cockpit's database. cockpit asks Telegram
          for new messages itself (long polling), so nothing has to reach this computer from the internet.
          From the paired chat: /status, /runs, /stop &lt;id&gt;, /new, or any message to talk to cockpit's
          agent.
        </p>
      </section>
    </div>
  );
}
