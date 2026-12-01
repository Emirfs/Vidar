/**
 * Claude exports for tests (ADR 0025): a stored (uncompressed) zip writer and a conversation shaped like
 * today's claude.ai export, with a branch, an attachment, a file left out, an artifact made and updated.
 */
import { crc32 } from "node:zlib";

/** A zip that stores (no compression) the given files, enough for the reader. */
export function storedZip(files: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(text);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((sum, c) => sum + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]));
}

/** A conversation as claude.ai exports it today: content blocks, an artifact made then updated, a file. */
export const SAMPLE_CONVERSATION = {
  uuid: "c0ffee00-0000-4000-8000-000000000001",
  name: "ESP32 MQTT reconnect",
  summary: "",
  created_at: "2025-03-01T09:00:00.000000Z",
  updated_at: "2025-03-01T09:05:00.000000Z",
  account: { uuid: "acc" },
  chat_messages: [
    {
      uuid: "m1",
      sender: "human",
      text: "Why does my ESP32 drop MQTT every hour?",
      content: [{ type: "text", text: "Why does my ESP32 drop MQTT every hour?" }],
      created_at: "2025-03-01T09:00:00.000000Z",
      attachments: [
        {
          file_name: "log.txt",
          file_size: 20,
          file_type: "txt",
          extracted_content: "E (3600) mqtt: ```keepalive```",
        },
      ],
      files: [{ file_name: "board.jpg" }],
      parent_message_uuid: "00000000-0000-4000-8000-000000000000",
    },
    {
      uuid: "m2",
      sender: "assistant",
      text: "",
      content: [
        { type: "thinking", thinking: "The broker closes idle sessions." },
        { type: "text", text: "The keepalive is too long. Here is a fix:" },
        {
          type: "tool_use",
          name: "artifacts",
          input: {
            id: "mqtt_fix",
            type: "application/vnd.ant.code",
            language: "c",
            title: "MQTT fix",
            command: "create",
            content: "cfg.keepalive = 120;",
          },
        },
        { type: "tool_result", name: "artifacts", content: [{ type: "text", text: "OK" }] },
        { type: "tool_use", name: "web_search", input: { query: "esp-mqtt keepalive" } },
        {
          type: "tool_result",
          name: "web_search",
          content: [{ type: "knowledge", title: "ESP-MQTT docs", url: "https://docs.espressif.com" }],
        },
      ],
      created_at: "2025-03-01T09:01:00.000000Z",
      parent_message_uuid: "m1",
    },
    {
      uuid: "m3-old",
      sender: "human",
      text: "An edited-away question",
      content: [{ type: "text", text: "An edited-away question" }],
      created_at: "2025-03-01T09:02:00.000000Z",
      parent_message_uuid: "m2",
    },
    {
      uuid: "m3",
      sender: "human",
      text: "Make it 60 seconds.",
      content: [{ type: "text", text: "Make it 60 seconds." }],
      created_at: "2025-03-01T09:03:00.000000Z",
      parent_message_uuid: "m2",
    },
    {
      uuid: "m4",
      sender: "assistant",
      content: [
        {
          type: "tool_use",
          name: "artifacts",
          input: { id: "mqtt_fix", command: "update", old_str: "120", new_str: "60" },
        },
      ],
      created_at: "2025-03-01T09:04:00.000000Z",
      parent_message_uuid: "m3",
    },
  ],
};
