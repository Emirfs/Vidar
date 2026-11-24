import { expect, test } from "bun:test";
import { type AdfNode, adfToMarkdown, markdownToAdf } from "./adf.ts";

const t = (text: string, ...marks: string[]): AdfNode => ({
  type: "text",
  text,
  ...(marks.length > 0 ? { marks: marks.map((type) => ({ type })) } : {}),
});
const p = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });

test("ADF becomes Markdown: headings, marks, links, mentions, lists, code, quotes, tables", () => {
  const doc: AdfNode = {
    type: "doc",
    version: 1,
    content: [
      { type: "heading", attrs: { level: 2 }, content: [t("Plan")] },
      p(
        t("Ship "),
        t("today", "strong"),
        t(", "),
        t("maybe", "em"),
        t(" with "),
        t("bun test", "code"),
        t(" — see "),
        {
          type: "text",
          text: "the doc",
          marks: [{ type: "link", attrs: { href: "https://example.com/doc" } }],
        },
        t(" "),
        { type: "mention", attrs: { id: "x", text: "@Ayşe" } },
      ),
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [p(t("one"))] },
          {
            type: "listItem",
            content: [
              p(t("two")),
              { type: "bulletList", content: [{ type: "listItem", content: [p(t("two.a"))] }] },
            ],
          },
        ],
      },
      { type: "orderedList", attrs: { order: 3 }, content: [{ type: "listItem", content: [p(t("third"))] }] },
      { type: "codeBlock", attrs: { language: "ts" }, content: [t("const a = 1;")] },
      { type: "blockquote", content: [p(t("quoted"))] },
      { type: "rule" },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [p(t("Key"))] },
              { type: "tableHeader", content: [p(t("Value"))] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [p(t("a|b"))] },
              { type: "tableCell", content: [p(t("1"))] },
            ],
          },
        ],
      },
      { type: "mediaSingle", content: [{ type: "media", attrs: { id: "m" } }] },
    ],
  };
  expect(adfToMarkdown(doc)).toBe(
    [
      "## Plan",
      "Ship **today**, *maybe* with `bun test` — see [the doc](https://example.com/doc) @Ayşe",
      "- one\n- two\n  - two.a",
      "3. third",
      "```ts\nconst a = 1;\n```",
      "> quoted",
      "---",
      "| Key | Value |\n| --- | --- |\n| a\\|b | 1 |",
      "*[attachment]*",
    ].join("\n\n"),
  );
  expect(adfToMarkdown(null)).toBe("");
  expect(adfToMarkdown({ type: "doc", content: [] })).toBe("");
});

test("Markdown becomes ADF that Jira accepts, and reads back the same", () => {
  const markdown = [
    "## Progress",
    "Done: **login** and `auth.ts`, see [PR](https://example.com/pr/1).\nSecond line of the same paragraph.",
    "- parser\n- tests\n  - ADF",
    "1. first\n2. second",
    "```ts\nconst ok = true;\n```",
    "> blocked on review",
    "---",
    "Next: *docs* and ~~old~~ notes.",
  ].join("\n\n");
  const doc = markdownToAdf(markdown);
  expect(doc).toMatchObject({ type: "doc", version: 1 });
  expect(doc.content?.map((node) => node.type)).toEqual([
    "heading",
    "paragraph",
    "bulletList",
    "orderedList",
    "codeBlock",
    "blockquote",
    "rule",
    "paragraph",
  ]);
  expect(doc.content?.[1]?.content).toContainEqual({ type: "hardBreak" });
  expect(doc.content?.[1]?.content).toContainEqual({
    type: "text",
    text: "PR",
    marks: [{ type: "link", attrs: { href: "https://example.com/pr/1" } }],
  });
  expect(doc.content?.[4]).toEqual({
    type: "codeBlock",
    attrs: { language: "ts" },
    content: [{ type: "text", text: "const ok = true;" }],
  });
  // The paragraph's two lines come back as a hard break.
  expect(adfToMarkdown(doc)).toBe(markdown.replace("pr/1).\nSecond", "pr/1).  \nSecond"));
  expect(markdownToAdf("  ")).toEqual({ type: "doc", version: 1, content: [] });
});
