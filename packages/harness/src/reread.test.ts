import { expect, test } from "bun:test";
import { RereadGuard } from "./reread.ts";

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
