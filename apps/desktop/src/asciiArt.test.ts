import { expect, test } from "bun:test";
import { decodeTail } from "./asciiArt.ts";

test("only the newest letters decode, and Markdown signs and spaces never change", () => {
  const text = "## Plan\n- one *two*";
  const arrivals = [...text].map((_, i) => (i < 10 ? 0 : 1000));
  const shown = decodeTail(text, arrivals, 1000, 240);
  expect(shown.length).toBe(text.length);
  expect(shown.slice(0, 10)).toBe(text.slice(0, 10));
  for (const [i, char] of [...text].entries()) if (!/[\p{L}\p{N}]/u.test(char)) expect(shown[i]).toBe(char);
  expect(shown).not.toBe(text);
});

test("letters older than the window are themselves", () => {
  const text = "settled text";
  expect(
    decodeTail(
      text,
      [...text].map(() => 0),
      500,
      240,
    ),
  ).toBe(text);
});
