import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER_USER_ID } from "@cockpit/protocol";
import { fileNameOf, HeadlessCad, type McpConnection, McpProcess, type McpResult } from "./cad-headless.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { Designs } from "./designs.ts";
import type { Actor } from "./team.ts";

let dir: string;
let db: ServiceDatabase;
let designs: Designs;
const owner: Actor = { userId: OWNER_USER_ID, role: "owner", local: true };
const text = (value: unknown): McpResult => ({
  isError: false,
  content: [{ type: "text", text: JSON.stringify(value) }],
});

/** A headless SolidCraft that keeps a design as a list of features and answers like the real one. */
function fakeSolidCraft() {
  const started: { args: string[]; cwd: string }[] = [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let features: string[] = [];
  const connect = async (args: string[], cwd: string): Promise<McpConnection> => {
    started.push({ args, cwd });
    const input = args[args.indexOf("--in") + 1];
    if (args.includes("--in") && input) features = JSON.parse(readFileSync(input, "utf8")).features;
    return {
      async call(name, args) {
        calls.push({ name, args });
        switch (name) {
          case "execute":
            if (args.command === "solid.nothing")
              return { isError: true, content: [{ type: "text", text: "unknown command" }] };
            features.push(String(args.command));
            return text({ feature: features.length });
          case "batch":
            for (const step of args.commands as { command: string }[]) features.push(step.command);
            return text({ completed: (args.commands as unknown[]).length });
          case "save":
            writeFileSync(String(args.path), JSON.stringify({ format: "solidcraft/75", features }));
            return text({ path: args.path });
          case "open":
            features = JSON.parse(readFileSync(String(args.path), "utf8")).features ?? [];
            return text({ errors: 0 });
          case "inspect_design":
            return text({ units: "mm", bodies: [{ name: "Body1", volume_mm3: 6000 }], timeline: [] });
          case "export":
            writeFileSync(String(args.path), `ISO-10303-21; ${features.join(",")}`);
            return text({ path: args.path, format: args.format });
          case "screenshot":
            return {
              isError: false,
              content: [
                { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
                { type: "text", text: JSON.stringify({ width: 960, height: 600 }) },
              ],
            };
          default:
            return text({});
        }
      },
      close() {},
    };
  };
  return { connect, started, calls, features: () => features };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-headless-"));
  db = openDatabase(":memory:");
  designs = new Designs(
    db.designs,
    () => "Emir",
    () => {},
  );
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const headlessWith = (fake: ReturnType<typeof fakeSolidCraft>) =>
  new HeadlessCad({
    dir: join(dir, "sessions"),
    designs,
    cli: async () => "solidcraft-cli",
    connect: fake.connect,
  });

test("without a window the agent's calls run in a headless session and its saves are revisions", async () => {
  const fake = fakeSolidCraft();
  const headless = headlessWith(fake);
  const id = designs.create(owner, { name: "Lid" });
  expect(
    await headless.call(owner, id, { op: "execute", command: "solid.box", params: { length: 30 } }),
  ).toEqual({
    feature: 1,
  });
  expect(headless.active(id)).toBe(true);
  // An empty design starts with nothing to open; the session may write only its own folder.
  expect(fake.started[0]?.args.slice(0, 3)).toEqual(["mcp", "--headless", "--allow-path"]);
  expect(fake.started[0]?.args).not.toContain("--in");
  await headless.call(owner, id, {
    op: "request",
    method: "engine.batch",
    params: { commands: [{ command: "solid.fillet" }], rollback: true },
  });
  expect(await headless.call(owner, id, { op: "save", summary: "Lid body" })).toEqual({
    saved: true,
    revision: 1,
  });
  const saved = designs.read(owner, id);
  expect(JSON.parse(saved.text ?? "")).toEqual({
    format: "solidcraft/75",
    features: ["solid.box", "solid.fillet"],
  });
  expect(saved.revisions[0]).toMatchObject({ source: "agent", summary: "Lid body" });
  expect(saved.facts?.bodies).toEqual([{ name: "Body1", volumeMm3: 6000 }]);
  // Nothing changed: no new revision.
  expect(await headless.call(owner, id, { op: "save", summary: "again" })).toEqual({
    saved: false,
    revision: 1,
  });

  await expect(headless.call(owner, id, { op: "execute", command: "solid.nothing" })).rejects.toThrow(
    "unknown command",
  );
  await expect(headless.call(owner, id, { op: "request", method: "ui.agent_cursor" })).rejects.toThrow(
    "needs the CAD pane open in a window",
  );
  // A picture takes the view asked for before it.
  await headless.call(owner, id, { op: "request", method: "ui.view", params: { view: "top" } });
  expect(await headless.call(owner, id, { op: "capture" })).toEqual({
    dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    width: 960,
    height: 600,
  });
  expect(fake.calls.at(-1)).toEqual({ name: "screenshot", args: { view: "top" } });
  await headless.close(id);
  expect(headless.active(id)).toBe(false);
});

test("a session opens the design's latest revision, and follows one saved elsewhere", async () => {
  const fake = fakeSolidCraft();
  const headless = headlessWith(fake);
  const id = designs.create(owner, { name: "Case" });
  designs.save(owner, {
    designId: id,
    baseRevision: 0,
    text: JSON.stringify({ features: ["a"] }),
    source: "user",
  });
  await headless.call(owner, id, { op: "execute", command: "b" });
  expect(fake.started[0]?.args).toContain("--in");
  expect(fake.features()).toEqual(["a", "b"]);
  // A hand edit in a window that closed since: the session opens it before the next call.
  designs.save(owner, {
    designId: id,
    baseRevision: 1,
    text: JSON.stringify({ features: ["x"] }),
    source: "agent",
  });
  await headless.call(owner, id, { op: "execute", command: "y" });
  expect(fake.features()).toEqual(["x", "y"]);
  expect(await headless.call(owner, id, { op: "save" })).toEqual({ saved: true, revision: 3 });
  await headless.stop();
});

test("a design is exported as a file, and a file comes in as a new design", async () => {
  const fake = fakeSolidCraft();
  const headless = headlessWith(fake);
  const id = designs.create(owner, { name: "Sensör kutusu / v2" });
  await expect(headless.exportTo(owner, id, "step", join(dir, "out", "x.step"))).rejects.toThrow("empty");
  designs.save(owner, {
    designId: id,
    baseRevision: 0,
    text: JSON.stringify({ features: ["box"] }),
    source: "user",
  });
  const step = await headless.exportTo(owner, id, "step", join(dir, "out", "x.step"));
  expect(readFileSync(step, "utf8")).toBe("ISO-10303-21; box");
  const json = await headless.exportTo(owner, id, "json", join(dir, "out", "x.json"));
  expect(JSON.parse(readFileSync(json, "utf8"))).toEqual({ features: ["box"] });
  expect(fileNameOf("Sensör kutusu / v2")).toBe("Sensör kutusu  v2");

  const board = join(dir, "board.json");
  writeFileSync(board, JSON.stringify({ features: ["pcb"] }));
  const imported = await headless.importFile(owner, board, { chatId: "chat-1" });
  const design = designs.read(owner, imported);
  expect(design).toMatchObject({ name: "board", chatId: "chat-1", revision: 1 });
  expect(design.revisions[0]).toMatchObject({ source: "import", summary: "Brought in from board.json" });
  await expect(headless.importFile(owner, join(dir, "missing.step"), {})).rejects.toThrow("There is no file");
  // The import's working folder is gone.
  expect(existsSync(join(dir, "sessions"))).toBe(true);
  await headless.stop();
});

test("the MCP client speaks JSON-RPC over a program's stdin and stdout", async () => {
  const server = join(dir, "server.ts");
  writeFileSync(
    server,
    `const decoder = new TextDecoder();
let buffer = "";
for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk);
  for (let end = buffer.indexOf("\\n"); end >= 0; end = buffer.indexOf("\\n")) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.id === undefined) continue;
    const result = message.method === "initialize"
      ? { serverInfo: { name: "fake" } }
      : { content: [{ type: "text", text: JSON.stringify({ echo: message.params.arguments }) }] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
  }
}
`,
  );
  const mcp = await McpProcess.start([process.execPath, server], dir);
  const result = await mcp.call("execute", { command: "solid.box" });
  expect(result).toEqual({
    isError: false,
    content: [{ type: "text", text: '{"echo":{"command":"solid.box"}}' }],
  });
  mcp.close();
  await expect(mcp.call("execute", {}, 2_000)).rejects.toThrow();
});
