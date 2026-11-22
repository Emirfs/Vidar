/** Fakes of the messaging platforms for tests: a Telegram Bot API, a WhatsApp link and Meta's Graph API. */
export { FAKE_BOT, type FakeMessage, FakeTelegram } from "./telegram/testing.ts";
export {
  FakeGraphApi,
  type FakeGraphCall,
  type FakeSent,
  FakeWhatsAppLink,
  waitFor,
  webhookPayload,
} from "./whatsapp/testing.ts";
