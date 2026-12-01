import { expect, test } from "bun:test";
import { readClaudeExport } from "./claude-export.ts";
import { SAMPLE_CONVERSATION, storedZip } from "./testing-claude.ts";

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

test("a conversation becomes messages, artifacts and events on its current branch", () => {
  const { conversations, empty, problems } = readClaudeExport(json([SAMPLE_CONVERSATION]));
  expect(problems).toEqual([]);
  expect(empty).toBe(0);
  const [conversation] = conversations;
  expect(conversation).toMatchObject({
    externalId: SAMPLE_CONVERSATION.uuid,
    title: "ESP32 MQTT reconnect",
    createdAt: "2025-03-01T09:00:00.000Z",
    artifacts: 2,
    attachments: 1,
    missingFiles: 1,
  });
  const rows = conversation?.messages.map((m) => `${m.role}:${m.event?.kind ?? m.text.split("\n")[0]}`);
  expect(rows).toEqual([
    "user:Why does my ESP32 drop MQTT every hour?",
    "note:Not in the Claude export, so not here: board.jpg.",
    "event:thinking",
    "event:artifact",
    "event:tool_call",
    "event:tool_result",
    "assistant:The keepalive is too long. Here is a fix:",
    // The edited-away question is not on the branch Claude shows.
    "user:Make it 60 seconds.",
    "event:artifact",
    "assistant:(Made “MQTT fix”.)",
  ]);
  // The attachment's text goes with the prompt, between plain marker lines.
  expect(conversation?.messages[0]?.text).toContain(
    "--- Attached: log.txt ---\nE (3600) mqtt: ```keepalive```\n--- End of log.txt ---",
  );
  const artifacts = conversation?.messages.flatMap((m) => (m.event?.kind === "artifact" ? [m.event] : []));
  expect(artifacts?.map((a) => [a.artifactId, a.type, a.language, a.content])).toEqual([
    ["mqtt_fix", "code", "c", "cfg.keepalive = 120;"],
    ["mqtt_fix", "code", "c", "cfg.keepalive = 60;"],
  ]);
  const result = conversation?.messages.find((m) => m.event?.kind === "tool_result")?.event;
  expect(result).toMatchObject({ ok: true, output: "ESP-MQTT docs — https://docs.espressif.com" });
});

test("legacy exports: text only, inline artifacts, no names", () => {
  const legacy = {
    uuid: "legacy-1",
    name: "",
    created_at: "2024-01-02T03:04:05Z",
    updated_at: "2024-01-02T03:10:00Z",
    chat_messages: [
      { sender: "human", text: "Draw a box\nplease", created_at: "2024-01-02T03:04:05Z" },
      {
        sender: "assistant",
        text: 'Sure.\n<antArtifact identifier="Box SVG!" type="image/svg+xml" title="Box">\n<svg/>\n</antArtifact>',
        created_at: "2024-01-02T03:05:00Z",
      },
    ],
  };
  const [conversation] = readClaudeExport(json([legacy, { uuid: "empty", chat_messages: [] }])).conversations;
  expect(conversation?.title).toBe("Draw a box");
  expect(conversation?.messages.map((m) => m.role)).toEqual(["user", "event", "assistant"]);
  expect(conversation?.messages[1]?.event).toMatchObject({
    kind: "artifact",
    artifactId: "box-svg-",
    type: "svg",
  });
  expect(conversation?.messages[2]?.text).toBe("Sure.");
});

test("the zip is read at its root or in one folder; projects come along; anything else is refused", () => {
  const project = {
    uuid: "p1",
    name: "Firmware",
    description: "Field boxes",
    prompt_template: "Answer in Turkish.",
    docs: [{ filename: "pins.md", content: "GPIO4 = relay" }],
    updated_at: "2025-02-01T00:00:00Z",
  };
  const zip = storedZip({
    "export/conversations.json": JSON.stringify([SAMPLE_CONVERSATION]),
    "export/projects.json": JSON.stringify([project, { uuid: "starter", is_starter_project: true }]),
    "export/users.json": JSON.stringify([{ email_address: "never@read" }]),
  });
  const read = readClaudeExport(zip);
  expect(read.conversations).toHaveLength(1);
  expect(read.projects).toEqual([
    {
      externalId: "p1",
      name: "Firmware",
      description: "Field boxes",
      instructions: "Answer in Turkish.",
      docs: [{ name: "pins.md", content: "GPIO4 = relay" }],
      updatedAt: "2025-02-01T00:00:00.000Z",
    },
  ]);
  expect(() => readClaudeExport(storedZip({ "notes.txt": "hi" }))).toThrow("no conversations.json");
  expect(() => readClaudeExport(new TextEncoder().encode("hello"))).toThrow("not a Claude export");
  expect(() => readClaudeExport(new TextEncoder().encode("[{"))).toThrow("not valid JSON");
});
