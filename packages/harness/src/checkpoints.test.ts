import { describe, expect, test } from "bun:test";
import { lineCounts } from "./checkpoints.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("lineCounts", () => {
  test("counts only the lines that changed, not the ones around them", () => {
    const before = bytes("a\nb\nc\nd\ne\n");
    const after = bytes("a\nB\nc\nd\nx\ny\ne\n");
    expect(lineCounts(before, after)).toEqual({ added: 3, removed: 1 });
  });

  test("a line kept in the middle of a changed region is not counted", () => {
    expect(lineCounts(bytes("one\nkeep\ntwo\n"), bytes("uno\nkeep\ndos\ntres\n"))).toEqual({
      added: 3,
      removed: 2,
    });
  });

  test("new and deleted files count every line; CRLF and a missing last newline don't add lines", () => {
    expect(lineCounts(new Uint8Array(), bytes("a\r\nb\r\nc"))).toEqual({ added: 3, removed: 0 });
    expect(lineCounts(bytes("a\nb\n"), new Uint8Array())).toEqual({ added: 0, removed: 2 });
    expect(lineCounts(bytes("a\nb\n"), bytes("a\r\nb"))).toEqual({ added: 0, removed: 0 });
  });

  test("binary content has no line counts", () => {
    expect(lineCounts(new Uint8Array([1, 0, 2]), bytes("text\n"))).toBeUndefined();
  });
});
