import { afterEach, beforeEach, expect, test } from "bun:test";
import { IMPORT_CHUNK_BYTES, OWNER_USER_ID } from "@cockpit/protocol";
import { ChatImports, excerpt, projectNote } from "./chat-imports.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { SAMPLE_CONVERSATION, storedZip } from "./testing-claude.ts";

let db: ServiceDatabase;
let imports: ChatImports;
let changes: number;
const MODEL = "anthropic/claude-sonnet-5-5";

beforeEach(() => {
  db = openDatabase(":memory:");
  changes = 0;
  imports = new ChatImports(
    db,
    db.imports,
    () => changes++,
    () => new Date("2026-11-30T12:00:00Z"),
  );
});

afterEach(() => db.close());

const project = {
  uuid: "p1",
  name: "Firmware",
  description: "Field boxes",
  prompt_template: "Answer in Turkish.",
  docs: [{ filename: "pins.md", content: "GPIO4 = relay" }],
  updated_at: "2025-02-01T00:00:00Z",
};

/** Sends `zip` in chunks of `chunk` bytes, as the app does, and returns its upload id. */
function upload(zip: Uint8Array, userId = OWNER_USER_ID, chunk = IMPORT_CHUNK_BYTES): string {
  const id = crypto.randomUUID();
  for (let offset = 0; offset < zip.length; offset += chunk)
    imports.upload(userId, id, offset, Buffer.from(zip.subarray(offset, offset + chunk)).toString("base64"));
  return id;
}

const exportOf = (conversations: unknown[]) =>
  storedZip({
    "conversations.json": JSON.stringify(conversations),
    "projects.json": JSON.stringify([project]),
  });

test("a dry run counts; the import makes private, unforwarded chats at Claude's times", () => {
  const id = upload(exportOf([SAMPLE_CONVERSATION]), OWNER_USER_ID, 1000);
  const counted = imports.claude(OWNER_USER_ID, { uploadId: id, dryRun: true, model: MODEL });
  expect(counted).toMatchObject({
    conversations: 1,
    added: 1,
    messages: 4,
    artifacts: 2,
    attachments: 1,
    missingFiles: 1,
    projects: 1,
  });
  expect(db.listChats(10)).toEqual([]);
  expect(changes).toBe(0);

  const done = imports.claude(OWNER_USER_ID, { uploadId: id, dryRun: false, model: MODEL, projects: true });
  expect(done.added).toBe(1);
  expect(changes).toBe(1);
  const [chat] = db.listChats(10);
  expect(chat).toMatchObject({
    title: "ESP32 MQTT reconnect",
    model: MODEL,
    forward: false,
    ownerUserId: OWNER_USER_ID,
    createdAt: "2025-03-01T09:00:00.000Z",
    updatedAt: "2025-03-01T09:05:00.000Z",
  });
  expect(imports.imported(chat?.id ?? "")).toEqual({ source: "claude", at: "2026-11-30T12:00:00.000Z" });
  expect(db.listChatMessages(chat?.id ?? "").map((m) => m.role)).toEqual([
    "user",
    "note",
    "event",
    "event",
    "event",
    "event",
    "assistant",
    "user",
    "event",
    "assistant",
  ]);
  // The project became a private note.
  expect(db.listNotes(OWNER_USER_ID).map((n) => n.title)).toEqual(["Claude project: Firmware"]);
  // The upload is spent.
  expect(() => imports.claude(OWNER_USER_ID, { uploadId: id, dryRun: false, model: MODEL })).toThrow(
    "expired",
  );
});

test("a newer export updates a chat in place, or beside it once it was continued in cockpit", () => {
  imports.claude(OWNER_USER_ID, {
    uploadId: upload(exportOf([SAMPLE_CONVERSATION])),
    dryRun: false,
    model: MODEL,
  });
  const again = imports.claude(OWNER_USER_ID, {
    uploadId: upload(exportOf([SAMPLE_CONVERSATION])),
    dryRun: false,
    model: MODEL,
  });
  expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 1 });
  expect(db.listChats(10)).toHaveLength(1);

  const longer = {
    ...SAMPLE_CONVERSATION,
    updated_at: "2025-03-02T10:00:00Z",
    chat_messages: [
      ...SAMPLE_CONVERSATION.chat_messages,
      {
        uuid: "m5",
        sender: "human",
        text: "Thanks",
        created_at: "2025-03-02T10:00:00Z",
        parent_message_uuid: "m4",
      },
    ],
  };
  const updated = imports.claude(OWNER_USER_ID, {
    uploadId: upload(exportOf([longer])),
    dryRun: false,
    model: MODEL,
  });
  expect(updated).toMatchObject({ updated: 1 });
  const [chat] = db.listChats(10);
  const chatId = chat?.id ?? "";
  expect(db.listChatMessages(chatId).at(-1)?.text).toBe("Thanks");

  // Continued in cockpit: the next newer copy does not overwrite what was said here.
  db.appendChatMessage(chatId, {
    seq: 99,
    at: "2026-11-30T12:30:00.000Z",
    role: "user",
    text: "Going on here",
  });
  const newest = { ...longer, updated_at: "2025-03-03T10:00:00Z" };
  imports.claude(OWNER_USER_ID, { uploadId: upload(exportOf([newest])), dryRun: false, model: MODEL });
  expect(db.listChats(10)).toHaveLength(2);
  expect(db.listChatMessages(chatId).at(-1)?.text).toBe("Going on here");
});

test("search and recall find only the caller's imported text; deleting the chat forgets it", () => {
  imports.claude(OWNER_USER_ID, {
    uploadId: upload(exportOf([SAMPLE_CONVERSATION])),
    dryRun: false,
    model: MODEL,
  });
  const hits = imports.search(OWNER_USER_ID, "keepalive broker", 10);
  expect(hits.map((h) => h.role).sort()).toEqual(["assistant", "user"]);
  expect(hits.find((h) => h.role === "assistant")).toMatchObject({
    title: "ESP32 MQTT reconnect",
    seq: 7,
    at: "2025-03-01T09:01:00.000Z",
  });
  expect(imports.search("ayse", "keepalive", 10)).toEqual([]);

  // A member's own import is theirs alone.
  imports.claude("ayse", {
    uploadId: upload(exportOf([SAMPLE_CONVERSATION]), "ayse"),
    dryRun: false,
    model: MODEL,
  });
  expect(imports.search("ayse", "keepalive", 10)).toHaveLength(2);
  expect(db.listChats(10, "ayse")).toHaveLength(1);
  expect(() =>
    imports.claude(OWNER_USER_ID, { uploadId: upload(exportOf([]), "ayse"), dryRun: true, model: MODEL }),
  ).toThrow("expired");

  const chatId = db.listChats(10, OWNER_USER_ID)[0]?.id ?? "";
  db.deleteChat(chatId);
  expect(imports.search(OWNER_USER_ID, "keepalive", 10)).toEqual([]);
  expect(imports.imported(chatId)).toBeUndefined();
});

test("uploads come in order, within the size limit", () => {
  const id = crypto.randomUUID();
  imports.upload(OWNER_USER_ID, id, 0, Buffer.from("abc").toString("base64"));
  expect(() => imports.upload(OWNER_USER_ID, id, 10, "AAAA")).toThrow("went missing");
  expect(() => imports.upload("ayse", id, 3, "AAAA")).toThrow("expired");
  expect(() => imports.claude(OWNER_USER_ID, { uploadId: id, dryRun: true, model: "sonnet" })).toThrow(
    "Pick a model",
  );
  expect(() => imports.claude(OWNER_USER_ID, { uploadId: id, dryRun: true, model: MODEL })).toThrow(
    "not a Claude export",
  );
});

test("excerpts center on the match; project notes hold instructions and documents", () => {
  const long = `${"a ".repeat(500)}the keepalive was wrong ${"b ".repeat(500)}`;
  const cut = excerpt(long, "keepalive");
  expect(cut.startsWith("…")).toBe(true);
  expect(cut.endsWith("…")).toBe(true);
  expect(cut).toContain("keepalive");
  expect(excerpt("short text", "x")).toBe("short text");
  expect(
    projectNote({
      externalId: "p",
      name: "Firmware",
      description: "",
      instructions: "Be brief.",
      docs: [{ name: "pins.md", content: "GPIO4" }],
      updatedAt: "2025-01-01T00:00:00.000Z",
    }),
  ).toEqual({
    title: "Claude project: Firmware",
    text: "Imported from a Claude project.\n\n## Instructions\n\nBe brief.\n\n## pins.md\n\nGPIO4",
  });
});
