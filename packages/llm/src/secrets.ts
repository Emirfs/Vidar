import type { SecretStore } from "./types.ts";

const SERVICE = "cockpit";
/**
 * Windows Credential Manager rejects blobs over 2560 bytes (error 1783), and OAuth credentials with JWTs
 * exceed that. Values above this budget are split into `<name>#<i>` entries behind a header entry.
 */
const MAX_ENTRY_BYTES = 2000;
const CHUNK_HEADER = "cockpit:chunked:";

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

function chunkCount(stored: string | null): number {
  if (!stored?.startsWith(CHUNK_HEADER)) return 0;
  const count = Number.parseInt(stored.slice(CHUNK_HEADER.length), 10);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

/** Secrets in the OS credential store (Windows Credential Manager, macOS Keychain, libsecret) under service "cockpit". */
export function osSecretStore(): SecretStore {
  const get = (name: string) => Bun.secrets.get({ service: SERVICE, name });
  const set = (name: string, value: string) => Bun.secrets.set({ service: SERVICE, name, value });
  const remove = (name: string) => Bun.secrets.delete({ service: SERVICE, name });

  async function removeChunks(accountId: string, from: number, to: number): Promise<void> {
    for (let i = from; i < to; i++) await remove(`${accountId}#${i}`);
  }

  return {
    async get(accountId) {
      const stored = await get(accountId);
      const count = chunkCount(stored);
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
      const previous = chunkCount(await get(accountId));
      const chunks = splitUtf8(value, MAX_ENTRY_BYTES);
      if (chunks.length === 1 && !value.startsWith(CHUNK_HEADER)) {
        await set(accountId, value);
        await removeChunks(accountId, 0, previous);
        return;
      }
      for (const [i, chunk] of chunks.entries()) await set(`${accountId}#${i}`, chunk);
      await set(accountId, `${CHUNK_HEADER}${chunks.length}`);
      await removeChunks(accountId, chunks.length, previous);
    },
    async delete(accountId) {
      const count = chunkCount(await get(accountId));
      await removeChunks(accountId, 0, count);
      await remove(accountId);
    },
  };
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
