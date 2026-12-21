import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type GrepResult, grepProject } from "./files/grep.ts";
import { ToolError } from "./paths.ts";
import { SHELL_SPILL_DIR } from "./shell.ts";
import { COMMAND_SUMMARY_CHARS, type ToolArgs } from "./tools.ts";
import { TOOLS } from "./toolset.ts";

let root: string;
let writes: string[] = [];

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "vidar-tools-")));
  await mkdir(join(root, "src"));
  await mkdir(join(root, "node_modules", "dep"), { recursive: true });
  await mkdir(join(root, "dist"));
  await mkdir(join(root, "logs"));
  await writeFile(join(root, ".gitignore"), "dist/\n*.log\n!keep.log\n");
  await writeFile(join(root, "src", "a.ts"), "export const answer = 42;\n// TODO: tidy\n");
  await writeFile(join(root, "src", "b.md"), "TODO in markdown\n");
  await writeFile(join(root, "src", "calls.ts"), "foo(1);\nbar(2);\nfoo(\n  answer + 1,\n);\n");
  await writeFile(join(root, "dist", "out.ts"), "// TODO: built\n");
  await writeFile(join(root, "logs", "run.log"), "TODO in a log\n");
  await writeFile(join(root, "logs", "keep.log"), "TODO kept\n");
  await writeFile(join(root, "node_modules", "dep", "index.ts"), "// TODO: not ours\n");
  await writeFile(join(root, "long.txt"), Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n"));
  await writeFile(
    join(root, "image.png"),
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0]),
  );
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function tool(name: string) {
  const found = TOOLS.find((candidate) => candidate.definition.name === name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  return found;
}

function context(confined = false) {
  return {
    root,
    confined,
    signal: new AbortController().signal,
    beforeWrite: async (path: string) => {
      writes.push(path);
    },
  };
}

async function run(name: string, args: ToolArgs) {
  return (await tool(name).prepare(args, context())).run();
}

async function summaryOf(name: string, args: ToolArgs) {
  return (await tool(name).prepare(args, context())).summary;
}

function tagOf(output: string): string {
  const tag = /tag ([0-9a-f]{6})/.exec(output)?.[1];
  if (tag === undefined) throw new Error(`no tag in ${output}`);
  return tag;
}

function anchorOf(output: string, text: string): string {
  const line = output.split("\n").find((row) => row.endsWith(`:${text}`));
  const anchor = line && /^\d+#[0-9a-f]{3}/.exec(line)?.[0];
  if (!anchor) throw new Error(`no line "${text}" in ${output}`);
  return anchor;
}

describe("read", () => {
  test("numbers lines with anchors and shows the file's tag", async () => {
    await writeFile(join(root, "note.txt"), "alpha\nbeta\n");
    const { output } = await run("read", { path: "note.txt" });
    const [header, ...rows] = output.split("\n");
    expect(header).toMatch(/^\[note\.txt · 2 lines · tag [0-9a-f]{6}\]$/);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/^1#[0-9a-f]{3}:alpha$/);
    expect(rows[1]).toMatch(/^2#[0-9a-f]{3}:beta$/);
  });

  test("ranges in the path and offset/limit say how to continue", async () => {
    const fromPath = (await run("read", { path: "long.txt:3-4" })).output.split("\n");
    expect(fromPath.slice(1).map((row) => row.replace(/#[0-9a-f]{3}/, ""))).toEqual(["3:line 3", "4:line 4"]);
    const fromArgs = (await run("read", { path: "long.txt", offset: 9 })).output.split("\n");
    expect(fromArgs.slice(1).map((row) => row.replace(/#[0-9a-f]{3}/, ""))).toEqual([
      "9:line 9",
      "10:line 10",
    ]);
    await expect(run("read", { path: "long.txt:11" })).rejects.toThrow("past the end");
    await expect(run("read", { path: "long.txt:5-2" })).rejects.toBeInstanceOf(ToolError);
  });

  test("a large file comes back as a summary with an outline", async () => {
    const source = Array.from({ length: 1500 }, (_, i) =>
      i % 100 === 0 ? `export function f${i}() {` : i % 100 === 99 ? "}" : `  const x${i} = ${i};`,
    ).join("\n");
    await writeFile(join(root, "big.ts"), source);
    const { output } = await run("read", { path: "big.ts" });
    expect(output).toContain("[big.ts · 1500 lines · tag");
    expect(output).toContain("[Large file: showing the first 60 lines");
    expect(output).toContain('"big.ts:61-260"');
    expect(output).toMatch(/^1401#[0-9a-f]{3}:export function f1400\(\) \{$/m);
    expect(output).not.toContain("x1450");
    expect(output.split("\n").length).toBeLessThan(100);
  });

  test("lists a directory", async () => {
    const { output } = await run("read", { path: "src" });
    expect(output).toBe("[src/ · 3 entries; directories end with /]\na.ts\nb.md\ncalls.ts");
  });

  test("selects a JSON key path", async () => {
    await writeFile(join(root, "package.json"), '{"name":"x",\n// comment\n"scripts":{"test":"bun test"}}');
    const { output } = await run("read", { path: "package.json", json_path: "scripts" });
    expect(output).toBe('[package.json → scripts · object with 1 key]\n{\n  "test": "bun test"\n}');
    await expect(run("read", { path: "package.json", json_path: "nope" })).rejects.toThrow('has no "nope"');
  });

  test("refuses binary files with their type and size", async () => {
    await expect(run("read", { path: "image.png" })).rejects.toThrow("binary file (PNG image, 11 bytes)");
  });

  test("lists a tar archive and reads one entry", async () => {
    const archive = new Bun.Archive({ "docs/readme.txt": "inside\nthe tar\n" }, { compress: "gzip" });
    await writeFile(join(root, "bundle.tar.gz"), await archive.bytes());
    const listing = (await run("read", { path: "bundle.tar.gz" })).output;
    expect(listing).toContain("tar archive");
    expect(listing).toContain("docs/readme.txt  (15 bytes)");
    const member = (await run("read", { path: "bundle.tar.gz:docs/readme.txt:2" })).output;
    expect(member).toBe(
      "[bundle.tar.gz:docs/readme.txt · 2 lines · inside an archive, read-only]\n2:the tar",
    );
  });

  test("extracts the text of a PDF", async () => {
    await writeFile(join(root, "doc.pdf"), minimalPdf("Hello from a PDF"));
    const { output } = await run("read", { path: "doc.pdf" });
    expect(output).toContain("PDF, 1 pages");
    expect(output).toContain("Hello from a PDF");
  });
});

describe("edit", () => {
  test("replaces lines by anchor and returns fresh anchors and tag", async () => {
    await writeFile(join(root, "note.txt"), "alpha\nbeta\ngamma\n");
    const read = (await run("read", { path: "note.txt" })).output;
    const args = {
      path: "note.txt",
      tag: tagOf(read),
      ops: [
        { op: "replace", start: anchorOf(read, "beta"), lines: ["BETA", "beta 2"] },
        { op: "insert_before", start: anchorOf(read, "alpha"), lines: ["top"] },
        { op: "delete", start: anchorOf(read, "gamma") },
      ],
    };
    expect(await summaryOf("edit", args)).toBe(
      "note.txt (-2 +3 lines)\n@@ line 1\n+top\n@@ line 2\n-beta\n+BETA\n+beta 2\n@@ line 3\n-gamma",
    );
    writes = [];
    const result = await run("edit", args);
    expect(await readFile(join(root, "note.txt"), "utf8")).toBe("top\nalpha\nBETA\nbeta 2\n");
    expect(writes).toEqual([join(root, "note.txt")]);
    expect(result.output).toContain(`New tag ${tagOf((await run("read", { path: "note.txt" })).output)}`);
    expect(result.output).toMatch(/^3#[0-9a-f]{3}:BETA$/m);
  });

  test("refuses stale anchors and shows the current lines", async () => {
    await writeFile(join(root, "stale.txt"), "one\ntwo\nthree\n");
    const read = (await run("read", { path: "stale.txt" })).output;
    await writeFile(join(root, "stale.txt"), "zero\none\ntwo\nthree\n");
    const error = await run("edit", {
      path: "stale.txt",
      tag: tagOf(read),
      ops: [{ op: "replace", start: anchorOf(read, "two"), lines: ["2"] }],
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ToolError);
    const message = (error as ToolError).message;
    expect(message).toContain("changed since you read it");
    expect(message).toMatch(/line 2 is now 2#[0-9a-f]{3}:one/);
    expect(message).toMatch(/^3#[0-9a-f]{3}:two$/m);
    expect(await readFile(join(root, "stale.txt"), "utf8")).toBe("zero\none\ntwo\nthree\n");
  });

  test("applies when only unrelated lines changed after the read", async () => {
    await writeFile(join(root, "moved.txt"), "one\ntwo\n");
    const read = (await run("read", { path: "moved.txt" })).output;
    await writeFile(join(root, "moved.txt"), "one\ntwo\nthree\n");
    const result = await run("edit", {
      path: "moved.txt",
      tag: tagOf(read),
      ops: [{ op: "replace", start: anchorOf(read, "one"), lines: ["1"] }],
    });
    expect(result.output).toContain("had changed since your read");
    expect(await readFile(join(root, "moved.txt"), "utf8")).toBe("1\ntwo\nthree\n");
  });

  test("keeps CRLF line endings and a missing final newline", async () => {
    await writeFile(join(root, "crlf.txt"), "one\r\ntwo\r\nthree");
    const read = (await run("read", { path: "crlf.txt" })).output;
    await run("edit", {
      path: "crlf.txt",
      tag: tagOf(read),
      ops: [
        { op: "insert_after", start: anchorOf(read, "three"), lines: ["four"] },
        { op: "replace", start: anchorOf(read, "one"), lines: "1\n1b" },
      ],
    });
    expect(await readFile(join(root, "crlf.txt"), "utf8")).toBe("1\r\n1b\r\ntwo\r\nthree\r\nfour");
    await run("edit", { path: "crlf.txt", old_text: "two\nthree", new_text: "2\n3" });
    expect(await readFile(join(root, "crlf.txt"), "utf8")).toBe("1\r\n1b\r\n2\r\n3\r\nfour");
  });

  test("refuses overlapping ops, copied anchors in lines and bad text matches", async () => {
    await writeFile(join(root, "twice.txt"), "same\nsame\nother\n");
    const read = (await run("read", { path: "twice.txt" })).output;
    const tag = tagOf(read);
    const first = anchorOf(read, "other");
    await expect(
      run("edit", {
        path: "twice.txt",
        tag,
        ops: [
          { op: "delete", start: read.split("\n")[1]?.split(":")[0] ?? "", end: first },
          { op: "replace", start: first, lines: ["x"] },
        ],
      }),
    ).rejects.toThrow("overlap");
    await expect(
      run("edit", { path: "twice.txt", tag, ops: [{ op: "replace", start: first, lines: [`${first}:x`] }] }),
    ).rejects.toThrow("without the");
    await expect(run("edit", { path: "twice.txt", old_text: "same", new_text: "x" })).rejects.toThrow(
      "matches 2 places",
    );
    await expect(run("edit", { path: "twice.txt", ops: [{ op: "delete", start: first }] })).rejects.toThrow(
      "tag is missing",
    );
  });
});

describe("write, move and delete", () => {
  test("overwriting keeps CRLF and summarises the change", async () => {
    await writeFile(join(root, "win.txt"), "a\r\nb\r\nc\r\n");
    const args = { path: "win.txt", content: "a\nB\nc\n" };
    expect(await summaryOf("write", args)).toBe("win.txt (overwrite, -1 +1 lines)\n@@ line 2\n-b\n+B");
    await run("write", args);
    expect(await readFile(join(root, "win.txt"), "utf8")).toBe("a\r\nB\r\nc\r\n");
  });

  test("move and delete go through beforeWrite", async () => {
    await writeFile(join(root, "old-name.txt"), "x\n");
    writes = [];
    await run("move", { from: "old-name.txt", to: "moved/new-name.txt" });
    expect(await Bun.file(join(root, "moved", "new-name.txt")).exists()).toBe(true);
    await run("delete", { path: "moved/new-name.txt" });
    expect(await Bun.file(join(root, "moved", "new-name.txt")).exists()).toBe(false);
    expect(writes).toEqual([
      join(root, "old-name.txt"),
      join(root, "moved", "new-name.txt"),
      join(root, "moved", "new-name.txt"),
    ]);
  });
});

describe("search", () => {
  test("grep honours .gitignore, skips node_modules and filters by glob", async () => {
    const { output } = await run("grep", { pattern: "TODO" });
    const hits = output.split("\n").filter((row) => !row.startsWith("["));
    expect(hits.map((row) => row.replace(/#[0-9a-f]{3}/, "").replace(/tag [0-9a-f]{6}/, "tag"))).toEqual([
      "logs/keep.log · tag",
      "1:TODO kept",
      "src/a.ts · tag",
      "2:// TODO: tidy",
      "src/b.md · tag",
      "1:TODO in markdown",
    ]);
    const typed = (await run("grep", { pattern: "todo", glob: "*.ts", ignore_case: true })).output;
    expect(typed).toContain("src/a.ts");
    expect(typed).not.toContain("b.md");
    await expect(run("grep", { pattern: "(" })).rejects.toBeInstanceOf(ToolError);
  });

  test("grep shows context and literal matches with anchors edit accepts", async () => {
    const { output } = await run("grep", { pattern: "answer + 1", literal: true, context: 1, path: "src" });
    expect(output).toMatch(/^3#[0-9a-f]{3}-foo\($/m);
    expect(output).toMatch(/^4#[0-9a-f]{3}: {2}answer \+ 1,$/m);
    const result = await run("edit", {
      path: "src/calls.ts",
      tag: tagOf(output),
      ops: [{ op: "replace", start: anchorOf(output, "  answer + 1,"), lines: ["  answer + 2,"] }],
    });
    expect(result.ok).toBe(true);
    expect(await readFile(join(root, "src", "calls.ts"), "utf8")).toBe(
      "foo(1);\nbar(2);\nfoo(\n  answer + 2,\n);\n",
    );
  });

  test("grep stops at the limit without stray context from the next match", async () => {
    const rows = (await run("grep", { pattern: "TODO", limit: 1, context: 1 })).output.split("\n");
    expect(rows[0]).toBe("[1 match in 1 file]");
    expect(rows.filter((row) => row.includes(" · tag "))).toHaveLength(1);
    expect(rows.at(-1)).toContain("Stopped at 1 matches");
  });

  const rg = process.env.VIDAR_TEST_RG ?? Bun.which("rg");
  test.skipIf(rg === null)("ripgrep and the JavaScript search give the same result", async () => {
    const options = {
      root,
      start: root,
      pattern: "TODO|answer",
      literal: false,
      ignoreCase: false,
      context: 1,
      limit: 100,
      signal: new AbortController().signal,
    };
    const withRg = await grepProject({ ...options, rg });
    const withJs = await grepProject({ ...options, rg: null });
    const shape = (result: GrepResult) => result.files.map((file) => ({ path: file.path, rows: file.rows }));
    expect(shape(withRg)).toEqual(shape(withJs));
  });

  test("glob lists newest first and honours .gitignore", async () => {
    await utimes(join(root, "src", "b.md"), new Date(), new Date(Date.now() + 60_000));
    const { output } = await run("glob", { pattern: "*.{ts,md,log}", path: "." });
    const rows = output.split("\n");
    expect(rows[0]).toMatch(/^\[\d+ files match, newest first\]$/);
    expect(rows[1]).toBe("src/b.md");
    expect(rows).toContain("logs/keep.log");
    expect(rows).not.toContain("logs/run.log");
    expect(rows).not.toContain("dist/out.ts");
    expect(rows.some((row) => row.includes("node_modules"))).toBe(false);
  });

  test("ast_grep matches structure and captures metavariables", async () => {
    await writeFile(join(root, "src", "calls.ts"), "foo(1);\nbar(2);\nfoo(\n  answer + 1,\n);\n");
    const { output } = await run("ast_grep", { pattern: "foo($A)" });
    expect(output.split("\n")[0]).toBe("[2 matches]");
    expect(output).toMatch(/^1#[0-9a-f]{3}:foo\(1\);$/m);
    expect(output).toContain("$A = 1");
    expect(output).toMatch(/^3#[0-9a-f]{3}:foo\( \[match spans lines 3-5\]$/m);
    expect(output).toContain("$A = answer + 1");
    expect(output).not.toContain("bar");
  });
});

describe("paths", () => {
  test("file tools reach files outside the project, shown by their absolute path", async () => {
    const elsewhere = await realpath(await mkdtemp(join(tmpdir(), "vidar-elsewhere-")));
    try {
      await writeFile(join(elsewhere, "far.txt"), "far away\n");
      const read = await run("read", { path: join(elsewhere, "far.txt") });
      expect(read.ok).toBe(true);
      expect(read.output).toContain("far away");
      const written = join(elsewhere, "new.txt");
      expect((await run("write", { path: written, content: "made here\n" })).ok).toBe(true);
      expect(await readFile(written, "utf8")).toBe("made here\n");
      expect(writes).toContain(written);
      const found = await run("glob", { pattern: "*.txt", path: elsewhere });
      expect(found.output).toContain(`${elsewhere.split("\\").join("/")}/far.txt`);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  test("a confined session (a consultation) refuses paths outside the project", async () => {
    const outside = join(root, "..", "elsewhere.txt");
    const calls: [string, ToolArgs][] = [
      ["read", { path: "../elsewhere.txt" }],
      ["read", { path: outside }],
      ["grep", { pattern: "x", path: ".." }],
      ["glob", { pattern: "*", path: ".." }],
      ["ast_grep", { pattern: "x", path: "../x.ts" }],
      ["edit", { path: "../x.txt", old_text: "a", new_text: "b" }],
      ["write", { path: "../x.txt", content: "x" }],
      ["move", { from: "note.txt", to: "../x.txt" }],
      ["delete", { path: "../x.txt" }],
    ];
    for (const [name, args] of calls) {
      await expect(tool(name).prepare(args, context(true)), name).rejects.toThrow("outside the project");
    }
  });
});

test("an approval shows the whole shell command, and says so when a very long one is cut", async () => {
  // A harmless start must not hide what follows it: every line of the command is in the summary.
  const padded = `echo ${"safe ".repeat(60)}\nRemove-Item -Recurse -Force important`;
  // A risky command adds why it asks under it (`command-rules.ts`); the command itself comes first, whole.
  expect(await summaryOf("shell", { command: `  ${padded}\n` })).toStartWith(padded);

  const long = `echo start ${"x".repeat(COMMAND_SUMMARY_CHARS * 2)} end-of-command`;
  const summary = await summaryOf("shell", { command: long });
  expect(summary.startsWith("echo start ")).toBe(true);
  expect(summary.endsWith(" end-of-command")).toBe(true);
  expect(summary).toContain(
    `[${long.length - COMMAND_SUMMARY_CHARS} characters of this command are not shown]`,
  );
});

test("a non-zero exit code is a failed shell result", async () => {
  const result = await run("shell", { command: process.platform === "win32" ? "cmd /c exit 3" : "exit 3" });
  expect(result).toEqual({ ok: false, output: "[Exit code 3]" });
}, 30_000);

test("long shell output names a file with all of it, which even a confined read opens", async () => {
  const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i + 1}`);
  await writeFile(join(root, "big.txt"), `${lines.join("\n")}\n`);
  const command = process.platform === "win32" ? "Get-Content big.txt" : "cat big.txt";
  const result = await run("shell", { command });
  expect(result.ok).toBe(true);
  expect(result.output).toContain("characters omitted");
  const file = /\[Full output: (.+); read it with ranges\]/.exec(result.output)?.[1];
  if (file === undefined) throw new Error(`no full-output file in ${result.output.slice(-300)}`);
  expect((await readFile(file, "utf8")).replace(/\r\n/g, "\n").trimEnd().split("\n")).toEqual(lines);
  const confinedRead = await tool("read").prepare({ path: `${file}:10000-10001` }, context(true));
  expect((await confinedRead.run()).output).toContain("line 10001");

  const outside = join(tmpdir(), `vidar-outside-${crypto.randomUUID()}.txt`);
  await writeFile(outside, "secret");
  try {
    for (const path of [outside, join(SHELL_SPILL_DIR, "..", basename(outside))])
      await expect(tool("read").prepare({ path }, context(true))).rejects.toThrow("outside the project");
  } finally {
    await rm(outside, { force: true });
    await rm(file, { force: true });
  }
}, 60_000);

/** A one-page PDF with one line of text, with a correct cross-reference table. */
function minimalPdf(text: string): Uint8Array {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}
