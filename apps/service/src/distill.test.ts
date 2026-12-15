import { afterEach, expect, test } from "bun:test";
import type { CallRequest, Llm } from "@vidar/llm";
import { scriptedAnswer } from "@vidar/llm/testing";
import { OWNER_USER_ID } from "@vidar/protocol";
import { openDatabase } from "./db.ts";
import { Distiller, type DistillSource, parseCards } from "./distill.ts";
import { Memories } from "./memory.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup(answer: string) {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  const memories = new Memories(db, () => {});
  const requests: CallRequest[] = [];
  const llm = {
    call: (request: CallRequest) => {
      requests.push(request);
      return { result: async () => scriptedAnswer(answer) };
    },
  } as unknown as Llm;
  let lines = ["### User\nKeep big features in a worktree.", `### Assistant\n${"Done. ".repeat(400)}`];
  const source: DistillSource = {
    ref: "chat:c1",
    ownerUserId: OWNER_USER_ID,
    model: "fake/echo-1",
    read: (afterSeq) =>
      lines.map((text, index) => ({ seq: index + 1, text })).filter((entry) => entry.seq > afterSeq),
  };
  const distiller = new Distiller(db, llm, memories, (ref) => (ref === "chat:c1" ? source : undefined), 5);
  return { db, memories, requests, distiller, setLines: (next: string[]) => (lines = next) };
}

test("a quiet chat becomes cards once: distilled, sourced, secrets dropped, an outdated card replaced", async () => {
  const answer = JSON.stringify([
    {
      kind: "preference",
      title: "Worktrees",
      text: "Big features are built in a separate git worktree.",
      tags: ["git"],
    },
    { kind: "fact", title: "Key", text: "The API token: sk-abcdefghijklmnopqrstuvwx" },
    { kind: "log", title: "Session", text: "Set up the worktree rule." },
    { kind: "log", title: "Second log", text: "Never kept." },
    { kind: "nonsense", title: "x", text: "y" },
  ]);
  const { memories, requests, distiller } = setup(answer);
  expect((await distiller.distill("chat:c1")).cards).toBe(2);
  const cards = memories.views(OWNER_USER_ID);
  // Written in the same millisecond, so in either order.
  expect(cards.map((card) => [card.kind, card.source, card.distilled]).sort()).toEqual([
    ["log", "chat:c1", true],
    ["preference", "chat:c1", true],
  ]);
  expect(requests[0]?.model).toBe("fake/echo-1");
  // Nothing new since: no second call.
  expect((await distiller.distill("chat:c1")).cards).toBe(0);
  expect(requests).toHaveLength(1);
});

test("going idle schedules a distillation; going busy cancels it", async () => {
  const { requests, distiller } = setup("[]");
  distiller.status("chat:c1", "idle");
  distiller.status("chat:c1", "working");
  await Bun.sleep(20);
  expect(requests).toHaveLength(0);
  distiller.status("chat:c1", "idle");
  await Bun.sleep(20);
  expect(requests).toHaveLength(1);
});

test("parseCards takes the JSON array out of a chatty answer and refuses anything malformed", () => {
  expect(parseCards('Sure!\n[{"kind":"lesson","title":"t","text":"Run tests first."}]\nDone')).toHaveLength(
    1,
  );
  expect(parseCards("no cards")).toEqual([]);
  expect(parseCards('[{"kind":"lesson","title":"t"}]')).toEqual([]);
});

test("a cut-off answer is not paid for again: the distiller moves past that part", async () => {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  const memories = new Memories(db, () => {});
  const requests: CallRequest[] = [];
  const llm = {
    call: (request: CallRequest) => {
      requests.push(request);
      return { result: async () => ({ ...scriptedAnswer("[{"), stopReason: "length" }) };
    },
  } as unknown as Llm;
  const source: DistillSource = {
    ref: "chat:c1",
    ownerUserId: OWNER_USER_ID,
    model: "fake/echo-1",
    read: (afterSeq) =>
      afterSeq >= 2 ? [] : [{ seq: 2, text: `### User\n${"Plan the board. ".repeat(200)}` }],
  };
  const distiller = new Distiller(db, llm, memories, () => source, 5);
  expect((await distiller.distill("chat:c1")).cards).toBe(0);
  expect((await distiller.distill("chat:c1")).cards).toBe(0);
  expect(requests).toHaveLength(1);
  // Room for the answer and the model's thinking, at low effort.
  expect(requests[0]?.context.outputTokenLimit).toBe(8_000);
  expect(requests[0]?.context.thinking).toBe("low");
});

test("a long stretch is distilled in parts, oldest first, instead of dropping its start", async () => {
  const { requests, distiller, setLines } = setup("[]");
  const part = (n: number) => `### User\nPart ${n}: ${"word ".repeat(5_000)}`;
  setLines([part(1), part(2), part(3)]);
  await distiller.distill("chat:c1");
  const read = requests.map((request) => String(request.context.messages[0]?.content));
  expect(read).toHaveLength(3);
  expect(read[0]).toContain("Part 1:");
  expect(read[0]).not.toContain("Part 3:");
  expect(read[1]).toContain("Part 2:");
  expect(read[2]).toContain("Part 3:");
});
