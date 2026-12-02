import { expect, test } from "bun:test";
import { simpleParser } from "mailparser";
import { composeRaw, htmlToText, replyReferences, replySubject } from "./mail-text.ts";

test("an HTML body reads as plain text", () => {
  const html = `<html><head><style>p{color:red}</style></head><body>
    <p>Hello&nbsp;<b>Emir</b>,</p><p>Your invoice is <a href="https://pay.example/1">here</a>.</p>
    <ul><li>One</li><li>Two &amp; three</li></ul><script>alert(1)</script><!-- hidden --></body></html>`;
  const text = htmlToText(html);
  expect(text).toContain("Hello Emir,");
  expect(text).toContain("Your invoice is here (https://pay.example/1).");
  expect(text).toContain("- One");
  expect(text).toContain("- Two & three");
  expect(text).not.toContain("alert");
  expect(text).not.toContain("color:red");
  expect(text).not.toContain("hidden");
});

test("a reply keeps one Re: and threads by its references", () => {
  expect(replySubject("Lunch")).toBe("Re: Lunch");
  expect(replySubject("RE: Lunch")).toBe("RE: Lunch");
  expect(replyReferences("<a@x> <b@x>", "<c@x>")).toBe("<a@x> <b@x> <c@x>");
  expect(replyReferences(undefined, undefined)).toBeUndefined();
});

test("a draft is a message any mail program reads", async () => {
  const raw = await composeRaw({
    from: "me@example.com",
    to: "Ayşe <ayse@example.com>",
    subject: "Re: Toplantı",
    text: "Merhaba, yarın uygun.",
    inReplyTo: "<m1@example.com>",
    references: "<m1@example.com>",
  });
  const parsed = await simpleParser(raw);
  expect(parsed.subject).toBe("Re: Toplantı");
  expect(parsed.text?.trim()).toBe("Merhaba, yarın uygun.");
  expect(parsed.inReplyTo).toBe("<m1@example.com>");
});
