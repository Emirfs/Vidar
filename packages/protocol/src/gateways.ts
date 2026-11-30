/** Messaging gateways and voice as clients see them: never a token, secret or session key. */
import { z } from "zod";

export const GatewayId = z.enum(["telegram", "whatsapp"]);
export type GatewayId = z.infer<typeof GatewayId>;

/** What a gateway tells its owner about, each switchable. */
export const GatewayNotify = z.object({
  /**
   * A run or chat needs an approval or asks a question (with buttons or numbered replies to answer), whether
   * or not the conversation is forwarded: it blocks work and can be answered from the gateway.
   */
  approvals: z.boolean(),
  /**
   * A forwarded run (`RunSummary.forward`) finished its turn or failed; a forwarded chat answered. The
   * gateway's own chat always counts as forwarded; its answers to the gateway's messages come as replies.
   */
  finished: z.boolean(),
  /** A daily budget passed 80% or 100%. */
  budgets: z.boolean(),
  /** A schedule fired: its run's or chat's result, or why it could not start. */
  schedules: z.boolean(),
  /** A task's run finished its turn (the task is ready for review) or failed. */
  tasks: z.boolean(),
  /** A field incident was opened, escalated to you, or resolved. */
  incidents: z.boolean(),
  /** The morning and weekly reports (phase 7). */
  reports: z.boolean(),
});
export type GatewayNotify = z.infer<typeof GatewayNotify>;

/** What every gateway's view shares. */
const GatewayCommon = {
  error: z.string().optional(),
  /** Display name of the owner (the paired chat); absent until someone pairs. */
  owner: z.string().optional(),
  /** The one-time code that pairs a chat (`/start <code>`), while one is open. */
  pairingCode: z.string().optional(),
  pairingExpiresAt: z.iso.datetime().optional(),
  notify: GatewayNotify,
  /** Answers to messages from the gateway also come as a voice note (Windows' voice, OGG/Opus). */
  voiceReplies: z.boolean(),
};

/**
 * not_configured: no bot token · connecting: the token is stored and the bot is reaching Telegram ·
 * connected: polling works · error: Telegram refused the token or cannot be reached (retried with backoff
 * unless the token was refused).
 */
export const TelegramState = z.enum(["not_configured", "connecting", "connected", "error"]);
export type TelegramState = z.infer<typeof TelegramState>;

export const TelegramView = z.object({
  state: TelegramState,
  /** The bot's @username, once Telegram confirmed the token. */
  botUsername: z.string().optional(),
  /**
   * Each ESP device's own topic in the paired chat: `on`, or `unavailable` with why (usually the bot's
   * threaded mode is off in @BotFather); then device news goes to the main chat with a `[label]` prefix.
   * Absent until a chat is paired and a device exists.
   */
  deviceTopics: z.object({ state: z.enum(["on", "unavailable"]), error: z.string().optional() }).optional(),
  ...GatewayCommon,
});
export type TelegramView = z.infer<typeof TelegramView>;

/** baileys: linked to the user's own WhatsApp by a QR code (unofficial) · cloud: Meta's Cloud API (official). */
export const WhatsAppAdapter = z.enum(["baileys", "cloud"]);
export type WhatsAppAdapter = z.infer<typeof WhatsAppAdapter>;

/**
 * not_configured: no adapter chosen · connecting · scan_qr: Baileys waits for the QR code to be scanned ·
 * connected · error (retried unless the credentials were refused or the QR code was never scanned).
 */
export const WhatsAppState = z.enum(["not_configured", "connecting", "scan_qr", "connected", "error"]);
export type WhatsAppState = z.infer<typeof WhatsAppState>;

export const WhatsAppView = z.object({
  state: WhatsAppState,
  adapter: WhatsAppAdapter.optional(),
  /** The linked WhatsApp account (Baileys) or the business number (Cloud API). */
  account: z.string().optional(),
  /** Baileys: the QR code to scan in WhatsApp › Linked devices, as SVG markup. */
  qrSvg: z.string().optional(),
  /** Baileys without a paired number: the owner is the account's own "Message yourself" chat. */
  selfChat: z.boolean(),
  /** Cloud API: the business number's id and the path on the service Meta's webhook must reach. */
  phoneNumberId: z.string().optional(),
  webhookPath: z.string().optional(),
  ...GatewayCommon,
});
export type WhatsAppView = z.infer<typeof WhatsAppView>;

/** How to connect WhatsApp. The Cloud API's token, app secret and verify token go to the credential store. */
export const WhatsAppConnect = z.discriminatedUnion("adapter", [
  z.object({ adapter: z.literal("baileys") }),
  z.object({
    adapter: z.literal("cloud"),
    token: z.string().trim().min(1),
    phoneNumberId: z.string().trim().regex(/^\d+$/, "The phone number id is a number."),
    appSecret: z.string().trim().min(1),
    verifyToken: z.string().trim().min(8),
    /** Path on the service that receives Meta's webhook calls. */
    webhookPath: z
      .string()
      .trim()
      .regex(/^\/[\w\-/]*$/, "A path such as /webhooks/whatsapp."),
  }),
]);
export type WhatsAppConnect = z.infer<typeof WhatsAppConnect>;

/** whisper.cpp model sizes: bigger hears better and is slower. */
export const WhisperModel = z.enum(["tiny", "base", "small", "medium"]);
export type WhisperModel = z.infer<typeof WhisperModel>;

export const VoiceView = z.object({
  model: WhisperModel,
  /** Speech to text: whether whisper.cpp, the chosen model and ffmpeg are on this machine. */
  speechToText: z.object({
    state: z.enum(["not_downloaded", "downloading", "ready", "error"]),
    /** What is downloading: `ffmpeg`, `whisper` or `model`. */
    step: z.string().optional(),
    /** 0–1 while the size is known. */
    progress: z.number().min(0).max(1).optional(),
    error: z.string().optional(),
  }),
  /** Text to speech with Windows' own voices. */
  textToSpeech: z.object({
    available: z.boolean(),
    voices: z.array(z.object({ name: z.string(), culture: z.string() })),
    /** The chosen voice; the system's default when absent. */
    voice: z.string().optional(),
    error: z.string().optional(),
  }),
});
export type VoiceView = z.infer<typeof VoiceView>;
