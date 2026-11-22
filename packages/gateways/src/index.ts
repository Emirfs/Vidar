/**
 * Messaging gateways: connections between the cockpit service and a messaging platform (Telegram,
 * WhatsApp). Each gateway only speaks its platform and offers the owner's conversation as a `Messenger`;
 * the service decides what to say.
 */
export {
  type Choice,
  type Choices,
  type Messenger,
  REPLY_EDIT_INTERVAL_MS,
  type SendOptions,
  StreamedReply,
} from "./messenger.ts";
export {
  type InlineButton,
  type InlineKeyboard,
  MESSAGE_LIMIT,
  TELEGRAM_API,
  TelegramApi,
  TelegramError,
  type TelegramUser,
} from "./telegram/api.ts";
export {
  type BotState,
  type IncomingCallback,
  type IncomingText,
  type IncomingVoice,
  TelegramBot,
  type TelegramBotOptions,
  type TelegramOwner,
} from "./telegram/bot.ts";
export { excerpt, splitText } from "./telegram/text.ts";
export { BaileysLink, type BaileysOptions } from "./whatsapp/baileys.ts";
export {
  CloudApiError,
  type CloudCredentials,
  CloudLink,
  GRAPH_API,
  webhookSignature,
} from "./whatsapp/cloud.ts";
export {
  WHATSAPP_MESSAGE_LIMIT,
  type WhatsAppIncoming,
  type WhatsAppLink,
  type WhatsAppLinkEvents,
  type WhatsAppLinkState,
  whatsappMessenger,
} from "./whatsapp/link.ts";
