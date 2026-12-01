/**
 * Gateways: messaging apps cockpit reaches you through, and voice. Which conversations they hear about:
 * new ones by default (switchable here) and each one by its own switch. Telegram: a bot token from
 * @BotFather and a one-time code that pairs your chat. WhatsApp: linked to your own number by a QR code
 * (Baileys, unofficial) or through Meta's Cloud API (official, needs a public webhook). Both: a test
 * message, what to be told about, and answers as voice notes. Voice: the whisper model for speech to text,
 * Windows' voice for reading aloud, and a test of both.
 */
import {
  DEFAULT_SERVICE_PORT,
  type GatewayId,
  type GatewayNotify,
  type TelegramView,
  type VoiceView,
  type WhatsAppAdapter,
  type WhatsAppView,
  WhisperModel,
} from "@cockpit/protocol";
import { useState } from "react";
import { formatClock } from "./format.ts";
import { msg, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";
import { playAudio } from "./voice.ts";

const NOTIFY_LABEL: Record<keyof GatewayNotify, string> = {
  approvals: msg("Approvals and questions, with choices to answer (from every conversation)"),
  finished: msg("Agent answers when a turn ends or fails (for conversations set to forward)"),
  budgets: msg("Daily budgets at 80% and 100%"),
  schedules: msg("Schedule results"),
  tasks: msg("Task results: ready for review or failed"),
  incidents: msg("Field incidents: opened, handed to you, resolved"),
  reports: msg("The morning and weekly reports"),
};
const NOTIFY_KEYS = Object.keys(NOTIFY_LABEL) as (keyof GatewayNotify)[];

const MODEL_LABEL: Record<WhisperModel, string> = {
  tiny: msg("Tiny · 75 MB, fastest"),
  base: msg("Base · 142 MB"),
  small: msg("Small · 466 MB, better"),
  medium: msg("Medium · 1.5 GB, best, slow"),
};

const STEP_LABEL: Record<string, string> = {
  ffmpeg: msg("ffmpeg (audio converter)"),
  whisper: "whisper.cpp",
  model: msg("the speech model"),
};

type Status = { text: string; tone?: "warning" | "negative" };

function telegramStatus(view: TelegramView | undefined): Status {
  switch (view?.state) {
    case undefined:
    case "not_configured":
      return { text: t("Not set up") };
    case "connecting":
      return { text: t("Connecting…"), tone: "warning" };
    case "connected":
      return {
        text: view.owner ? t("Connected") : t("Connected, not paired"),
        tone: view.owner ? undefined : "warning",
      };
    case "error":
      return { text: t("Error"), tone: "negative" };
  }
}

function whatsappStatus(view: WhatsAppView | undefined): Status {
  switch (view?.state) {
    case undefined:
    case "not_configured":
      return { text: t("Not set up") };
    case "connecting":
      return { text: t("Connecting…"), tone: "warning" };
    case "scan_qr":
      return { text: t("Waiting for the QR code to be scanned"), tone: "warning" };
    case "connected":
      return {
        text: view.owner || view.selfChat ? t("Connected") : t("Connected, not paired"),
        tone: view.owner || view.selfChat ? undefined : "warning",
      };
    case "error":
      return { text: t("Error"), tone: "negative" };
  }
}

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span className="inline-error" role="alert">
      {error}
    </span>
  ) : null;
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
        <span className="field-label">{replacing ? t("New bot token") : t("Bot token")}</span>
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
        {save.busy ? t("Checking…") : replacing ? t("Replace") : t("Connect")}
      </button>
      <ErrorLine error={save.error} />
    </form>
  );
}

/** Who the gateway obeys: the paired chat, the pairing code while one is open, and the test message. */
function Pairing({
  gateway,
  view,
  link,
  connected,
  selfChat = false,
}: {
  gateway: GatewayId;
  view: TelegramView | WhatsAppView;
  /** Opens the chat with the code already typed (Telegram). */
  link?: string;
  connected: boolean;
  selfChat?: boolean;
}) {
  const { request } = useStore();
  const pair = useAction(() => request({ type: "gateway_pair", gateway }));
  const unpair = useAction(() => request({ type: "gateway_unpair", gateway }));
  const test = useAction(() => request({ type: "gateway_test", gateway }));
  const name = gateway === "telegram" ? "Telegram" : "WhatsApp";
  const hasOwner = Boolean(view.owner) || selfChat;
  const until = view.pairingExpiresAt ? formatClock(view.pairingExpiresAt) : t("soon");

  return (
    <div className="pairing">
      {view.owner ? (
        <p>
          {t("Paired chat:")} <strong>{view.owner}</strong>.{" "}
          {t("Only this chat can command cockpit; messages from anyone else are ignored.")}
        </p>
      ) : selfChat ? (
        <p>
          {t(
            "cockpit talks to you in your own “Message yourself” chat. Messages there do not ring your phone; to get notifications, pair another number (for example your main one, when cockpit is linked to a second number).",
          )}
        </p>
      ) : (
        <p>
          {t(
            "No chat is paired yet. Pairing makes one {name} chat, yours, the only one cockpit listens to.",
            {
              name,
            },
          )}
        </p>
      )}
      {view.pairingCode && (
        <div className="pairing-code">
          <span className="field-label">
            {gateway === "telegram"
              ? t("Send this to the bot within 10 minutes (valid until {time}):", { time: until })
              : t("Send this to cockpit's WhatsApp number within 10 minutes (valid until {time}):", {
                  time: until,
                })}
          </span>
          <code className="mono pairing-command">/start {view.pairingCode}</code>
          {link && (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => void request({ type: "open_external", url: link })}
            >
              {t("Open in {name}", { name })}
            </button>
          )}
        </div>
      )}
      <div className="row-actions">
        <button
          type="button"
          className={hasOwner ? "button button-secondary" : "button button-primary"}
          disabled={pair.busy || !connected}
          onClick={() => void pair.trigger()}
        >
          {view.owner || selfChat
            ? t("Pair another chat")
            : view.pairingCode
              ? t("New code")
              : t("Pair a chat")}
        </button>
        {hasOwner && (
          <button
            type="button"
            className="button button-secondary"
            disabled={test.busy || !connected}
            onClick={() => void test.trigger()}
          >
            {test.busy ? t("Sending…") : t("Send test message")}
          </button>
        )}
        {view.owner && (
          <button
            type="button"
            className="button button-secondary"
            disabled={unpair.busy}
            onClick={() => void unpair.trigger()}
          >
            {t("Unpair")}
          </button>
        )}
      </div>
      <ErrorLine error={pair.error ?? unpair.error ?? test.error} />
    </div>
  );
}

function Notifications({ gateway, view }: { gateway: GatewayId; view: TelegramView | WhatsAppView }) {
  const { request } = useStore();
  const set = useAction((notify: GatewayNotify) => request({ type: "gateway_notify", gateway, notify }));
  const voice = useAction((on: boolean) => request({ type: "gateway_voice_replies", gateway, on }));
  return (
    <>
      <fieldset className="field notify-list">
        <legend className="field-label">{t("Tell me about")}</legend>
        {NOTIFY_KEYS.map((key) => (
          <label key={key} className="check">
            <input
              type="checkbox"
              checked={view.notify[key]}
              disabled={set.busy}
              onChange={(event) => void set.trigger({ ...view.notify, [key]: event.target.checked })}
            />
            {t(NOTIFY_LABEL[key])}
          </label>
        ))}
        <ErrorLine error={set.error} />
      </fieldset>
      <fieldset className="field notify-list">
        <legend className="field-label">{t("Voice")}</legend>
        <label className="check">
          <input
            type="checkbox"
            checked={view.voiceReplies}
            disabled={voice.busy}
            onChange={(event) => void voice.trigger(event.target.checked)}
          />
          {t("Answer my messages with a voice note too (Windows' voice)")}
        </label>
        <span className="field-hint">
          {t(
            "Voice notes you send are always turned into text on this computer and answered like a message.",
          )}
        </span>
        <ErrorLine error={voice.error} />
      </fieldset>
    </>
  );
}

/** The one switch both gateways share: whether new chats and runs are sent to them. */
function ForwardingSection() {
  const { workspace, request } = useStore();
  const set = useAction((forward: boolean) => request({ type: "gateway_forward_default", forward }));
  return (
    <section className="panel" aria-labelledby="forwarding-title">
      <div className="panel-head">
        <h2 className="panel-title" id="forwarding-title">
          {t("Conversations")}
        </h2>
      </div>
      <fieldset className="field notify-list">
        <label className="check">
          <input
            type="checkbox"
            checked={workspace?.forwardByDefault ?? true}
            disabled={set.busy || !workspace}
            onChange={(event) => void set.trigger(event.target.checked)}
          />
          {t("Forward new conversations by default")}
        </label>
        <span className="field-hint">
          {t(
            "A forwarded chat or run sends its answers and its finish to the paired Telegram and WhatsApp chats. Change one with the paper plane in its header, its menu in the list, or Ctrl+K. Approvals and questions come from every conversation; the chat you write to from Telegram or WhatsApp always answers there.",
          )}
        </span>
        <ErrorLine error={set.error} />
      </fieldset>
    </section>
  );
}

function TelegramSection() {
  const { workspace, request } = useStore();
  const view = workspace?.telegram;
  const status = telegramStatus(view);
  const configured = view !== undefined && view.state !== "not_configured";
  const remove = useAction(() => request({ type: "telegram_remove" }));
  const link =
    view?.botUsername && view.pairingCode
      ? `https://t.me/${view.botUsername}?start=${view.pairingCode}`
      : undefined;

  return (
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
      {view?.deviceTopics?.state === "unavailable" && view.deviceTopics.error && (
        <p className="inline-error" role="status">
          {view.deviceTopics.error}
        </p>
      )}

      {!configured ? (
        <>
          <ol className="steps">
            <li>{t("In Telegram, open a chat with @BotFather, send /newbot and follow its questions.")}</li>
            <li>{t("Copy the token it gives you and paste it here.")}</li>
            <li>{t("Pair your chat with the code cockpit shows next.")}</li>
          </ol>
          <TokenForm replacing={false} />
        </>
      ) : (
        view && (
          <>
            <Pairing
              gateway="telegram"
              view={view}
              connected={view.state === "connected"}
              {...(link ? { link } : {})}
            />
            <Notifications gateway="telegram" view={view} />
            <details className="token-details">
              <summary>{t("Bot token")}</summary>
              <TokenForm replacing />
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={remove.busy}
                onClick={() => void remove.trigger()}
              >
                {t("Remove Telegram")}
              </button>
              <ErrorLine error={remove.error} />
            </details>
          </>
        )
      )}
      <p className="field-hint">
        {t(
          "The token is kept in the system's credential store, not in cockpit's database. cockpit asks Telegram for new messages itself (long polling), so nothing has to reach this computer from the internet. From the paired chat: /status, /runs, /stop <id>, /new, any message or a voice note to talk to cockpit's agent.",
        )}
      </p>
    </section>
  );
}

/** A random verify token, so the user does not have to invent one. */
function randomToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function CloudForm({ replacing }: { replacing: boolean }) {
  const { request } = useStore();
  const [form, setForm] = useState({
    token: "",
    phoneNumberId: "",
    appSecret: "",
    verifyToken: randomToken(),
    webhookPath: "/webhooks/whatsapp",
  });
  const save = useAction(
    () => request({ type: "whatsapp_connect", connect: { adapter: "cloud", ...form } }),
    () => setForm((now) => ({ ...now, token: "", appSecret: "" })),
  );
  const field = (key: keyof typeof form, label: string, secret = false, hint?: string) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        type={secret ? "password" : "text"}
        value={form[key]}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setForm((now) => ({ ...now, [key]: event.target.value }))}
      />
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
  const ready =
    form.token.trim() && form.phoneNumberId.trim() && form.appSecret.trim() && form.verifyToken.trim();
  return (
    <form
      className="cloud-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void save.trigger();
      }}
    >
      {field(
        "token",
        t("Access token"),
        true,
        t("A system user's permanent token with whatsapp_business_messaging."),
      )}
      {field(
        "phoneNumberId",
        t("Phone number id"),
        false,
        t("WhatsApp Manager › API setup; not the phone number itself."),
      )}
      {field("appSecret", t("App secret"), true, t("App settings › Basic. It signs every webhook call."))}
      {field("verifyToken", t("Verify token"), false, t("Paste the same text into Meta's webhook settings."))}
      {field("webhookPath", t("Webhook path on this service"))}
      <div className="row-actions">
        <button type="submit" className="button button-primary" disabled={!ready || save.busy}>
          {save.busy ? t("Checking with Meta…") : replacing ? t("Replace") : t("Connect")}
        </button>
        <ErrorLine error={save.error} />
      </div>
    </form>
  );
}

function WhatsAppSetup() {
  const { request } = useStore();
  const [adapter, setAdapter] = useState<WhatsAppAdapter>("baileys");
  const link = useAction(() => request({ type: "whatsapp_connect", connect: { adapter: "baileys" } }));
  return (
    <>
      <fieldset className="field">
        <legend className="field-label">{t("Connect through")}</legend>
        <div className="segmented">
          {(
            [
              ["baileys", msg("Your own number (QR code)")],
              ["cloud", msg("Meta Cloud API (official)")],
            ] as const
          ).map(([value, text]) => (
            <label key={value} className="segment">
              <input
                type="radio"
                name="whatsapp-adapter"
                checked={adapter === value}
                onChange={() => setAdapter(value)}
              />
              {t(text)}
            </label>
          ))}
        </div>
      </fieldset>
      {adapter === "baileys" ? (
        <>
          <p className="warning-note" role="note">
            <strong>{t("Unofficial.")}</strong>{" "}
            {t(
              "This links cockpit like WhatsApp Web, through the Baileys library. WhatsApp does not allow it and may ban numbers that use it. A secondary number is the safe choice.",
            )}
          </p>
          <ol className="steps">
            <li>{t("Press the button; a QR code appears here.")}</li>
            <li>{t("On the phone: WhatsApp › Settings › Linked devices › Link a device, and scan it.")}</li>
            <li>{t("Write to yourself (Message yourself) to talk to cockpit, or pair another number.")}</li>
          </ol>
          <div className="row-actions">
            <button
              type="button"
              className="button button-primary"
              disabled={link.busy}
              onClick={() => void link.trigger()}
            >
              {t("Link with a QR code")}
            </button>
            <ErrorLine error={link.error} />
          </div>
        </>
      ) : (
        <>
          <ol className="steps">
            <li>
              {t(
                "In Meta for Developers, create an app with the WhatsApp product and a business phone number.",
              )}
            </li>
            <li>{t("Paste the details below; cockpit checks them with Meta before it keeps them.")}</li>
            <li>
              {t(
                "Point the app's webhook at this service (see below), subscribe to messages, then pair your number with the code cockpit shows.",
              )}
            </li>
          </ol>
          <CloudForm replacing={false} />
        </>
      )}
    </>
  );
}

function WhatsAppSection() {
  const { workspace, request } = useStore();
  const view = workspace?.whatsapp;
  const status = whatsappStatus(view);
  const configured = view !== undefined && view.state !== "not_configured";
  const remove = useAction(() => request({ type: "whatsapp_remove" }));
  const relink = useAction(() => request({ type: "whatsapp_connect", connect: { adapter: "baileys" } }));
  // Meta needs a public HTTPS address: the remote listener's quick tunnel when it runs.
  const tunnel = workspace?.remote.tunnels.cloudflared.url;
  const webhookUrl = view?.webhookPath
    ? `${tunnel ?? `http://127.0.0.1:${DEFAULT_SERVICE_PORT}`}${view.webhookPath}`
    : undefined;

  return (
    <section className="panel" aria-labelledby="whatsapp-title">
      <div className="panel-head">
        <h2 className="panel-title" id="whatsapp-title">
          WhatsApp
        </h2>
        <span className="account-status" data-tone={status.tone}>
          {status.text}
          {view?.account ? ` · ${view.account}` : ""}
        </span>
      </div>
      {view?.state === "error" && view.error && (
        <p className="inline-error" role="alert">
          {view.error}
        </p>
      )}

      {!configured || !view ? (
        <WhatsAppSetup />
      ) : (
        <>
          {view.state === "scan_qr" && view.qrSvg && (
            <div className="qr-box">
              <img
                className="qr-image"
                alt={t("QR code to link cockpit in WhatsApp")}
                src={`data:image/svg+xml;utf8,${encodeURIComponent(view.qrSvg)}`}
              />
              <p>
                {t(
                  "On the phone: WhatsApp › Settings › Linked devices › Link a device, then scan this. The code renews every 20 seconds.",
                )}
              </p>
            </div>
          )}
          {view.adapter === "baileys" && view.state === "error" && (
            <div className="row-actions">
              <button
                type="button"
                className="button button-primary"
                disabled={relink.busy}
                onClick={() => void relink.trigger()}
              >
                {t("Show a new QR code")}
              </button>
              <ErrorLine error={relink.error} />
            </div>
          )}
          {view.state !== "scan_qr" && (
            <Pairing
              gateway="whatsapp"
              view={view}
              connected={view.state === "connected"}
              selfChat={view.selfChat}
            />
          )}
          {view.adapter === "cloud" && webhookUrl && (
            <div className="pairing-code">
              <span className="field-label">
                {tunnel
                  ? t(
                      "Webhook: enter this address and the verify token in Meta's webhook settings. It is served by remote access through Cloudflare's tunnel; it needs no device token, because Meta signs every delivery.",
                    )
                  : t(
                      "Webhook: Meta must reach this over public HTTPS. Turn on Remote access and start its Cloudflare tunnel, then enter the address shown here and the verify token in Meta's webhook settings. Sending works without it.",
                    )}
              </span>
              <code className="mono pairing-command">{webhookUrl}</code>
            </div>
          )}
          <Notifications gateway="whatsapp" view={view} />
          <details className="token-details">
            <summary>{view.adapter === "cloud" ? t("Cloud API details") : t("Linked device")}</summary>
            {view.adapter === "cloud" ? (
              <CloudForm replacing />
            ) : (
              <p className="field-hint">
                {t(
                  "The session is kept in cockpit's data folder, so a restart reconnects without a new scan. Removing WhatsApp unlinks cockpit from the phone.",
                )}
              </p>
            )}
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={remove.busy}
              onClick={() => void remove.trigger()}
            >
              {t("Remove WhatsApp")}
            </button>
            <ErrorLine error={remove.error} />
          </details>
        </>
      )}
      <p className="field-hint">
        {t(
          "WhatsApp has no buttons: approvals and questions come numbered (\"1 = Allow, 2 = Deny\"); reply with the number. The Cloud API's token and secrets are kept in the system's credential store. With the Cloud API, Meta lets a business write freely only within 24 hours of your last message.",
        )}
      </p>
    </section>
  );
}

function SpeechToText({ voice }: { voice: VoiceView }) {
  const { request } = useStore();
  const setModel = useAction((model: WhisperModel) => request({ type: "voice_set", model }));
  const prepare = useAction(() => request({ type: "voice_prepare" }));
  const [heard, setHeard] = useState<string>();
  const test = useAction(
    () => request({ type: "voice_test" }),
    (ack) => setHeard(ack.text ?? ""),
  );
  const stt = voice.speechToText;
  return (
    <div className="voice-block">
      <fieldset className="field">
        <legend className="field-label">{t("Speech to text (whisper.cpp on this computer)")}</legend>
        <select
          value={voice.model}
          disabled={setModel.busy || stt.state === "downloading"}
          aria-label={t("Speech model")}
          onChange={(event) => void setModel.trigger(WhisperModel.parse(event.target.value))}
        >
          {(Object.keys(MODEL_LABEL) as WhisperModel[]).map((model) => (
            <option key={model} value={model}>
              {t(MODEL_LABEL[model])}
            </option>
          ))}
        </select>
      </fieldset>
      {stt.state === "downloading" ? (
        <div className="download-line">
          <span>{t("Downloading {step}…", { step: t(STEP_LABEL[stt.step ?? ""] ?? stt.step ?? "") })}</span>
          <progress max={1} {...(stt.progress === undefined ? {} : { value: stt.progress })} />
          {stt.progress !== undefined && <span className="muted">{Math.round(stt.progress * 100)}%</span>}
        </div>
      ) : (
        <p className="field-hint">
          {stt.state === "ready"
            ? t(
                "Ready. Voice notes and the mic button are turned into text here; nothing leaves this computer.",
              )
            : t("Not downloaded yet. The first voice note downloads it, or download it now.")}
        </p>
      )}
      <ErrorLine error={stt.error ?? setModel.error ?? prepare.error} />
      <div className="row-actions">
        {stt.state !== "ready" && (
          <button
            type="button"
            className="button button-secondary"
            disabled={prepare.busy || stt.state === "downloading"}
            onClick={() => void prepare.trigger()}
          >
            {t("Download")}
          </button>
        )}
        <button
          type="button"
          className="button button-secondary"
          disabled={test.busy || stt.state === "downloading" || !voice.textToSpeech.available}
          onClick={() => void test.trigger()}
        >
          {test.busy ? t("Speaking and listening…") : t("Test: speak, then transcribe")}
        </button>
      </div>
      {heard !== undefined && (
        <p className="field-hint">
          {t("Heard:")} <strong>{heard || t("(nothing)")}</strong>
        </p>
      )}
      <ErrorLine error={test.error} />
    </div>
  );
}

function TextToSpeech({ voice }: { voice: VoiceView }) {
  const { request } = useStore();
  const tts = voice.textToSpeech;
  const setVoice = useAction((name: string) => request({ type: "voice_set", voice: name }));
  const sample = useAction(
    () => request({ type: "voice_speak", text: "Hello. This is how cockpit reads answers aloud." }),
    (ack) => {
      if (ack.audio) playAudio(ack.audio);
    },
  );
  if (!tts.available)
    return (
      <p className="field-hint">{t("Reading aloud uses Windows' own voices and is not available here.")}</p>
    );
  return (
    <div className="voice-block">
      <fieldset className="field">
        <legend className="field-label">{t("Text to speech (Windows' voices)")}</legend>
        <select
          value={tts.voice ?? ""}
          disabled={setVoice.busy}
          aria-label={t("Voice")}
          onChange={(event) => void setVoice.trigger(event.target.value)}
        >
          <option value="">{t("The system's default voice")}</option>
          {tts.voices.map((v) => (
            <option key={v.name} value={v.name}>
              {v.name} ({v.culture})
            </option>
          ))}
        </select>
        <span className="field-hint">
          {t(
            "More voices: Windows Settings › Time & language › Speech. cockpit lists the desktop (SAPI) voices.",
          )}
        </span>
      </fieldset>
      <ErrorLine error={tts.error ?? setVoice.error ?? sample.error} />
      <div className="row-actions">
        <button
          type="button"
          className="button button-secondary"
          disabled={sample.busy}
          onClick={() => void sample.trigger()}
        >
          {sample.busy ? t("Speaking…") : t("Play a sample")}
        </button>
      </div>
    </div>
  );
}

function VoiceSection() {
  const { workspace } = useStore();
  const voice = workspace?.voice;
  return (
    <section className="panel" aria-labelledby="voice-title">
      <div className="panel-head">
        <h2 className="panel-title" id="voice-title">
          {t("Voice")}
        </h2>
      </div>
      {voice && (
        <>
          <SpeechToText voice={voice} />
          <TextToSpeech voice={voice} />
        </>
      )}
      <p className="field-hint">
        {t(
          "Both run on this computer for free: whisper.cpp hears, Windows speaks, ffmpeg converts between formats. Whatever is missing is downloaded into cockpit's data folder the first time it is needed.",
        )}
      </p>
    </section>
  );
}

export function GatewaysPage() {
  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Telegram & WhatsApp")}</h1>
          <p className="title-line">
            {t("Reach cockpit from your phone and by voice: approvals, results and questions.")}
          </p>
        </div>
      </div>
      <ForwardingSection />
      <TelegramSection />
      <WhatsAppSection />
      <VoiceSection />
    </div>
  );
}
