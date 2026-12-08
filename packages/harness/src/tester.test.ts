import { expect, test } from "bun:test";
import type { UiCall } from "@vidar/protocol";
import { type FindingInput, type FindingPictureData, type TesterAccess, testerTools } from "./tester.ts";
import type { HarnessTool, ToolContext } from "./tools.ts";
import type { UiAccess } from "./ui.ts";

const context: ToolContext = {
  root: "/project",
  signal: new AbortController().signal,
  beforeWrite: async () => {},
};

function setup(picture = true) {
  const calls: UiCall[] = [];
  const filed: { input: FindingInput; pictures: FindingPictureData[] }[] = [];
  const ui: UiAccess = {
    holds: () => true,
    call: async (call) => {
      calls.push(call);
      return call.op === "screenshot" && picture ? { image: "data:image/png;base64,QUJD" } : {};
    },
    pins: async () => "",
    resolve: async () => [],
    flows: { list: async () => "", run: async () => ({ ok: true, text: "" }), save: async () => {} },
  };
  const access: TesterAccess = {
    env: async (op) => `env ${op}`,
    file: async (input, pictures) => {
      filed.push({ input, pictures });
      return "Filed f-1";
    },
    list: async (state) => `list ${state ?? "all"}`,
    verify: async (id, fixed, note, pictures) => `${id} ${fixed} ${note} ${pictures.length}`,
  };
  const tools = new Map(testerTools(access, ui).map((tool) => [tool.definition.name, tool]));
  const prepare = (name: string, args: Record<string, unknown>) =>
    (tools.get(name) as HarnessTool).prepare(args, context);
  return { calls, filed, prepare };
}

test("filing pictures the page at each width, then puts the width back", async () => {
  const { calls, filed, prepare } = setup();
  const prepared = await prepare("finding", {
    op: "file",
    title: " Dialog too wide ",
    what: "420 px at 375",
    expected: "fits",
    kind: "nonsense",
    page: "http://localhost:41002/",
    widths: [375, 9000, 375],
    selector: " .dialog ",
  });
  expect(prepared.tier).toBe("write");
  expect(await prepared.run()).toEqual({ ok: true, output: "Filed f-1" });
  expect(filed[0]?.input).toEqual({
    title: "Dialog too wide",
    what: "420 px at 375",
    expected: "fits",
    kind: "other",
    place: "test",
    page: "http://localhost:41002/",
    widths: [375, 2560],
    selector: ".dialog",
  });
  expect(filed[0]?.pictures).toEqual([
    { width: 375, mimeType: "image/png", data: "QUJD" },
    { width: 2560, mimeType: "image/png", data: "QUJD" },
  ]);
  expect(calls.map((c) => (c.op === "viewport" ? `viewport ${c.width ?? "back"}` : c.op))).toEqual([
    "viewport 375",
    "screenshot",
    "viewport 2560",
    "screenshot",
    "viewport back",
  ]);
});

test("without a picture nothing is filed, and the width still goes back", async () => {
  const { calls, filed, prepare } = setup(false);
  const prepared = await prepare("finding", { op: "file", title: "t", what: "w", expected: "e", page: "/" });
  await expect(prepared.run()).rejects.toThrow("No picture came back from the preview.");
  expect(filed).toHaveLength(0);
  expect(calls.at(-1)).toEqual({ op: "viewport" });
});

test("filing asks for its words; verify asks whether it is fixed and pictures the default widths", async () => {
  const { prepare } = setup();
  await expect(prepare("finding", { op: "file", title: "t", what: "w", page: "/" })).rejects.toThrow(
    "Give expected.",
  );
  await expect(prepare("finding", { op: "verify", id: "f-1", note: "n" })).rejects.toThrow("Give fixed");
  const verify = await prepare("finding", { op: "verify", id: "f-1", fixed: true, note: "fits now" });
  expect(await verify.run()).toEqual({ ok: true, output: "f-1 true fits now 2" });
  expect((await (await prepare("finding", { op: "list", state: "fixed" })).run()).output).toBe("list fixed");
});

test("the test Vidar's start and stop run programs; status and look only read", async () => {
  const { prepare } = setup();
  expect((await prepare("tester_env", { op: "start" })).tier).toBe("exec");
  expect((await prepare("tester_env", { op: "update" })).tier).toBe("exec");
  const look = await prepare("tester_env", { op: "look" });
  expect(look.tier).toBe("read");
  expect(await look.run()).toEqual({ ok: true, output: "env look" });
});
