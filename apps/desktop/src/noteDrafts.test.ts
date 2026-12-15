import { expect, test } from "bun:test";
import { dropDraft, readDraft, writeDraft } from "./noteDrafts.ts";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
  };
}

test("a draft is kept per user and note until it is dropped", () => {
  const storage = memoryStorage();
  const ana = '["vidar.notes","http://127.0.0.1:7420","ana"]';
  const ben = '["vidar.notes","http://127.0.0.1:7420","ben"]';
  const draft = { revision: 3, title: "Plan", text: "ışık ve şemsiye" };

  expect(writeDraft(storage, ana, "n1", draft)).toBe(true);
  // The same storage read again later (a reload, a reopened window) still has it, only for that user and note.
  expect(readDraft(storage, ana, "n1")).toEqual(draft);
  expect(readDraft(storage, ben, "n1")).toBeUndefined();
  expect(readDraft(storage, ana, "n2")).toBeUndefined();
  dropDraft(storage, ana, "n1");
  expect(readDraft(storage, ana, "n1")).toBeUndefined();
});

test("a broken or refused draft reads as none and writing says it failed", () => {
  const storage = memoryStorage();
  storage.setItem("s:draft:n1", "{not json");
  storage.setItem("s:draft:n2", '{"title":"no revision"}');
  expect(readDraft(storage, "s", "n1")).toBeUndefined();
  expect(readDraft(storage, "s", "n2")).toBeUndefined();
  const full = {
    ...memoryStorage(),
    setItem: () => {
      throw new DOMException("full", "QuotaExceededError");
    },
  };
  expect(writeDraft(full, "s", "n1", { revision: 1, title: "", text: "x" })).toBe(false);
});
