/**
 * The `chat_topic` tool: the chat's agent names what the conversation is about in a word or three, so the
 * user's sidebar groups it under that topic inside its folder. The user can move it to another topic at any
 * time; the agent only names it once, early, or when the user asks.
 */
import { ToolError } from "./paths.ts";
import { type HarnessTool, stringArg } from "./tools.ts";

/** A chat's topic, for its own agent. */
export interface TopicAccess {
  /** The chat's topic now, when it has one. */
  current(): string | undefined;
  /** The topics of the user's other chats in this chat's folder, most used first. */
  existing(): readonly string[];
  /** Puts the chat under `topic`. */
  set(topic: string): void;
}

/** The longest topic name: it is a sidebar heading. */
export const TOPIC_CHARS = 40;

export function topicTool(access: TopicAccess): HarnessTool {
  return {
    definition: {
      name: "chat_topic",
      description: [
        "Name what this chat is about in 1-3 words (e.g. Firmware OTA, Sidebar design), so the user's sidebar groups it under that topic.",
        "Call it once, early in the chat's first turn, and again only when the user asks to move the chat. Reuse an existing topic when one fits; the result lists them.",
      ].join("\n"),
      parameters: {
        type: "object",
        properties: {
          topic: {
            type: "string",
            description: "1-3 words, the user's language, no punctuation at the end.",
          },
        },
        required: ["topic"],
        additionalProperties: false,
      },
    },
    // It only files the chat in the user's list.
    tier: "read",
    async prepare(args) {
      const topic = stringArg(args, "topic")
        .trim()
        .replace(/[.:;,]+$/, "");
      if (topic === "" || topic.length > TOPIC_CHARS)
        throw new ToolError(`topic must be 1-${TOPIC_CHARS} characters.`);
      // An existing topic written another way (case) is that topic.
      const same = access.existing().find((name) => name.toLowerCase() === topic.toLowerCase());
      const name = same ?? topic;
      return {
        summary: `Topic "${name}"`,
        async run() {
          access.set(name);
          const others = access.existing().filter((other) => other !== name);
          return {
            ok: true,
            output: `The chat is under "${name}".${others.length > 0 ? ` Other topics here: ${others.join(", ")}.` : ""}`,
          };
        },
      };
    },
  };
}

/**
 * The context reminder line that asks the agent to name a chat's topic, while it has none: it rides on each
 * user message until a topic is set, and the system prompt never changes for it (ADR 0062). `call` is how the
 * agent calls `chat_topic`: by name, or through `call_tool` while its group is mounted (`callFor`, ADR 0064).
 */
export function topicReminder(access: TopicAccess, call: string): string | undefined {
  if (access.current() !== undefined) return undefined;
  const existing = access.existing();
  return [
    `This chat has no topic yet: call ${call} once in this turn, early, with what it is about in 1-3 words.`,
    existing.length > 0
      ? `Topics the user already has in this folder: ${existing.join(", ")}. Reuse one when it fits.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}
