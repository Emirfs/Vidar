import { expect, test } from "bun:test";
import type { UiCall, UiFlowStep } from "@vidar/protocol";
import type { HarnessTool, ToolContext } from "./tools.ts";
import { layoutText, type UiAccess, uiTools } from "./ui.ts";

const context: ToolContext = {
  root: "/project",
  signal: new AbortController().signal,
  beforeWrite: async () => {},
};

/** The ui_* tools over a page that answers as the bridge would, recording every call. */
function setup(answer: (call: UiCall) => unknown) {
  const calls: UiCall[] = [];
  const saved: { name: string; start: string; steps: UiFlowStep[] }[] = [];
  const access: UiAccess = {
    holds: () => true,
    call: async (call) => {
      calls.push(call);
      return answer(call);
    },
    pins: async () => "",
    resolve: async () => [],
    flows: {
      list: async () => "",
      run: async (name) => ({ ok: true, text: `Played ${name}` }),
      save: async (name, start, steps) => {
        saved.push({ name, start, steps });
      },
    },
  };
  const tools = new Map(uiTools(access, () => {}).map((tool) => [tool.definition.name, tool]));
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const tool = tools.get(name) as HarnessTool;
    const prepared = await tool.prepare(args, context);
    return prepared.run();
  };
  return { calls, saved, run };
}

test("ui_responsive tries each width, says what breaks there, and puts the width back", async () => {
  const { calls, run } = setup((call) => {
    if (call.op === "layout")
      return calls.findLast((c) => c.op === "viewport")?.width === 375
        ? {
            url: "http://localhost:5173/",
            width: 375,
            height: 800,
            scrollWidth: 612,
            overflow: [{ selector: "#hero", text: "Welcome", right: 612, width: 600 }],
            cut: [{ selector: "h2.title", text: "A long title", shown: 120, needs: 260 }],
            small: [{ selector: "button.close", text: "Close", size: "16x16" }],
          }
        : {
            url: "http://localhost:5173/",
            width: 1280,
            height: 800,
            scrollWidth: 1280,
            overflow: [],
            cut: [],
            small: [],
          };
    if (call.op === "screenshot")
      return { url: "http://localhost:5173/", image: "data:image/png;base64,AAAA" };
    return {};
  });
  const outcome = await run("ui_responsive", { widths: [375, 1280] });
  expect(calls.map((c) => (c.op === "viewport" ? `viewport ${c.width ?? "back"}` : c.op))).toEqual([
    "viewport 375",
    "layout",
    "screenshot",
    "viewport 1280",
    "layout",
    "screenshot",
    "viewport back",
  ]);
  expect(calls[2]?.maxWidth).toBe(375);
  expect(outcome.images).toHaveLength(2);
  expect(outcome.output).toContain(
    "At 375 px (375×800 viewport):\n- The page scrolls sideways: it is 612 px wide.",
  );
  expect(outcome.output).toContain('  - `#hero` "Welcome" reaches 612 px (600 px wide)');
  expect(outcome.output).toContain('  - `h2.title` "A long title": shows 120 of 260 px');
  expect(outcome.output).toContain('  - `button.close` "Close": 16x16');
  expect(outcome.output).toContain("At 1280 px (1280×800 viewport):\n- Nothing overflows sideways.");
});

test("the width goes back even when a width fails", async () => {
  const { calls, run } = setup((call) => {
    if (call.op === "layout") throw new Error("The page cannot do layout.");
    return {};
  });
  await expect(run("ui_responsive", { widths: [500], pictures: false })).rejects.toThrow("cannot do layout");
  expect(calls.at(-1)).toMatchObject({ op: "viewport" });
  expect(calls.at(-1)?.width).toBeUndefined();
});

test("ui_flows save keeps the agent's own steps since ui_open, named by stable selectors", async () => {
  const { saved, run } = setup((call) => {
    if (call.op === "open") return { url: "http://localhost:5173/" };
    if (call.op === "click") return { target: { selector: "#settings", name: "Settings" } };
    if (call.op === "type") return { target: { selector: 'input[name="email"]', name: "Email" } };
    return { url: "http://localhost:5173/" };
  });
  await expect(run("ui_flows", { action: "save", name: "x" })).rejects.toThrow("No steps to save");
  await run("ui_open", { url: "localhost:5173" });
  // The agent names elements by ref; the flow keeps what the bridge reported they are.
  await run("ui_click", { ref: "e3" });
  await run("ui_type", { ref: "e7", value: "ada@example.com" });
  await run("ui_press", { key: "Escape" });
  const outcome = await run("ui_flows", { action: "save", name: "Fill the email" });
  expect(outcome.output).toBe('Saved the flow "Fill the email": 3 steps from http://localhost:5173/.');
  expect(saved).toEqual([
    {
      name: "Fill the email",
      start: "http://localhost:5173/",
      steps: [
        { op: "click", selector: "#settings", text: "Settings" },
        { op: "type", selector: 'input[name="email"]', text: "ada@example.com", clear: true, field: "Email" },
        { op: "press", key: "Escape" },
      ],
    },
  ]);
  expect((await run("ui_flows", { action: "run", name: "Fill the email" })).output).toBe(
    "Played Fill the email",
  );
});

test("a layout with nothing wrong reads as one line", () => {
  expect(
    layoutText(768, { width: 768, height: 1024, scrollWidth: 768, overflow: [], cut: [], small: [] }),
  ).toBe("At 768 px (768×1024 viewport):\n- Nothing overflows sideways.");
});

test("every whole-page picture reports the width the page was laid out at, for the proof gate", async () => {
  const widths: number[] = [];
  const calls: UiCall[] = [];
  const access: UiAccess = {
    holds: () => true,
    call: async (call) => {
      calls.push(call);
      if (call.op === "screenshot")
        return { url: "http://localhost:5173/", image: "data:image/png;base64,AAAA" };
      if (call.op === "layout") {
        const width = calls.findLast((c) => c.op === "viewport")?.width ?? 1180;
        return {
          url: "http://localhost:5173/",
          width,
          height: 800,
          scrollWidth: width,
          overflow: [],
          cut: [],
          small: [],
        };
      }
      return {};
    },
    pins: async () => "",
    resolve: async () => [],
  };
  const tools = new Map(
    uiTools(
      access,
      () => {},
      (width) => widths.push(width),
    ).map((t) => [t.definition.name, t]),
  );
  const run = async (name: string, args: Record<string, unknown> = {}) =>
    (await (tools.get(name) as HarnessTool).prepare(args, context)).run();
  await run("ui_responsive", { widths: [375, 1280] });
  await run("ui_responsive", { widths: [768], pictures: false });
  calls.length = 0;
  await run("ui_screenshot");
  expect(widths).toEqual([375, 1280, 1180]);
});
