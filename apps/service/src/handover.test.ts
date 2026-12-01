import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest } from "@cockpit/llm";
import { scriptedAnswer, toolCallBlock } from "@cockpit/llm/testing";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";

let dir: string;
let db: ServiceDatabase;
let service: RunningService;
let calls: CallRequest[];
let script: AssistantMessage[];

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cockpit-handover-")));
  db = openDatabase(":memory:");
  calls = [];
  script = [];
  service = startTestService(db, dir, { calls, script }).service;
});

afterEach(async () => {
  await service.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a chat's agent hands over: a linked chat starts from the handover and its notes, and goes on", async () => {
  const c = await connect(service.port);
  c.send(hello);
  await c.next("state");
  script.push(
    scriptedAnswer(toolCallBlock("notes", { action: "write", text: "Goal: ship M0d." }, { id: "n1" })),
    scriptedAnswer(toolCallBlock("handover", { text: "Done: M0c. Next: M0d batch rules." }, { id: "h1" })),
    scriptedAnswer("The work goes on in a new chat."),
    scriptedAnswer("Going on with M0d."),
  );
  const a = (await c.request({ type: "chat_create", model: "fake/echo-1", text: "Do the plan" }))
    .createdId as string;
  const state = await c.next("state", (s) => {
    const next = s.state.chats.find((chat) => chat.continuedFrom === a);
    return next?.status === "idle" && s.state.chats.find((chat) => chat.id === a)?.status === "idle";
  });
  const old = state.state.chats.find((chat) => chat.id === a);
  const next = state.state.chats.find((chat) => chat.continuedFrom === a);
  expect(old?.continuedIn).toBe(next?.id);
  expect(next?.title).toBe("Do the plan (cont.)");
  const first = db.listChatMessages(next?.id as string).find((m) => m.role === "user")?.text ?? "";
  expect(first).toContain(`Continued from the chat "Do the plan" (${a})`);
  expect(first).toContain("Next: M0d batch rules.");
  expect(first).toContain("Goal: ship M0d.");
  expect(db.listChatMessages(a).some((m) => m.role === "note" && m.text.includes(next?.id as string))).toBe(
    true,
  );
});
