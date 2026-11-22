import { afterEach, expect, test } from "bun:test";
import { type BotState, type IncomingCallback, type IncomingText, TelegramBot } from "./bot.ts";
import { FakeTelegram } from "./testing.ts";
import { excerpt, splitText } from "./text.ts";

const owner = { id: 1001, first_name: "Owner" };
const stranger = { id: 2002, first_name: "Stranger" };

let telegram: FakeTelegram;
let bot: TelegramBot | undefined;

afterEach(async () => {
  await bot?.stop();
  bot = undefined;
  await telegram.stop();
});

function startBot(options: { token?: string; code?: string } = {}) {
  telegram = new FakeTelegram();
  let code: string | undefined = options.code ?? "pair-me";
  const texts: { from: number; text: IncomingText }[] = [];
  const callbacks: IncomingCallback[] = [];
  const states: BotState[] = [];
  let offset = 0;
  const instance = new TelegramBot({
    token: options.token ?? telegram.token,
    apiBase: telegram.url,
    offset: 0,
    pollSeconds: 1,
    retryMs: { min: 20, max: 40 },
    claimPairing: (given) => {
      if (code === undefined || given !== code) return false;
      code = undefined;
      return true;
    },
    paired: () => {},
    saveOffset: (next) => {
      offset = next;
    },
    status: (state) => states.push(state),
    onText: (text) => {
      texts.push({ from: instance.owner?.chatId ?? 0, text });
    },
    onCallback: (query) => {
      callbacks.push(query);
    },
  });
  bot = instance;
  instance.start();
  return { bot: instance, texts, callbacks, states, offset: () => offset };
}

test("pairing takes only the code cockpit shows, once, and then only the paired chat is heard", async () => {
  const { bot, texts, callbacks, offset } = startBot();

  telegram.say(stranger, "/start wrong-code");
  telegram.say(stranger, "hello?");
  await telegram.waitFor(() => (offset() >= 3 ? true : undefined));
  expect(bot.owner).toBeUndefined();
  expect(texts).toEqual([]);

  telegram.say(owner, "/start pair-me");
  await telegram.waitFor(() => bot.owner);
  expect(bot.owner).toEqual({ chatId: owner.id, name: "Owner" });

  // The code is spent: a stranger who learns it later still gets nowhere, and is never answered.
  telegram.say(stranger, "/start pair-me");
  telegram.say(stranger, "/status");
  telegram.say(owner, "/status");
  await telegram.waitFor(() => (texts.length > 0 ? true : undefined));
  expect(texts.map((t) => t.text.text)).toEqual(["/status"]);
  expect(bot.owner?.chatId).toBe(owner.id);
  expect(telegram.sentTo(stranger.id)).toEqual([]);

  // Buttons work for the owner only.
  const [sent] = await bot.send("Allow?", { keyboard: [[{ text: "Allow", callback_data: "x:0" }]] });
  telegram.press(stranger, sent as number, "x:0");
  telegram.press(owner, sent as number, "x:0");
  await telegram.waitFor(() => (callbacks.length > 0 ? true : undefined));
  expect(callbacks).toEqual([expect.objectContaining({ data: "x:0", messageId: sent })]);

  // How far the bot read is reported, so a restart continues after the last update.
  expect(offset()).toBe(9);
});

test("a refused token stops polling with an error instead of retrying forever", async () => {
  const { states } = startBot({ token: "999:wrong" });
  const fatal = await telegram.waitFor(() => states.find((s) => s.state === "error"));
  expect(fatal).toEqual({ state: "error", error: expect.stringContaining("refused"), fatal: true });
  expect(JSON.stringify(states)).not.toContain("999:wrong");
});

test("a streamed reply edits one message at most every interval and sends more when it outgrows one", async () => {
  const { bot } = startBot();
  telegram.say(owner, "/start pair-me");
  await telegram.waitFor(() => bot.owner);

  const reply = bot.reply(200);
  for (const word of ["one", "one two", "one two three", "one two three four"]) reply.set(word);
  await telegram.waitFor(() => (telegram.sentTo(owner.id).length > 0 ? true : undefined));
  await reply.finish("one two three four five");
  const [message] = telegram.sentTo(owner.id);
  expect(message?.text).toBe("one two three four five");
  expect(message?.edits).toBeLessThanOrEqual(1);

  const long = `${"a".repeat(3000)}\n\n${"b".repeat(3000)}`;
  const second = bot.reply(10);
  await second.finish(long);
  const parts = telegram.sentTo(owner.id).slice(1);
  expect(parts.map((p) => p.text)).toEqual(["a".repeat(3000), "b".repeat(3000)]);
});

test("text is split at paragraph, line or word breaks under the limit and never inside a surrogate pair", () => {
  expect(splitText("short")).toEqual(["short"]);
  expect(splitText("")).toEqual([""]);
  expect(splitText("aaaa bbbb cccc", 10)).toEqual(["aaaa bbbb", "cccc"]);
  expect(splitText("line one\nline two", 12)).toEqual(["line one", "line two"]);
  const emoji = "😀".repeat(6);
  const parts = splitText(emoji, 5);
  expect(parts.join("")).toBe(emoji);
  for (const part of parts) {
    expect(part.length).toBeLessThanOrEqual(5);
    expect(part.length % 2).toBe(0);
  }
  expect(excerpt("one two three four", 10)).toBe("one two…");
});
