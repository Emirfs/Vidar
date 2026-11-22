/**
 * Messaging gateways: connections between the cockpit service and a messaging platform. F4 has Telegram;
 * WhatsApp follows in F6. Each gateway only speaks its platform; the service decides what to say.
 */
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
  REPLY_EDIT_INTERVAL_MS,
  StreamedReply,
  TelegramBot,
  type TelegramBotOptions,
  type TelegramOwner,
} from "./telegram/bot.ts";
export { excerpt, splitText } from "./telegram/text.ts";
