import type { SecretStore } from "./types.ts";

/** Credential store service names: Vidar's, and the codename's that earlier versions wrote under (ADR 0030). */
const SERVICE = "vidar";
const LEGACY_SERVICE = "cockpit";
/**
 * Windows Credential Manager rejects blobs over 2560 bytes (error 1783), and OAuth credentials with JWTs
 * exceed that. Values above this budget are split into `<name>#<i>` entries behind a header entry.
 */
const MAX_ENTRY_BYTES = 2000;

function utf8Length(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code < 0x10000) return 3;
  return 4;
}

/** Splits on code points so no chunk ends inside a surrogate pair. */
function splitUtf8(value: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let current = "";
  let bytes = 0;
  for (const char of value) {
    const size = utf8Length(char);
    if (bytes + size > maxBytes) {
      chunks.push(current);
      current = "";
      bytes = 0;
    }
    current += char;
    bytes += size;
  }
  chunks.push(current);
  return chunks;
}

function chunkCount(stored: string | null, header: string): number {
  if (!stored?.startsWith(header)) return 0;
  const count = Number.parseInt(stored.slice(header.length), 10);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

/** One credential store service, with values too long for one entry split behind a `<service>:chunked:<n>` header. */
function serviceStore(service: string): SecretStore {
  const header = `${service}:chunked:`;
  const get = (name: string) => Bun.secrets.get({ service, name });
  const set = (name: string, value: string) => Bun.secrets.set({ service, name, value });
  const remove = (name: string) => Bun.secrets.delete({ service, name });

  async function removeChunks(accountId: string, from: number, to: number): Promise<void> {
    for (let i = from; i < to; i++) await remove(`${accountId}#${i}`);
  }

  return {
    async get(accountId) {
      const stored = await get(accountId);
      const count = chunkCount(stored, header);
      if (count === 0) return stored;
      const parts: string[] = [];
      for (let i = 0; i < count; i++) {
        const part = await get(`${accountId}#${i}`);
        if (part === null) return null;
        parts.push(part);
      }
      return parts.join("");
    },
    async set(accountId, value) {
      const previous = chunkCount(await get(accountId), header);
      const chunks = splitUtf8(value, MAX_ENTRY_BYTES);
      if (chunks.length === 1 && !value.startsWith(header)) {
        await set(accountId, value);
        await removeChunks(accountId, 0, previous);
        return;
      }
      for (const [i, chunk] of chunks.entries()) await set(`${accountId}#${i}`, chunk);
      await set(accountId, `${header}${chunks.length}`);
      await removeChunks(accountId, chunks.length, previous);
    },
    async delete(accountId) {
      const count = chunkCount(await get(accountId), header);
      await removeChunks(accountId, 0, count);
      await remove(accountId);
    },
  };
}

/**
 * Reads from `current`; a secret only `legacy` has is moved over on first read (written to `current`, then
 * removed from `legacy`). Writes go to `current`; deletes clear both, so a removed secret cannot come back.
 */
export function migratingSecretStore(current: SecretStore, legacy: SecretStore): SecretStore {
  return {
    async get(accountId) {
      const value = await current.get(accountId);
      if (value !== null) return value;
      const old = await legacy.get(accountId);
      if (old === null) return null;
      await current.set(accountId, old);
      await legacy.delete(accountId);
      return old;
    },
    set: (accountId, value) => current.set(accountId, value),
    async delete(accountId) {
      await current.delete(accountId);
      await legacy.delete(accountId);
    },
  };
}

/**
 * Secrets in the OS credential store (Windows Credential Manager, macOS Keychain, libsecret) under service
 * "vidar"; secrets still under the codename's service "cockpit" move over the first time they are read.
 */
export function osSecretStore(): SecretStore {
  return migratingSecretStore(serviceStore(SERVICE), serviceStore(LEGACY_SERVICE));
}

/** In-process secrets for tests. */
export function memorySecretStore(): SecretStore & { entries(): ReadonlyMap<string, string> } {
  const values = new Map<string, string>();
  return {
    get: async (accountId) => values.get(accountId) ?? null,
    set: async (accountId, value) => {
      values.set(accountId, value);
    },
    delete: async (accountId) => {
      values.delete(accountId);
    },
    entries: () => values,
  };
}
