import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLspTool, type LanguageServer, LspPool, parseTarget } from "./lsp.ts";
import { LspClient, LspError, pathToUri } from "./lsp-client.ts";
import { ToolError } from "./paths.ts";
import type { ToolArgs } from "./tools.ts";

const FAKE_SERVER = join(import.meta.dir, "fixtures", "fake-lsp.ts");
const TOY: LanguageServer = {
  language: "Toy",
  extensions: { ".toy": "toy" },
  commands: [[process.execPath, FAKE_SERVER]],
  install: "it ships with the tests",
};
const TOY_SOURCE = "def greet\ndef unused\nuse greet\ngreet oops\n";

let root: string;
const pool = new LspPool();
const lsp = createLspTool({ servers: [TOY], pool });
const never = new AbortController().signal;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "cockpit-lsp-")));
  await writeFile(join(root, "main.toy"), TOY_SOURCE);
  await writeFile(join(root, "notes.xyz"), "nothing to see");
});

afterAll(async () => {
  await pool.close();
  await rm(root, { recursive: true, force: true });
});

async function run(args: ToolArgs) {
  const prepared = await lsp.prepare(args, { root, signal: never, beforeWrite: async () => {} });
  return prepared.run();
}

test("parseTarget splits line and column off a path, drive letters included", () => {
  expect(parseTarget("src/a.ts:12:5")).toEqual({ path: "src/a.ts", line: 12, column: 5 });
  expect(parseTarget("src/a.ts:12")).toEqual({ path: "src/a.ts", line: 12, column: undefined });
  expect(parseTarget("C:/x/a.ts:3:4")).toEqual({ path: "C:/x/a.ts", line: 3, column: 4 });
  expect(parseTarget("C:/x/a.ts")).toEqual({ path: "C:/x/a.ts", line: undefined, column: undefined });
});

describe("LspClient", () => {
  test("initializes, answers the server's requests, finds a definition and waits for real diagnostics", async () => {
    const client = await LspClient.start({ command: [process.execPath, FAKE_SERVER], root });
    try {
      expect(client.capabilities.definitionProvider).toBe(true);
      const path = join(root, "main.toy");
      const uri = await client.sync(path, "toy");
      expect(uri).toBe(pathToUri(path));

      const definition = await client.request("textDocument/definition", {
        textDocument: { uri },
        position: { line: 2, character: 5 },
      });
      expect(definition).toEqual([
        { uri, range: { start: { line: 0, character: 4 }, end: { line: 0, character: 9 } } },
      ]);

      // The fake pushes an empty list first and the real one 100 ms later.
      const first = await client.diagnosticsFor(uri, 5000, never);
      expect(first?.map((item) => [item.range.start.line, item.message])).toEqual([[3, "oops found"]]);

      const hover = (await client.request("textDocument/hover", {
        textDocument: { uri },
        position: { line: 0, character: 5 },
      })) as { contents: { value: string } };
      expect(hover.contents.value).toBe("**greet**: a toy symbol (configuration answered)");
    } finally {
      await client.shutdown();
    }
    expect(client.alive).toBe(false);
  });

  test("a crashing server rejects what is pending", async () => {
    const client = await LspClient.start({ command: [process.execPath, FAKE_SERVER], root });
    await expect(client.request("toy/crash", null)).rejects.toBeInstanceOf(LspError);
    expect(await client.exited).toBe(3);
    await expect(client.request("textDocument/hover", {})).rejects.toThrow(/not running/);
  });
});

describe("lsp tool", () => {
  test("definition from path:line:column", async () => {
    expect(await run({ action: "definition", path: "main.toy:3:5" })).toEqual({
      ok: true,
      output: "main.toy:1:5: def greet",
    });
  });

  test("references by symbol name, resolved through document symbols", async () => {
    expect((await run({ action: "references", path: "main.toy", symbol: "greet" })).output).toBe(
      "main.toy:1:5: def greet\nmain.toy:3:5: use greet\nmain.toy:4:1: greet oops",
    );
  });

  test("a symbol on a given line, hover and the outline", async () => {
    expect((await run({ action: "hover", path: "main.toy:3", symbol: "greet" })).output).toBe(
      "**greet**: a toy symbol (configuration answered)",
    );
    expect((await run({ action: "symbols", path: "main.toy" })).output).toBe(
      "function greet  toy  (line 1)\nfunction unused  toy  (line 2)",
    );
  });

  test("diagnostics follow the file on disk", async () => {
    expect((await run({ action: "diagnostics", path: "main.toy" })).output).toBe(
      "main.toy:4:7 error [toy T1]: oops found",
    );
    await writeFile(join(root, "main.toy"), "def greet\nuse greet\n");
    expect((await run({ action: "diagnostics", path: "main.toy" })).output).toBe(
      "No problems reported in main.toy.",
    );
    await writeFile(join(root, "main.toy"), TOY_SOURCE);
  });

  test("clear errors before anything starts", async () => {
    const prepare = (tool: typeof lsp, args: ToolArgs) =>
      tool.prepare(args, { root, confined: true, signal: never, beforeWrite: async () => {} });
    await expect(prepare(lsp, { action: "definition", path: "main.toy" })).rejects.toThrow(
      /needs a position/,
    );
    await expect(prepare(lsp, { action: "symbols", path: "notes.xyz" })).rejects.toThrow(/Supported: \.toy/);
    await expect(prepare(lsp, { action: "symbols", path: "../outside.toy" })).rejects.toBeInstanceOf(
      ToolError,
    );
    const missing = createLspTool({
      servers: [{ ...TOY, commands: [["cockpit-no-such-language-server"]] }],
      pool,
    });
    await expect(prepare(missing, { action: "symbols", path: "main.toy" })).rejects.toThrow(
      /No Toy language server is installed.*it ships with the tests/,
    );
    await expect(run({ action: "hover", path: "main.toy", symbol: "nowhere" })).rejects.toThrow(
      /"nowhere" is not in main\.toy\. Symbols there: greet, unused/,
    );
  });
});

test("the pool reuses a server and ends it when idle", async () => {
  const quick = new LspPool(1);
  const command = [process.execPath, FAKE_SERVER];
  const first = await quick.with(TOY, command, root, async (client) => {
    const again = await quick.with(TOY, command, root, async (inner) => inner);
    expect(again).toBe(client);
    return client;
  });
  await first.exited;
  const second = await quick.with(TOY, command, root, async (client) => client);
  expect(second).not.toBe(first);
  await quick.close();
});

const typescriptServer = Bun.which("typescript-language-server");

test.skipIf(typescriptServer === null)(
  "finds a definition across files with the real typescript-language-server",
  async () => {
    const project = await realpath(await mkdtemp(join(tmpdir(), "cockpit-lsp-ts-")));
    const tsPool = new LspPool();
    try {
      await writeFile(join(project, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }));
      await writeFile(
        join(project, "greet.ts"),
        "export function greet(name: string): string {\n  return name;\n}\n",
      );
      await writeFile(
        join(project, "main.ts"),
        'import { greet } from "./greet";\nconst n: number = greet("x");\n',
      );
      const tool = createLspTool({ pool: tsPool });
      const call = async (args: ToolArgs) =>
        (await tool.prepare(args, { root: project, signal: never, beforeWrite: async () => {} })).run();
      expect((await call({ action: "definition", path: "main.ts:2:19" })).output).toMatch(
        /^greet\.ts:1:17: /,
      );
      expect((await call({ action: "diagnostics", path: "main.ts" })).output).toContain("error");
    } finally {
      await tsPool.close();
      await rm(project, { recursive: true, force: true });
    }
  },
  60_000,
);
