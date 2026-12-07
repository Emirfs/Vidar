import { expect, test } from "bun:test";
import type { TodoItem } from "@vidar/protocol";
import { createTodo, renderTodo, type TodoGates } from "./todo.ts";
import type { ToolContext } from "./tools.ts";

const context: ToolContext = {
  root: "/project",
  signal: new AbortController().signal,
  beforeWrite: async () => {},
};

/** A plan with the gates as given; `pictured` is the widths the turn took pictures at. */
function plan(gates: Partial<{ checks: boolean; proof: boolean; pictured: number[] }> = {}) {
  const changes: (readonly TodoItem[])[] = [];
  const pictured = gates.pictured ?? [];
  const settings: TodoGates = {
    checks: () => gates.checks ?? true,
    proof: () => gates.proof ?? true,
    pictured: () => pictured,
  };
  const todo = createTodo((items) => changes.push(items), settings);
  const call = async (args: Record<string, unknown>) => (await todo.tool.prepare(args, context)).run();
  return { todo, changes, pictured, call };
}

test("an open step without a check is refused, and nothing changes", async () => {
  const { todo, changes, call } = plan();
  await expect(call({ items: [{ text: "Fix the dialog" }] })).rejects.toThrow(
    'Step 1 ("Fix the dialog") has no check',
  );
  expect(todo.items()).toEqual([]);
  expect(changes).toEqual([]);
  await call({
    items: [{ text: "Fix the dialog", surfaces: ["Desktop", " phone ", "desktop"], check: "a picture" }],
  });
  expect(todo.items()).toEqual([
    { text: "Fix the dialog", status: "pending", surfaces: ["desktop", "phone"], check: "a picture" },
  ]);
});

test("with the checks gate off a step needs no check", async () => {
  const { todo, call } = plan({ checks: false });
  await call({ items: [{ text: "Look around" }] });
  expect(todo.items()).toEqual([{ text: "Look around", status: "pending" }]);
});

test("done needs proof; untried needs a reason", async () => {
  const { todo, call } = plan();
  await call({
    items: [
      { text: "Add the test", check: "bun test x.test.ts" },
      { text: "Docs", check: "read it" },
    ],
  });
  await expect(call({ mark: [{ item: 1, status: "done" }] })).rejects.toThrow("is done without proof");
  await expect(call({ mark: [{ item: 2, status: "untried" }] })).rejects.toThrow("untried without a reason");
  await call({
    mark: [
      { item: 1, status: "done", proof: "bun test: 4 pass, 0 fail" },
      { item: 2, status: "untried", reason: "no window open" },
    ],
  });
  expect(todo.items()).toMatchObject([
    { status: "done", proof: "bun test: 4 pass, 0 fail" },
    { status: "untried", reason: "no window open" },
  ]);
  expect(renderTodo(todo.items())).toBe(
    [
      "1. [x] Add the test — check: bun test x.test.ts — proof: bun test: 4 pass, 0 fail",
      "2. [?] Docs — check: read it — not tried: no window open",
    ].join("\n"),
  );
});

test("a desktop or phone step is done only after a picture at that width", async () => {
  const { todo, pictured, call } = plan();
  await call({ items: [{ text: "Dialog fits", surfaces: ["desktop", "phone"], check: "pictures" }] });
  const done = { mark: [{ item: 1, status: "done", proof: "pictures at 1280 and 375" }] };
  await expect(call(done)).rejects.toThrow(/1024 px or wider[\s\S]*480 px or narrower/);
  pictured.push(1280);
  await expect(call(done)).rejects.toThrow("480 px or narrower");
  pictured.push(375);
  await call(done);
  expect(todo.items()[0]?.status).toBe("done");
});

test("a step proven in an earlier message keeps its proof when the plan is sent again", async () => {
  const { todo, pictured, call } = plan();
  pictured.push(375);
  await call({ items: [{ text: "Phone layout", surfaces: ["phone"], check: "375 px" }] });
  await call({ mark: [{ item: 1, status: "done", proof: "picture at 375" }] });
  // The next message: no pictures yet, the old step comes back as done without its proof.
  pictured.length = 0;
  await call({
    items: [
      { text: "Phone layout", status: "done", surfaces: ["phone"] },
      { text: "Next thing", check: "a test" },
    ],
  });
  expect(todo.items()[0]).toMatchObject({ status: "done", proof: "picture at 375" });
});

test("with the proof gate off done needs nothing", async () => {
  const { todo, call } = plan({ proof: false });
  await call({ items: [{ text: "UI", surfaces: ["phone"], check: "x" }] });
  await call({ mark: [{ item: 1, status: "done" }] });
  expect(todo.items()[0]?.status).toBe("done");
});

test("the user's or the review's version keeps what the steps carry, past every gate", () => {
  const { todo } = plan();
  todo.set([{ text: " Mine ", status: "untried", surfaces: ["phone"], reason: "later" }]);
  expect(todo.items()).toEqual([{ text: "Mine", status: "untried", surfaces: ["phone"], reason: "later" }]);
});
