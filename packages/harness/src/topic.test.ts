import { expect, test } from "bun:test";
import { ToolError } from "./paths.ts";
import type { ToolContext } from "./tools.ts";
import { type TopicAccess, topicReminder, topicTool } from "./topic.ts";

const context = {} as ToolContext;

function access(existing: string[]): TopicAccess & { topic: string | undefined } {
  const state = {
    topic: undefined as string | undefined,
    current: () => state.topic,
    existing: () => existing,
    set: (topic: string) => {
      state.topic = topic;
    },
  };
  return state;
}

test("the agent names a chat's topic, reusing an existing one written another way", async () => {
  const chat = access(["Firmware OTA", "Sidebar design"]);
  const tool = topicTool(chat);
  const call = await tool.prepare({ topic: "firmware ota." }, context);
  expect(call.summary).toBe('Topic "Firmware OTA"');
  expect(await call.run()).toMatchObject({ ok: true, output: expect.stringContaining("Sidebar design") });
  expect(chat.topic).toBe("Firmware OTA");
});

test("a topic too long or empty is refused before anything is filed", async () => {
  const chat = access([]);
  const tool = topicTool(chat);
  await expect(tool.prepare({ topic: "  " }, context)).rejects.toThrow(ToolError);
  await expect(tool.prepare({ topic: "x".repeat(41) }, context)).rejects.toThrow(ToolError);
  expect(chat.topic).toBeUndefined();
});

test("the reminder asks for a topic only while the chat has none, with the folder's topics", () => {
  const chat = access(["Firmware OTA"]);
  expect(topicReminder(chat, "chat_topic")).toContain("Firmware OTA");
  chat.set("Firmware OTA");
  expect(topicReminder(chat, "chat_topic")).toBeUndefined();
});
