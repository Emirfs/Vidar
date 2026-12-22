import { expect, test } from "bun:test";
import type { ClientRequest, WorkspaceState } from "@vidar/protocol";
import { vidarControl } from "./vidar-control.ts";

const sent: ClientRequest[] = [];
const control = vidarControl({
  self: { kind: "chat", id: "me" },
  state: () =>
    ({
      chats: [{ id: "a" }],
      remote: { pairingCode: "secret" },
      homeDir: "/home",
    }) as unknown as WorkspaceState,
  handle: async (request) => {
    sent.push(request);
    return { answer: { createdId: "r1" }, frames: [{ type: "run_history", events: [] }] };
  },
});

test("each request type is read, change, ask or never", () => {
  expect(control.kindOf({ type: "run_open", runId: "x" }).kind).toBe("read");
  expect(control.kindOf({ type: "schedule_set" }).kind).toBe("change");
  expect(control.kindOf({ type: "run_start" }).kind).toBe("change");
  expect(control.kindOf({ type: "chat_delete", chatId: "other" }).kind).toBe("ask");
  // Agents write to Jira through their jira tools, which log each write with its undo; the setting is the user's.
  for (const type of ["jira_comment", "jira_transition", "jira_move", "jira_set_ask", "jira_undo"])
    expect(control.kindOf({ type }).kind).toBe("never");
  // Assigning a Jira issue stays inside Vidar (never written to Jira): a change like any other.
  for (const type of ["jira_assign", "jira_hand", "jira_unhand"])
    expect(control.kindOf({ type }).kind).toBe("change");
  expect(control.kindOf({ type: "account_add_key" })).toMatchObject({
    kind: "never",
    reason: expect.stringContaining("sign-ins"),
  });
  expect(control.kindOf({ type: "team_invite" }).kind).toBe("never");
  expect(control.kindOf({ type: "chat_answer" }).kind).toBe("never");
  expect(control.kindOf({ type: "no_such_thing" })).toMatchObject({
    kind: "never",
    reason: expect.stringContaining("vidar_catalog"),
  });
});

test("an agent never loosens the plan reminders that hold it to its plan", () => {
  expect(control.kindOf({ type: "plan_reminders_set" })).toMatchObject({
    kind: "never",
    reason: expect.stringContaining("Plan reminders"),
  });
});

test("an agent never approves a plan, its own or another's", () => {
  for (const request of [
    { type: "chat_plan_approve", chatId: "me", approvals: "yolo" },
    { type: "run_plan_approve", runId: "r", approvals: "yolo" },
  ])
    expect(control.kindOf(request as Parameters<typeof control.kindOf>[0]).kind).toBe("never");
});

test("an agent never loosens the gates it has to pass", () => {
  expect(control.kindOf({ type: "gates_set" })).toMatchObject({
    kind: "never",
    reason: expect.stringContaining("Gates"),
  });
});

test("an agent never ends, clears or rewinds its own conversation", () => {
  expect(control.kindOf({ type: "chat_delete", chatId: "me" }).kind).toBe("never");
  expect(control.kindOf({ type: "chat_clear", chatId: "me" }).kind).toBe("never");
  expect(control.kindOf({ type: "chat_rename", chatId: "me" }).kind).toBe("change");
});

test("the catalog leaves out what is never sent and gives a type's fields", () => {
  const all = control.catalog();
  expect(all).toContain("run_start");
  expect(all).not.toContain("account_add_key");
  expect(control.catalog("chat_rename")).toContain('"title"');
  expect(control.catalog("remote_pair")).toContain("user's to change");
});

test("hidden sections stay hidden", () => {
  expect(control.sections().map((s) => s.name)).toEqual(["chats", "homeDir"]);
  expect(control.read("chats")).toEqual([{ id: "a" }]);
  expect(() => control.read("remote")).toThrow("No section");
});

test("requests are checked against the protocol, then sent with what the window would get", async () => {
  expect(control.check({ type: "chat_rename", chatId: "a" })).toContain("title");
  const answer = await control.send(
    { type: "run_start", engine: "vidar", cwd: "/w", prompt: "Fix the build" },
    new AbortController().signal,
    undefined,
  );
  expect(sent.at(-1)).toMatchObject({ type: "run_start", engine: "vidar", cwd: "/w" });
  expect(sent.at(-1)).not.toHaveProperty("controls");
  expect(answer).toContain('"createdId":"r1"');
  expect(answer).toContain("run_history");
});

test("a run or chat an agent starts works in its turn's approval mode, unless the request names one", async () => {
  const signal = new AbortController().signal;
  const start = { type: "run_start", engine: "vidar", cwd: "/w", prompt: "Fix the build" };
  await control.send(start, signal, "yolo");
  expect(sent.at(-1)).toMatchObject({ type: "run_start", controls: { approvals: "yolo" } });
  await control.send({ ...start, engine: "claude" }, signal, "write");
  expect(sent.at(-1)).toMatchObject({ engine: "claude", controls: { approvals: "write" } });
  await control.send({ type: "chat_create", model: "fake/echo-1", text: "Look into it" }, signal, "yolo");
  expect(sent.at(-1)).toMatchObject({ type: "chat_create", controls: { approvals: "yolo" } });
  // Its own choice stays, omp takes no mode from here, and an asking turn hands on nothing.
  await control.send({ ...start, controls: { approvals: "always-ask" } }, signal, "yolo");
  expect(sent.at(-1)).toMatchObject({ controls: { approvals: "always-ask" } });
  await control.send({ ...start, engine: "omp" }, signal, "yolo");
  expect(sent.at(-1)).not.toHaveProperty("controls");
  await control.send(start, signal, "always-ask");
  expect(sent.at(-1)).not.toHaveProperty("controls");
  // A message to a run that exists keeps that run's own mode.
  await control.send({ type: "run_send", runId: "r1", text: "Go on" }, signal, "yolo");
  expect(sent.at(-1)).not.toHaveProperty("controls");
});
