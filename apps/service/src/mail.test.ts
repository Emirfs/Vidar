import { afterEach, beforeEach, expect, test } from "bun:test";
import { memorySecretStore } from "@vidar/llm";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { GOOGLE_CLIENT_SECRET, MailManager, mailSecret } from "./mail.ts";

let db: ServiceDatabase;
beforeEach(() => {
  db = openDatabase(":memory:");
});
afterEach(() => db.close());

const gmail = (id: string, address: string, label = "Personal") => ({
  id,
  provider: "gmail" as const,
  label,
  address,
  state: "ok" as const,
  createdAt: "2026-12-01T10:00:00.000Z",
});

test("the view never holds a secret, and the Google client is checked before it is kept", async () => {
  const secrets = memorySecretStore();
  let changes = 0;
  const mail = new MailManager({ db, secrets, onChange: () => changes++ });
  await mail.start();
  expect(mail.view()).toEqual({ accounts: [], google: {} });
  await expect(mail.setGoogleClient("not-a-client", "s")).rejects.toThrow(/googleusercontent/);
  await expect(mail.setGoogleClient("123-abc.apps.googleusercontent.com", undefined)).rejects.toThrow(
    /secret/,
  );
  await mail.setGoogleClient("123-abc.apps.googleusercontent.com", "GOCSPX-secret");
  expect(mail.view().google).toEqual({ clientId: "123-abc.apps.googleusercontent.com" });
  expect(JSON.stringify(mail.view())).not.toContain("GOCSPX");
  expect(await secrets.get(GOOGLE_CLIENT_SECRET)).toContain("GOCSPX-secret");
  // A new client ID keeps the stored secret.
  await mail.setGoogleClient("456-def.apps.googleusercontent.com", undefined);
  expect(await secrets.get(GOOGLE_CLIENT_SECRET)).toContain("GOCSPX-secret");
  expect(changes).toBe(2);
});

test("accounts keep their order, rename in place, and removing one deletes its token", async () => {
  const secrets = memorySecretStore();
  const mail = new MailManager({ db, secrets, onChange: () => undefined });
  db.saveMailAccount(gmail("a1", "one@gmail.com"));
  db.saveMailAccount(gmail("a2", "two@gmail.com", "Work"));
  await secrets.set(
    mailSecret("a1"),
    JSON.stringify({ type: "oauth", access: "x", refresh: "y", expires: 0 }),
  );
  mail.rename("a1", "Home");
  expect(mail.view().accounts.map((a) => [a.id, a.label])).toEqual([
    ["a1", "Home"],
    ["a2", "Work"],
  ]);
  await mail.remove("a1");
  expect(await secrets.get(mailSecret("a1"))).toBeNull();
  expect(mail.view().accounts.map((a) => a.id)).toEqual(["a2"]);
  await expect(mail.remove("a1")).rejects.toThrow(/No such mail account/);
});

test("an agent reaches only the accounts it was given, read again on every call", async () => {
  const mail = new MailManager({ db, secrets: memorySecretStore(), onChange: () => undefined });
  db.saveMailAccount(gmail("a1", "one@gmail.com"));
  db.saveMailAccount(gmail("a2", "two@gmail.com", "Work"));
  let allowed: string[] = ["a2"];
  const access = mail.access(() => allowed);
  expect(access.accounts().map((a) => a.id)).toEqual(["a2"]);
  await expect(access.folders("a1")).rejects.toThrow(/not open to this conversation/);
  allowed = [];
  expect(access.accounts()).toEqual([]);
  expect(mail.access(() => "all").accounts().length).toBe(2);
  expect(mail.any(["gone"])).toBe(false);
  expect(mail.any("all")).toBe(true);
});

test("an account without a usable sign-in asks the user to sign in again", async () => {
  const mail = new MailManager({ db, secrets: memorySecretStore(), onChange: () => undefined });
  db.saveMailAccount(gmail("a1", "one@gmail.com"));
  await expect(mail.access(() => "all").folders("a1")).rejects.toThrow(/sign in again/);
  expect(mail.view().accounts[0]?.state).toBe("needs_login");
});
