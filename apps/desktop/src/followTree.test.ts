import { describe, expect, test } from "bun:test";
import type { RunEvent } from "@vidar/protocol";
import type { TimelineItem } from "./DeviceAgentPanel.tsx";
import {
  contactsOf,
  exchangeWith,
  flattenFollow,
  followTree,
  latestSteps,
  shortTitle,
  toolAction,
  workOn,
} from "./followTree.ts";

let seq = 0;
const at = (minute: number) => `2026-11-30T10:${String(minute).padStart(2, "0")}:00.000Z`;
const item = (minute: number, event: RunEvent): TimelineItem => ({
  key: String(++seq),
  at: at(minute),
  event,
});
const message = (
  minute: number,
  direction: "out" | "in",
  peer: { kind: "chat" | "run" | "device" | "bot"; id: string; title: string },
  text: string,
  reply = false,
) =>
  item(minute, {
    kind: "agent_message",
    messageId: `m${seq}${reply ? ":reply" : ""}`,
    direction,
    peer,
    text,
    hop: 1,
  });

const lead = { kind: "bot", id: "lead", title: "Lead" } as const;
const tech = { kind: "bot", id: "tech", title: "Tech" } as const;
const infra = { kind: "bot", id: "infra", title: "Infra" } as const;
const box = { kind: "device", id: "fa-1", title: "Box 1" } as const;
const me = { kind: "chat", id: "me", title: "My chat" } as const;

describe("contactsOf", () => {
  test("counts each peer once and tells who wrote first", () => {
    const contacts = contactsOf([
      message(1, "out", lead, "Test the team"),
      message(5, "in", lead, "All fine", true),
      message(6, "in", box, "The box restarted"),
    ]);
    expect(contacts.map((c) => [c.node, c.messages, c.wroteAt, c.wroteUsAt])).toEqual([
      ["bot:lead", 2, at(1), undefined],
      ["device:fa-1", 1, undefined, at(6)],
    ]);
    expect(contacts[0]?.lastText).toBe("All fine");
    expect(contacts[0]?.lastDirection).toBe("in");
  });
});

describe("followTree", () => {
  const threads = new Map([
    ["chat:me", contactsOf([message(1, "out", lead, "Test the team"), message(2, "out", tech, "And you?")])],
    [
      "bot:lead",
      contactsOf([
        message(1, "in", me, "Test the team"),
        message(3, "out", tech, "Check box 1"),
        message(4, "out", infra, "Check the broker"),
      ]),
    ],
    ["bot:tech", contactsOf([message(3, "in", lead, "Check box 1"), message(4, "out", box, "status")])],
  ]);
  const leads = new Map([
    ["bot:tech", "bot:lead"],
    ["bot:infra", "bot:lead"],
  ]);

  test("groups the team under its lead, and a box under the bot that wrote to it", () => {
    const tree = followTree(
      "chat:me",
      (node) => threads.get(node),
      (node) => leads.get(node),
    );
    expect(tree.map((n) => n.node)).toEqual(["bot:lead"]);
    const lead = tree[0];
    expect(lead?.children.map((n) => n.node).sort()).toEqual(["bot:infra", "bot:tech"]);
    const techNode = lead?.children.find((n) => n.node === "bot:tech");
    expect(techNode?.children.map((n) => n.node)).toEqual(["device:fa-1"]);
    expect(flattenFollow(tree)).toHaveLength(4);
  });

  test("an agent nobody else wrote to stays at the top", () => {
    const tree = followTree(
      "chat:me",
      (node) => (node === "chat:me" ? threads.get(node) : undefined),
      () => undefined,
    );
    expect(tree.map((n) => n.node).sort()).toEqual(["bot:lead", "bot:tech"]);
  });

  test("two agents writing to each other do not loop", () => {
    const a = { kind: "chat", id: "a", title: "A" } as const;
    const b = { kind: "chat", id: "b", title: "B" } as const;
    const loops = new Map([
      ["chat:me", contactsOf([message(1, "out", a, "hi"), message(2, "out", b, "hi")])],
      ["chat:a", contactsOf([message(3, "out", b, "ping")])],
      ["chat:b", contactsOf([message(4, "out", a, "pong")])],
    ]);
    const tree = followTree(
      "chat:me",
      (node) => loops.get(node),
      () => undefined,
    );
    expect(
      flattenFollow(tree)
        .map((n) => n.node)
        .sort(),
    ).toEqual(["chat:a", "chat:b"]);
    expect(tree).toHaveLength(1);
  });

  test("stops at the limits", () => {
    const tree = followTree(
      "chat:me",
      (node) => threads.get(node),
      (node) => leads.get(node),
      { maxDepth: 1 },
    );
    expect(
      flattenFollow(tree)
        .map((n) => n.node)
        .sort(),
    ).toEqual(["bot:lead", "bot:tech"]);
  });
});

describe("latestSteps", () => {
  test("lists calls with their outcome, oldest first, and leaves the sends to messages", () => {
    const items: TimelineItem[] = [
      { key: "u", at: at(1), role: "user", text: "Check box 1" },
      item(2, { kind: "tool_call", callId: "c1", name: "device_status", input: { device: "fa-1" } }),
      item(2, { kind: "tool_result", callId: "c1", ok: true, output: "online" }),
      item(3, { kind: "tool_call", callId: "c2", name: "agent_send", input: { to: "@lead" } }),
      message(3, "out", lead, "Box 1 is online"),
      { key: "a", at: at(4), role: "assistant", text: "Box 1 is online." },
    ];
    const steps = latestSteps(items);
    expect(steps.map((s) => [s.kind, s.label, s.ok])).toEqual([
      ["told", undefined, undefined],
      ["tool", "device_status", true],
      ["message", "→ Lead", undefined],
      ["answer", undefined, undefined],
    ]);
    expect(latestSteps(items, 2).map((s) => s.kind)).toEqual(["message", "answer"]);
  });
});

describe("latestSteps leaves out", () => {
  test("the delivery of a message the ← line already shows, and reads a plan's steps", () => {
    const items: TimelineItem[] = [
      item(1, { kind: "wake", trigger: "agent", text: "[Message from Lead (bot:lead)] Check box 1" }),
      { key: "d", at: at(1), role: "user", text: "[Message] [Message from Lead (bot:lead)]\n\nCheck box 1" },
      { key: "e", at: at(1), role: "user", text: "[Message from Lead (bot:lead)]\n\nCheck box 1" },
      item(2, {
        kind: "tool_call",
        callId: "t0",
        name: "todo",
        input: { mark: [{ item: 1, status: "done" }] },
      }),
      message(1, "in", lead, "Check box 1"),
      item(2, {
        kind: "tool_call",
        callId: "t1",
        name: "todo",
        input: { items: [{ text: "Ask tech" }, { text: "Report" }] },
      }),
    ];
    const steps = latestSteps(items);
    expect(steps.map((s) => s.kind)).toEqual(["tool", "message", "tool"]);
    expect(steps[2]?.text).toBe("Ask tech · Report");
  });
});

const sent = (
  minute: number,
  direction: "out" | "in",
  peer: { kind: "chat" | "run" | "device" | "bot"; id: string; title: string },
  id: string,
  text: string,
  wait = false,
) =>
  item(minute, {
    kind: "agent_message",
    messageId: id,
    direction,
    peer,
    text,
    hop: 1,
    ...(wait ? { wait } : {}),
  });

describe("exchangeWith", () => {
  const other = { kind: "chat", id: "other", title: "Hello, I am your other chat about the test" } as const;

  test("lists one agent's messages in order and tells an answered send from one still awaited", () => {
    const items: TimelineItem[] = [
      item(1, { kind: "tool_call", callId: "s1", name: "agent_send", input: { to: "chat:other" } }),
      sent(1, "out", other, "x1", "Write today's date", true),
      sent(1, "out", lead, "x2", "Not this one"),
      sent(2, "in", other, "x1:reply", "Got it, today is 10 December 2026."),
      item(2, { kind: "tool_result", callId: "s1", ok: true, output: "Got it" }),
      item(3, { kind: "tool_call", callId: "s2", name: "agent_send", input: { to: "chat:other" } }),
      sent(3, "out", other, "x3", "And tomorrow?", true),
    ];
    const messages = exchangeWith(items, "chat:other");
    expect(messages.map((m) => [m.messageId, m.direction, m.reply, m.answer])).toEqual([
      ["x1", "out", false, "answered"],
      ["x1", "in", true, undefined],
      ["x3", "out", false, "waiting"],
    ]);
    expect(messages[1]?.text).toBe("Got it, today is 10 December 2026.");
  });

  test("a send whose call ended without an answer says none came", () => {
    const items: TimelineItem[] = [
      item(1, { kind: "tool_call", callId: "s1", name: "agent_send", input: {} }),
      sent(1, "out", other, "x1", "Are you there?", true),
      item(4, { kind: "tool_result", callId: "s1", ok: false, output: "The turn was stopped" }),
    ];
    expect(exchangeWith(items, "chat:other")[0]?.answer).toBe("none");
  });

  test("a message the agent sent here that waits is awaited until this conversation answers", () => {
    const asked = [sent(1, "in", other, "y1", "What is the date?", true)];
    expect(exchangeWith(asked, "chat:other")[0]?.answer).toBe("waiting");
    const answered = [...asked, sent(2, "out", other, "y1:reply", "10 December")];
    expect(exchangeWith(answered, "chat:other")[0]?.answer).toBe("answered");
  });
});

describe("workOn", () => {
  test("the steps between a message's arrival and its answer, without the answer the reply carries", () => {
    const items: TimelineItem[] = [
      { key: "before", at: at(0), role: "user", text: "Earlier work" },
      sent(1, "in", me, "x1", "Write today's date", true),
      {
        key: "deliver",
        at: at(1),
        role: "user",
        text: "[Message from My chat (chat:me)]\n\nWrite today's date",
      },
      item(2, { kind: "thinking", text: "The user wants the date" }),
      item(2, { kind: "tool_call", callId: "c1", name: "Bash", input: { command: "date" } }),
      item(2, { kind: "tool_result", callId: "c1", ok: true, output: "Thu Dec 10" }),
      item(2, { kind: "approval", approvalId: "a1", tool: "shell", summary: "echo hi", input: {} }),
      item(2, { kind: "approval_resolved", approvalId: "a1", allowed: true }),
      { key: "answer", at: at(3), role: "assistant", text: "Got it, today is 10 December 2026." },
      sent(3, "out", me, "x1:reply", "Got it, today is 10 December 2026."),
      { key: "after", at: at(5), role: "user", text: "Something else" },
    ];
    const work = workOn(items, "x1");
    expect(work?.ended).toBe(true);
    expect(work?.steps.map((s) => [s.kind, s.action, s.ok])).toEqual([
      ["thinking", undefined, undefined],
      ["tool", "shell", true],
      ["approval", undefined, true],
    ]);
  });

  test("a message still being worked on is not ended, and long work keeps its last steps", () => {
    const calls = Array.from({ length: 5 }, (_, n) =>
      item(2, { kind: "tool_call", callId: `c${n}`, name: "read_file", input: { path: `f${n}` } }),
    );
    const items: TimelineItem[] = [sent(1, "in", me, "x1", "Read them"), ...calls];
    const work = workOn(items, "x1", 3);
    expect(work?.ended).toBe(false);
    expect(work?.hidden).toBe(2);
    expect(work?.steps.map((s) => s.text)).toEqual(["f2", "f3", "f4"]);
    expect(workOn(items, "missing")).toBeUndefined();
  });
});

describe("toolAction and shortTitle", () => {
  test("names a tool by what it does", () => {
    expect(
      [
        "Bash",
        "mcp__fs__read_file",
        "device_status",
        "cad_execute",
        "agent_list",
        "todo",
        "web_search",
        "x",
      ].map(toolAction),
    ).toEqual(["shell", "read", "device", "design", "agents", "plan", "web", "other"]);
  });

  test("keeps a short name and shortens a chat named after its first message", () => {
    expect(shortTitle("Lead")).toBe("Lead");
    expect(
      shortTitle("Hello, I am your other chat. Please write today's date and tell me how you are."),
    ).toBe("Hello, I am your other chat.");
    expect(
      shortTitle("Hello, I am the waiting test chat; I wait for messages from the other chat and answer"),
    ).toBe("Hello, I am the waiting test chat");
    const cut = shortTitle("word ".repeat(30), 30);
    expect(cut.length).toBeLessThanOrEqual(30);
    expect(cut.endsWith("word…")).toBe(true);
  });
});
