import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { UiCall, UiFlow } from "@cockpit/protocol";
import {
  flowsText,
  outcomeText,
  runFlow,
  stepText,
  UI_FLOWS_MIGRATION,
  UiFlows,
  uiFlowStore,
} from "./ui-flows.ts";

const flow: Pick<UiFlow, "name" | "start" | "steps"> = {
  name: "Open settings",
  start: "http://localhost:5173/",
  steps: [
    { op: "click", selector: "#gear", text: "Settings" },
    { op: "type", selector: "#old-name", field: "Name", text: "Grace", clear: true },
    { op: "press", key: "Enter", selector: "#old-name" },
  ],
};

/** A page that knows only the elements named; records every call. */
function fakePage(known: (call: UiCall) => boolean) {
  const calls: UiCall[] = [];
  return {
    calls,
    call: async (call: UiCall) => {
      calls.push(call);
      if (call.op === "wait") return { found: known({ ...call, op: "click" }) };
      if (!known(call))
        throw new Error(`Nothing on the page matches ${call.selector ?? call.text ?? call.field}.`);
      return {};
    },
  };
}

test("a flow starts from its page loaded anew and plays each step, waiting for its element", async () => {
  const page = fakePage(() => true);
  expect(await runFlow(flow, page.call)).toEqual({ done: 3 });
  expect(page.calls.map((c) => c.op)).toEqual(["navigate", "wait", "click", "wait", "type", "wait", "press"]);
  expect(page.calls[0]).toMatchObject({ url: flow.start, label: "Open settings · 0/3", actor: "flow" });
  expect(page.calls[2]).toMatchObject({ selector: "#gear", label: "Open settings · 1/3", actor: "flow" });
});

test("with nothing open, the start is opened", async () => {
  const calls: string[] = [];
  const outcome = await runFlow({ ...flow, steps: [] }, async (call) => {
    calls.push(call.op);
    if (call.op === "navigate") throw new Error("No page is open; open one with ui_open first.");
    return {};
  });
  expect(outcome).toEqual({ done: 0 });
  expect(calls).toEqual(["navigate", "open"]);
});

test("a step whose selector changed is found by its text or field label", async () => {
  // The page was changed: #old-name is gone, the field is still labelled Name.
  const page = fakePage((call) => call.selector !== "#old-name");
  const outcome = await runFlow(flow, page.call);
  expect(outcome.failed?.index).toBe(2);
  const typed = page.calls.filter((c) => c.op === "type");
  expect(typed.at(-1)).toMatchObject({ field: "Name", text: "Grace" });
  expect(typed.at(-1)?.selector).toBeUndefined();
  // Enter has no text to fall back on: the flow stops there and says where.
  expect(outcomeText(flow, outcome)).toBe(
    'The flow "Open settings" stopped at step 3 of 3 (press Enter in #old-name): Nothing on the page matches #old-name.',
  );
});

test("steps read as one line each", () => {
  expect(flow.steps.map(stepText)).toEqual([
    'click #gear ("Settings")',
    'type "Grace" into #old-name ("Name")',
    "press Enter in #old-name",
  ]);
  expect(stepText({ op: "navigate", url: "/about" })).toBe("go to /about");
  expect(stepText({ op: "scroll", dy: 400 })).toBe("scroll by 400 px");
});

test("flows are kept per conversation, by name, and go with their chat", () => {
  const db = new Database(":memory:");
  db.run("CREATE TABLE chats (id TEXT PRIMARY KEY); CREATE TABLE runs (id TEXT PRIMARY KEY);");
  db.run(UI_FLOWS_MIGRATION);
  db.run("INSERT INTO chats (id) VALUES ('a')");
  const told: string[] = [];
  const flows = new UiFlows(uiFlowStore(db), (conversation, list) =>
    told.push(`${conversation}:${list.length}`),
  );

  const id = flows.save("chat:a", { ...flow, by: "owner" });
  // The same name, in any case, replaces it.
  expect(
    flows.save("chat:a", { ...flow, name: "open SETTINGS", steps: flow.steps.slice(0, 1), by: "agent" }),
  ).toBe(id);
  flows.save("chat:a", { ...flow, name: "Fill the form", by: "owner" });
  flows.save("chat:b", { ...flow, by: "owner" });
  expect(flows.list("chat:a").map((f) => [f.name, f.steps.length, f.by])).toEqual([
    ["Fill the form", 3, "owner"],
    ["open SETTINGS", 1, "agent"],
  ]);
  expect(flows.named("chat:a", "Open Settings")?.id).toBe(id);
  expect(told).toEqual(["chat:a:1", "chat:a:1", "chat:a:2", "chat:b:1"]);
  expect(flowsText(flows.list("chat:a"))).toContain(
    'Flow "open SETTINGS" (recorded by the agent), from http://localhost:5173/:\n   1. click #gear ("Settings")',
  );

  expect(() => flows.get(id, (c) => c === "chat:b")).toThrow("no longer exists");
  flows.delete(id, (c) => c === "chat:a");
  expect(flows.list("chat:a")).toHaveLength(1);

  db.run("DELETE FROM chats WHERE id = 'a'");
  expect(flows.list("chat:a")).toEqual([]);
  expect(flows.list("chat:b")).toHaveLength(1);
});
