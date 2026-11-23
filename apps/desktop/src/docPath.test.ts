import { expect, test } from "bun:test";
import { docFolder, docName, resolveDocPath } from "./docPath.ts";

test("a document's links resolve against its folder, in the service's path style", () => {
  const doc = "C:\\Users\\me\\notes\\guide.md";
  expect(docName(doc)).toBe("guide.md");
  expect(docFolder(doc)).toBe("C:\\Users\\me\\notes");
  expect(resolveDocPath(doc, "other%20doc.md")).toBe("C:\\Users\\me\\notes\\other doc.md");
  expect(resolveDocPath(doc, "./img/logo.png")).toBe("C:\\Users\\me\\notes\\img\\logo.png");
  expect(resolveDocPath(doc, "../../README.md")).toBe("C:\\Users\\README.md");
  // Never above the drive.
  expect(resolveDocPath(doc, "../../../../../x.md")).toBe("C:\\x.md");
  expect(resolveDocPath(doc, "D:/elsewhere/a.md")).toBe("D:\\elsewhere\\a.md");
  expect(resolveDocPath("/home/me/guide.md", "../docs/a.md")).toBe("/home/docs/a.md");
  expect(resolveDocPath("/home/me/guide.md", "100%.md")).toBe("/home/me/100%.md");
});
