import { expect, test } from "bun:test";
import type { Message, ModelInfo } from "@vidar/llm";
import { autoEffort, conversationEffort, effortInForce, messageEffort, restartEffort } from "./effort.ts";

test("auto picks low for a short reply, medium for a question, high for code or a long reasoning ask", () => {
  expect(autoEffort("thanks, go on")).toBe("low");
  expect(autoEffort("evet")).toBe("low");
  expect(autoEffort("Which file holds the config?")).toBe("medium");
  expect(autoEffort("bunu nasıl yaparım")).toBe("medium");
  expect(autoEffort("Explain the retry loop")).toBe("medium");
  expect(autoEffort("look at this", 1)).toBe("medium");
  expect(autoEffort("Fix this:\n```ts\nconst a = 1;\n```")).toBe("high");
  expect(autoEffort("It fails with TypeError: x is undefined")).toBe("high");
  expect(
    autoEffort(`Design the sync between the two services. ${"It must survive restarts. ".repeat(10)}`),
  ).toBe("high");
  expect(autoEffort("word ".repeat(400))).toBe("high");
});

test("a message's level: a picked level as it is, else auto's pick within the model's levels", () => {
  const gemini: ModelInfo = {
    ref: "google/gemini-3-pro",
    provider: "google",
    id: "gemini-3-pro",
    name: "Gemini 3 Pro",
    thinkingLevels: ["low", "high"],
  };
  const plain: ModelInfo = { ref: "local/llama", provider: "local", id: "llama", name: "llama" };
  // Auto's medium is not one of Gemini 3's levels: the next one up.
  expect(messageEffort("auto", gemini, "Which file?")).toBe("high");
  expect(messageEffort("auto", gemini, "ok")).toBe("low");
  expect(messageEffort("low", gemini, "Which file?")).toBe("low");
  // Nothing picked (a gateway, a schedule): the same rule, so a short message thinks at low.
  expect(messageEffort(undefined, gemini, "ok")).toBe("low");
  expect(messageEffort(undefined, gemini, "Which file?")).toBe("high");
  expect(messageEffort(undefined, plain, "Which file?")).toBeUndefined();
  expect(messageEffort("auto", plain, "ok")).toBeUndefined();
  expect(messageEffort(undefined, undefined, "Which file?")).toBe("medium");
  expect(messageEffort("auto", undefined, "ok")).toBe("low");
});

test("a compaction starts the conversation over from the level in force", () => {
  const messages: Message[] = [
    { role: "user", content: "Summary.", timestamp: 1 },
    { role: "user", content: "Then this.", timestamp: 2, thinking: "high" },
    { role: "user", content: "And this.", timestamp: 3, thinking: "low" },
    { role: "user", content: "Last.", timestamp: 4 },
  ];
  expect(conversationEffort(messages)).toBe("high");
  expect(effortInForce(messages)).toBe("low");
  const restarted = restartEffort(messages, effortInForce(messages));
  expect(restarted.map((message) => (message.role === "user" ? message.thinking : undefined))).toEqual([
    "low",
    undefined,
    undefined,
    undefined,
  ]);
  expect(restarted[3]).toBe(messages[3] as Message);
});
