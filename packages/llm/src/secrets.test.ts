import { expect, test } from "bun:test";
import { memorySecretStore, migratingSecretStore } from "./secrets.ts";

test("a secret kept under the old name moves to the new store on first read and is gone from the old one", async () => {
  const current = memorySecretStore();
  const legacy = memorySecretStore();
  await legacy.set("acc_1", '{"type":"api_key","key":"sk-old"}');
  const store = migratingSecretStore(current, legacy);

  expect(await store.get("acc_1")).toBe('{"type":"api_key","key":"sk-old"}');
  expect(await current.get("acc_1")).toBe('{"type":"api_key","key":"sk-old"}');
  expect(await legacy.get("acc_1")).toBeNull();
  expect(await store.get("missing")).toBeNull();
});

test("the new store wins, writes go only to it, and a delete clears both so nothing comes back", async () => {
  const current = memorySecretStore();
  const legacy = memorySecretStore();
  await legacy.set("acc_1", "old");
  await current.set("acc_1", "new");
  const store = migratingSecretStore(current, legacy);

  expect(await store.get("acc_1")).toBe("new");
  await store.set("acc_2", "two");
  expect(await legacy.get("acc_2")).toBeNull();

  await store.delete("acc_1");
  expect(await store.get("acc_1")).toBeNull();
  expect(await legacy.get("acc_1")).toBeNull();
});
