import { expect, test } from "bun:test";
import { RereadGuard, readKey } from "./reread.ts";

const text = "x".repeat(500);

test("the same read with the same text points at the earlier call; a change or a reset sends it again", () => {
  const guard = new RereadGuard();
  expect(guard.check("read", { path: "a.ts" }, "/p", text, "c1")).toBeUndefined();
  expect(guard.check("read", { path: "a.ts" }, "/p", text, "c2")).toContain("earlier call c1");
  expect(guard.check("read", { path: "b.ts" }, "/p", text, "c3")).toBeUndefined();
  expect(guard.check("read", { path: "a.ts" }, "/p", `${text}!`, "c4")).toBeUndefined();
  expect(guard.check("read", { path: "a.ts" }, "/p", `${text}!`, "c5")).toContain("earlier call c4");
  guard.reset();
  expect(guard.check("read", { path: "a.ts" }, "/p", `${text}!`, "c6")).toBeUndefined();
});

test("short outputs and tools that act are never replaced", () => {
  const guard = new RereadGuard();
  guard.check("read", { path: "a.ts" }, "/p", "short", "c1");
  expect(guard.check("read", { path: "a.ts" }, "/p", "short", "c2")).toBeUndefined();
  guard.check("shell", { command: "ls" }, "/p", text, "c3");
  expect(guard.check("shell", { command: "ls" }, "/p", text, "c4")).toBeUndefined();
});

test("a read is the same read however its range is written, so the guard and pruning agree on it", () => {
  expect(readKey("read", { path: "./a.ts:10-40" })).toBe(
    readKey("read", { path: "a.ts", offset: 10, limit: 31 }),
  );
  expect(readKey("read", { path: "a.ts" })).not.toBe(readKey("read", { path: "a.ts:10-40" }));
  expect(readKey("shell", { command: "cat a.ts" })).toBeUndefined();
  const guard = new RereadGuard();
  guard.check("read", { path: "a.ts:1-20" }, "/p", text, "c1");
  expect(guard.check("read", { path: "a.ts", offset: 1, limit: 20 }, "/p", text, "c2")).toContain(
    "earlier call c1",
  );
});

test("a result pruning took out of the context is sent whole again on a repeat", () => {
  const guard = new RereadGuard();
  guard.check("read", { path: "a.ts" }, "/p", text, "c1");
  guard.forget(new Set(["c1"]));
  expect(guard.check("read", { path: "a.ts" }, "/p", text, "c2")).toBeUndefined();
  expect(guard.check("read", { path: "a.ts" }, "/p", text, "c3")).toContain("earlier call c2");
});
