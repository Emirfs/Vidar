import type { Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import type { SecretStore } from "./types.ts";

function parseCredential(raw: string | null): Credential | undefined {
  if (raw === null) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || !("type" in value)) return undefined;
    if (value.type === "api_key" || value.type === "oauth") return value as Credential;
  } catch {
    // A corrupt entry reads as "no credential", which surfaces as a login problem instead of a crash.
  }
  return undefined;
}

/**
 * A pi-ai credential store that serves exactly one account's credential, for that account's provider id.
 * pi-ai keeps one credential per provider, so each account gets its own `Models` collection over one of these.
 * Writes (login, OAuth refresh) are serialized per account and go straight to the secret store.
 */
export function accountCredentialStore(
  accountId: string,
  providerId: string,
  secrets: SecretStore,
): CredentialStore {
  let chain: Promise<unknown> = Promise.resolve();
  const read = async () => parseCredential(await secrets.get(accountId));

  function serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(task, task);
    chain = run.catch(() => undefined);
    return run;
  }

  return {
    read: async (id) => (id === providerId ? read() : undefined),
    async list() {
      const credential = await read();
      const info: CredentialInfo[] = credential ? [{ providerId, type: credential.type }] : [];
      return info;
    },
    modify(id, fn) {
      if (id !== providerId)
        return Promise.reject(new Error(`This account belongs to ${providerId}, not ${id}`));
      return serialized(async () => {
        const next = await fn(await read());
        if (next === undefined) return read();
        await secrets.set(accountId, JSON.stringify(next));
        return next;
      });
    },
    delete(id) {
      if (id !== providerId) return Promise.resolve();
      return serialized(() => secrets.delete(accountId));
    },
  };
}
