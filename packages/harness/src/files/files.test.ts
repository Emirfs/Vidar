import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { openArchive } from "./archive.ts";
import { applyLineOps } from "./edit.ts";
import { outlineLines } from "./outline.ts";
import { parseReadPath, selectJsonPath } from "./read.ts";
import { lineHash, type Snapshot, snapshotOf } from "./text.ts";
import { isIgnored, parseIgnoreFile } from "./walk.ts";

const snap = (text: string) => snapshotOf(new TextEncoder().encode(text));
const at = (snapshot: Snapshot, line: number) => `${line}#${lineHash(snapshot.lines[line - 1] ?? "")}`;

describe("applyLineOps", () => {
  test("ops address the file as read, whatever their order", () => {
    const file = snap("a\nb\nc\nd\n");
    const result = applyLineOps(
      file,
      file.tag,
      [
        { op: "insert_after", start: at(file, 1), lines: ["a2"] },
        { op: "replace", start: at(file, 3), end: at(file, 4), lines: ["CD"] },
        { op: "insert_before", start: at(file, 3), lines: ["before c"] },
      ],
      "f",
    );
    expect(result.text).toBe("a\na2\nb\nbefore c\nCD\n");
    expect(result.hunks.map((hunk) => [hunk.line, hunk.newLine])).toEqual([
      [2, 2],
      [3, 4],
      [3, 5],
    ]);
  });

  test("accepts anchors with the copied text after the colon", () => {
    const file = snap("x\ny\n");
    const result = applyLineOps(file, file.tag, [{ op: "delete", start: `${at(file, 2)}:y` }], "f");
    expect(result.text).toBe("x\n");
  });

  test("a wrong hash is refused even when the tag matches", () => {
    const file = snap("x\ny\n");
    expect(() => applyLineOps(file, file.tag, [{ op: "delete", start: "2#000" }], "f")).toThrow(
      "These anchors do not match f",
    );
  });

  test("an edit that changes nothing is refused", () => {
    const file = snap("x\n");
    expect(() =>
      applyLineOps(file, file.tag, [{ op: "replace", start: at(file, 1), lines: ["x"] }], "f"),
    ).toThrow("change nothing");
  });
});

describe("ignore rules", () => {
  const rules = [
    ...parseIgnoreFile("# c\n*.log\n!keep.log\n/build\ncache/\ndocs/**/*.tmp\n", ""),
    ...parseIgnoreFile("local.txt\n", "pkg/"),
  ];
  test.each([
    ["a.log", false, true],
    ["deep/b.log", false, true],
    ["deep/keep.log", false, false],
    ["build", true, true],
    ["src/build", true, false],
    ["cache", true, true],
    ["cache", false, false],
    ["x/cache", true, true],
    ["docs/a/b/c.tmp", false, true],
    ["pkg/local.txt", false, true],
    ["local.txt", false, false],
  ])("%s (directory: %p) ignored: %p", (path, directory, ignored) => {
    expect(isIgnored(rules, path, directory)).toBe(ignored);
  });
});

describe("archives", () => {
  test("reads stored and deflated ZIP entries", () => {
    const zip = buildZip([
      ["plain.txt", "stored text\n", false],
      ["dir/packed.txt", "deflated text ".repeat(20), true],
    ]);
    const archive = openArchive(zip);
    expect(archive?.kind).toBe("ZIP");
    expect(archive?.entries.map((entry) => entry.name)).toEqual(["plain.txt", "dir/packed.txt"]);
    expect(new TextDecoder().decode(archive?.read("plain.txt"))).toBe("stored text\n");
    expect(new TextDecoder().decode(archive?.read("dir/packed.txt"))).toBe("deflated text ".repeat(20));
    expect(archive?.read("missing")).toBeUndefined();
  });

  test("ordinary bytes are not an archive", () => {
    expect(openArchive(new TextEncoder().encode("hello"))).toBeUndefined();
  });
});

test("read paths split into file, archive member and range", () => {
  expect(parseReadPath("src/a.ts:10-20")).toEqual({ file: "src/a.ts", from: 10, to: 20 });
  expect(parseReadPath("src/a.ts:10")).toEqual({ file: "src/a.ts", from: 10 });
  expect(parseReadPath("C:/x/a.ts")).toEqual({ file: "C:/x/a.ts" });
  expect(parseReadPath("lib.zip:a/b.txt:3-4")).toEqual({
    file: "lib.zip",
    member: "a/b.txt",
    from: 3,
    to: 4,
  });
});

test("json paths walk keys and indexes", () => {
  const value = { a: { "b.c": [10, { d: "x" }] } };
  expect(selectJsonPath(value, 'a["b.c"][1].d')).toBe("x");
  expect(() => selectJsonPath(value, "a.z")).toThrow('a has no "z". It has: b.c.');
});

test("outline finds top-level declarations and headings", () => {
  expect(
    outlineLines("a.ts", [
      "import x from 'y';",
      "export function f() {",
      "  const inner = 1;",
      "}",
      "class C {}",
    ]),
  ).toEqual([2, 5]);
  expect(outlineLines("a.md", ["# Title", "```", "# not a heading", "```", "## Part"])).toEqual([1, 5]);
});

/** A ZIP with the given entries: [name, text, deflate?]. */
function buildZip(entries: [string, string, boolean][]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text, deflate] of entries) {
    const raw = new TextEncoder().encode(text);
    const data = deflate ? deflateRawSync(raw) : raw;
    const nameBytes = new TextEncoder().encode(name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, deflate ? 8 : 0, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, raw.length, true);
    local.setUint16(26, nameBytes.length, true);
    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x02014b50, true);
    header.setUint16(10, deflate ? 8 : 0, true);
    header.setUint32(20, data.length, true);
    header.setUint32(24, raw.length, true);
    header.setUint16(28, nameBytes.length, true);
    header.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);
    central.push(new Uint8Array(header.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return Buffer.concat([...parts, ...central, new Uint8Array(end.buffer)]);
}
