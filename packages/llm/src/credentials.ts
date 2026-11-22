/**
 * What an account's secret holds, and the one place that reads, refreshes and writes it. The JSON shapes match
 * what earlier cockpit versions stored, so existing accounts keep working.
 */
import type { SecretStore } from "./types.ts";

export interface ApiKeyCredential {
  type: "api_key";
  key: string;
}

/** A login's tokens. Flows may keep more fields (Copilot's enterprise domain, ChatGPT's issued client id). */
export interface OAuthCredential {
  type: "oauth";
  access: string;
  refresh: string;
  /** Epoch ms after which `access` must be refreshed before use. */
  expires: number;
  [extra: string]: unknown;
}

export type Credential = ApiKeyCredential | OAuthCredential;

export function parseCredential(raw: string | null): Credential | undefined {
  if (raw === null) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return undefined;
    const fields = value as Record<string, unknown>;
    if (fields.type === "api_key" && typeof fields.key === "string")
      return { type: "api_key", key: fields.key };
    if (fields.type === "oauth" && typeof fields.access === "string" && typeof fields.refresh === "string") {
      return {
        ...fields,
        type: "oauth",
        access: fields.access,
        refresh: fields.refresh,
        expires: Number(fields.expires) || 0,
      };
    }
  } catch {
    // A corrupt entry reads as "no credential", which surfaces as a login problem instead of a crash.
  }
  return undefined;
}

/** Refreshes an expired login; rejects when the login no longer works. */
export type Refresh = (credential: OAuthCredential, signal: AbortSignal) => Promise<OAuthCredential>;

/**
 * Reads credentials for calls, refreshing expired logins. Work on one account runs one at a time, so two calls
 * that find the same expired token refresh it once: providers rotate refresh tokens, and a second refresh with
 * the old one would fail.
 */
export class CredentialVault {
  readonly #secrets: SecretStore;
  readonly #chains = new Map<string, Promise<unknown>>();

  constructor(secrets: SecretStore) {
    this.#secrets = secrets;
  }

  #serialized<T>(accountId: string, task: () => Promise<T>): Promise<T> {
    const run = (this.#chains.get(accountId) ?? Promise.resolve()).then(task, task);
    this.#chains.set(
      accountId,
      run.catch(() => undefined),
    );
    return run;
  }

  async read(accountId: string): Promise<Credential | undefined> {
    return parseCredential(await this.#secrets.get(accountId));
  }

  save(accountId: string, credential: Credential): Promise<void> {
    return this.#serialized(accountId, () => this.#secrets.set(accountId, JSON.stringify(credential)));
  }

  delete(accountId: string): Promise<void> {
    return this.#serialized(accountId, async () => {
      await this.#secrets.delete(accountId);
      this.#chains.delete(accountId);
    });
  }

  /**
   * A credential that is usable now. Throws `LoginProblem` when there is none or its refresh failed; both mean
   * the user has to sign in again.
   */
  usable(
    accountId: string,
    refresh: Refresh | undefined,
    providerName: string,
    signal: AbortSignal,
  ): Promise<Credential> {
    return this.#serialized(accountId, async () => {
      const credential = await this.read(accountId);
      if (!credential) throw new LoginProblem(`No stored credential for this ${providerName} account`);
      if (credential.type === "api_key" || credential.expires > Date.now()) return credential;
      if (!refresh) throw new LoginProblem(`The ${providerName} login expired and cannot be refreshed`);
      let fresh: OAuthCredential;
      try {
        fresh = await refresh(credential, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        throw new LoginProblem(
          `OAuth refresh failed for ${providerName}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await this.#secrets.set(accountId, JSON.stringify(fresh));
      return fresh;
    });
  }
}

/** The stored login cannot be used; `failures.ts` reads its text as an auth failure. */
export class LoginProblem extends Error {}
