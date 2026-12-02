import { expect, test } from "bun:test";
import { unzipSync } from "fflate";
import { columnName, writeXlsx } from "./xlsx.ts";

const text = (files: Record<string, Uint8Array>, name: string) => new TextDecoder().decode(files[name]);

test("column names run A..Z, AA..", () => {
  expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"]);
});

test("a workbook has its parts, sheets in order, and cells typed", () => {
  const files = unzipSync(
    writeXlsx([
      {
        name: "Frames",
        rows: [
          ["#", "Hex", "OK"],
          [1, "AA <55> & 2C", true],
          [2, null, false],
        ],
      },
      { name: "Frames", rows: [] },
      { name: "a/b:c*d?[e]", rows: [["x"]] },
    ]),
  );
  for (const part of [
    "[Content_Types].xml",
    "_rels/.rels",
    "xl/workbook.xml",
    "xl/_rels/workbook.xml.rels",
    "xl/styles.xml",
    "xl/worksheets/sheet1.xml",
    "xl/worksheets/sheet2.xml",
    "xl/worksheets/sheet3.xml",
  ])
    expect(files[part]).toBeDefined();
  const workbook = text(files, "xl/workbook.xml");
  expect(workbook).toContain('name="Frames"');
  expect(workbook).toContain('name="Frames 2"');
  expect(workbook).toContain('name="a b c d  e"');
  const sheet = text(files, "xl/worksheets/sheet1.xml");
  expect(sheet).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">#</t></is></c>');
  expect(sheet).toContain('<c r="A2" s="2"><v>1</v></c>');
  expect(sheet).toContain("AA &lt;55&gt; &amp; 2C");
  expect(sheet).toContain('<c r="C2" s="2" t="b"><v>1</v></c>');
  expect(sheet).not.toContain('r="B3"');
  expect(sheet).toContain('state="frozen"');
});

test("control characters are dropped and an empty workbook still opens", () => {
  const files = unzipSync(writeXlsx([{ name: "S", rows: [["a\u0001b"]] }]));
  expect(text(files, "xl/worksheets/sheet1.xml")).toContain(">ab<");
  expect(unzipSync(writeXlsx([]))["xl/worksheets/sheet1.xml"]).toBeDefined();
});
