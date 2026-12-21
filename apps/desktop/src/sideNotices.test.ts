import { beforeAll, expect, test } from "bun:test";
import type { ChatSummary, HealthItem, WorkspaceState } from "@vidar/protocol";
import type { Waiting } from "./Home.tsx";
import { setLanguage } from "./i18n.tsx";
import { sideNotices } from "./sideNotices.ts";

beforeAll(() => setLanguage("en"));

const chat = (id: string, title: string): ChatSummary =>
  ({ id, title, model: "anthropic/claude", status: "waiting" }) as unknown as ChatSummary;

const health = (id: string, severity: HealthItem["severity"], title: string): HealthItem => ({
  id,
  kind: "account",
  severity,
  title,
  detail: `${title} detail`,
  at: "2026-12-18T10:00:00.000Z",
});

const workspace = (items: HealthItem[] = []): WorkspaceState =>
  ({
    bots: [],
    devices: { list: [] },
    providers: [],
    accounts: [],
    team: { users: [] },
    health: items,
  }) as unknown as WorkspaceState;

const question = (item: ChatSummary, questionId: string, text: string): Waiting =>
  ({
    kind: "question",
    source: "chat",
    item,
    question: { questionId, question: text },
  }) as unknown as Waiting;

const approval = (item: ChatSummary, approvalId: string, summary: string): Waiting =>
  ({
    kind: "approval",
    source: "chat",
    item,
    approval: { approvalId, tool: "shell", summary },
  }) as unknown as Waiting;

test("nothing waiting and nothing broken is no notice: the summary stays small", () => {
  expect(sideNotices(workspace(), [])).toEqual([]);
  expect(sideNotices(undefined, [])).toEqual([]);
});

test("a question is a notice with the conversation's name and the question's first line", () => {
  const a = chat("a", "Kitchen box");
  expect(sideNotices(workspace(), [question(a, "q1", "Which port?\nCOM3 or COM4")])).toEqual([
    { key: "chat:a", tone: "wait", who: "Kitchen box", what: "Which port?" },
  ]);
});

test("a conversation with several asks is one line, its first ask", () => {
  const a = chat("a", "Release");
  const b = chat("b", "Notes");
  const notices = sideNotices(workspace(), [
    approval(a, "1", "Run: git push"),
    question(a, "2", "Tag it too?"),
    question(b, "3", "Which folder?"),
  ]);
  expect(notices.map((notice) => [notice.who, notice.what])).toEqual([
    ["Release", "Run: git push"],
    ["Notes", "Which folder?"],
  ]);
});

test("the other kinds that wait each get a line", () => {
  const notices = sideNotices(workspace(), [
    { kind: "update", version: "0.14.0" },
    { kind: "stuck", bot: { id: "b1", name: "Reviewer", handle: "reviewer" } },
  ] as unknown as Waiting[]);
  expect(notices).toEqual([
    { key: "update", tone: "wait", who: "Vidar", what: "0.14.0 is ready, restart to install" },
    { key: "stuck:b1", tone: "wait", who: "Reviewer", what: "stopped after errors" },
  ]);
});

test("Health follows what waits, errors before warnings", () => {
  const a = chat("a", "Release");
  const notices = sideNotices(
    workspace([health("w", "warning", "Nightly schedule"), health("e", "error", "Claude account")]),
    [question(a, "1", "Go on?")],
  );
  expect(notices.map((notice) => [notice.tone, notice.who])).toEqual([
    ["wait", "Release"],
    ["error", "Claude account"],
    ["warning", "Nightly schedule"],
  ]);
});
