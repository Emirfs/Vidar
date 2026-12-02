/**
 * Mail accounts (ADR 0033). `MailManager` keeps the owner's mailboxes: what each is called and where it
 * lives in `mail_accounts`, its OAuth tokens or password in the credential store under `mail:<id>`, and the
 * Google OAuth client under `mail-client:google`. Gmail signs in through the browser like a model account
 * (`LoginRelay`); IMAP accounts take an app password. Agents get a `MailAccess` limited to the accounts
 * they may use: the owner's chats and runs all of them, a bot those in its `mailAccounts`.
 */
import type {
  MailAccess,
  MailAccountInfo,
  MailAction,
  MailDraftInput,
  MailFolderInfo,
  MailHeaderInfo,
  MailMessageInfo,
  MailOutgoing,
  MailQuery,
} from "@vidar/harness";
import type { LoginInteraction, OAuthCredential, SecretStore } from "@vidar/llm";
import type { MailAccountView, MailServer, MailView } from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";
import { GmailBox, type GoogleClient, gmailLogin, MailLoginNeeded, refreshGmail } from "./mail-gmail.ts";
import { ImapBox } from "./mail-imap.ts";
import { RequestError } from "./runs.ts";

/** One mailbox's operations, whatever reaches it. */
export interface MailBox {
  test(): Promise<string>;
  folders(): Promise<MailFolderInfo[]>;
  list(query: MailQuery): Promise<{ messages: MailHeaderInfo[]; next?: string }>;
  read(id: string): Promise<MailMessageInfo>;
  headers(ids: readonly string[]): Promise<MailHeaderInfo[]>;
  update(ids: readonly string[], action: MailAction, target?: string): Promise<string>;
  draft(input: MailDraftInput): Promise<MailOutgoing>;
  outgoing(draftId: string): Promise<MailOutgoing>;
  send(draftId: string): Promise<string>;
  trash(ids: readonly string[]): Promise<string>;
}

export const GOOGLE_CLIENT_SECRET = "mail-client:google";
export const mailSecret = (accountId: string) => `mail:${accountId}`;

type StoredSecret = OAuthCredential | { type: "password"; password: string };

export interface MailDeps {
  db: ServiceDatabase;
  secrets: SecretStore;
  /** Called after anything in `view()` changed. */
  onChange: () => void;
}

export class MailManager {
  #googleClientId?: string;
  readonly #boxes = new Map<string, MailBox>();
  /** One token refresh at a time per account: Google may rotate the refresh token. */
  readonly #refreshing = new Map<string, Promise<string>>();

  constructor(private readonly deps: MailDeps) {}

  /** Reads which Google client is set, for the view; the secret stays in the store. */
  async start(): Promise<void> {
    this.#googleClientId = (await this.#googleClient())?.clientId;
  }

  view(): MailView {
    return {
      accounts: this.deps.db.listMailAccounts(),
      google: this.#googleClientId === undefined ? {} : { clientId: this.#googleClientId },
    };
  }

  async #googleClient(): Promise<GoogleClient | undefined> {
    const raw = await this.deps.secrets.get(GOOGLE_CLIENT_SECRET);
    if (raw === null) return undefined;
    try {
      const parsed = JSON.parse(raw) as Partial<GoogleClient>;
      return typeof parsed.clientId === "string" && typeof parsed.clientSecret === "string"
        ? { clientId: parsed.clientId, clientSecret: parsed.clientSecret }
        : undefined;
    } catch {
      return undefined;
    }
  }

  async setGoogleClient(clientId: string, clientSecret: string | undefined): Promise<void> {
    if (!/\.apps\.googleusercontent\.com$/.test(clientId))
      throw new RequestError("A Google client ID ends in .apps.googleusercontent.com.");
    const secret = clientSecret ?? (await this.#googleClient())?.clientSecret;
    if (secret === undefined) throw new RequestError("Give the client secret too.");
    await this.deps.secrets.set(GOOGLE_CLIENT_SECRET, JSON.stringify({ clientId, clientSecret: secret }));
    this.#googleClientId = clientId;
    this.deps.onChange();
  }

  #account(accountId: string): MailAccountView {
    const account = this.deps.db.listMailAccounts().find((a) => a.id === accountId);
    if (account === undefined) throw new RequestError("No such mail account.");
    return account;
  }

  #save(account: MailAccountView): void {
    this.deps.db.saveMailAccount(account);
    this.#boxes.delete(account.id);
    this.deps.onChange();
  }

  /** Signs a Gmail account in (or again, with `accountId`); resolves to its id. */
  async login(label: string, accountId: string | undefined, interaction: LoginInteraction): Promise<string> {
    const client = await this.#googleClient();
    if (client === undefined)
      throw new Error("Set the Google OAuth client first (Settings › Mail accounts › Google client).");
    const existing = accountId === undefined ? undefined : this.#account(accountId);
    if (existing && existing.provider !== "gmail")
      throw new Error("Only a Gmail account signs in through Google.");
    const { credential, address } = await gmailLogin(client, interaction, existing?.address);
    if (existing && existing.address.toLowerCase() !== address.toLowerCase())
      throw new Error(
        `This is ${address}, not ${existing.address}. Sign in with ${existing.address}, or add it as a new account.`,
      );
    const same = this.deps.db
      .listMailAccounts()
      .find((a) => a.provider === "gmail" && a.address.toLowerCase() === address.toLowerCase());
    const id = existing?.id ?? same?.id ?? crypto.randomUUID();
    await this.deps.secrets.set(mailSecret(id), JSON.stringify(credential));
    const previous = existing ?? same;
    this.#save({
      id,
      provider: "gmail",
      label: existing?.label ?? label,
      address,
      state: "ok",
      createdAt: previous?.createdAt ?? new Date().toISOString(),
    });
    return id;
  }

  /** Adds or changes an IMAP account after both servers took the password; resolves to its id. */
  async addImap(input: {
    label: string;
    address: string;
    server: MailServer;
    password?: string;
    accountId?: string;
  }): Promise<string> {
    const existing = input.accountId === undefined ? undefined : this.#account(input.accountId);
    if (existing && existing.provider !== "imap")
      throw new RequestError("That account is not an IMAP account.");
    const id = existing?.id ?? crypto.randomUUID();
    let password = input.password;
    if (password === undefined && existing) password = await this.#password(id);
    if (password === undefined) throw new RequestError("Give the password (an app password for Gmail).");
    const pass = password;
    const box = new ImapBox(input.address, input.server, async () => pass);
    try {
      await box.test();
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
    await this.deps.secrets.set(mailSecret(id), JSON.stringify({ type: "password", password: pass }));
    this.#save({
      id,
      provider: "imap",
      label: input.label,
      address: input.address,
      state: "ok",
      server: input.server,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    });
    return id;
  }

  rename(accountId: string, label: string): void {
    this.#save({ ...this.#account(accountId), label });
  }

  async remove(accountId: string): Promise<void> {
    this.#account(accountId);
    await this.deps.secrets.delete(mailSecret(accountId));
    this.deps.db.removeMailAccount(accountId);
    this.#boxes.delete(accountId);
    this.deps.onChange();
  }

  async test(accountId: string): Promise<string> {
    return this.#use(accountId, (box) => box.test());
  }

  async #stored(accountId: string): Promise<StoredSecret | undefined> {
    const raw = await this.deps.secrets.get(mailSecret(accountId));
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as StoredSecret;
    } catch {
      return undefined;
    }
  }

  async #password(accountId: string): Promise<string | undefined> {
    const stored = await this.#stored(accountId);
    return stored?.type === "password" ? stored.password : undefined;
  }

  /** A usable Gmail access token, refreshed (once at a time) when it ran out or Gmail refused it. */
  #token(accountId: string, force = false): Promise<string> {
    const running = this.#refreshing.get(accountId);
    if (running) return running;
    const work = (async () => {
      const stored = await this.#stored(accountId);
      if (stored?.type !== "oauth") throw new MailLoginNeeded("This account has no sign-in; sign in again.");
      if (!force && stored.expires > Date.now()) return stored.access;
      const client = await this.#googleClient();
      if (client === undefined) throw new MailLoginNeeded("The Google OAuth client is not set.");
      const fresh = await refreshGmail(client, stored, AbortSignal.timeout(30_000));
      await this.deps.secrets.set(mailSecret(accountId), JSON.stringify(fresh));
      return fresh.access;
    })();
    this.#refreshing.set(accountId, work);
    return work.finally(() => this.#refreshing.delete(accountId));
  }

  #box(account: MailAccountView): MailBox {
    const cached = this.#boxes.get(account.id);
    if (cached) return cached;
    let box: MailBox;
    if (account.provider === "gmail") {
      box = new GmailBox(account.address, (fresh) => this.#token(account.id, fresh));
    } else {
      if (account.server === undefined) throw new RequestError("This IMAP account has no server settings.");
      box = new ImapBox(account.address, account.server, async () => {
        const password = await this.#password(account.id);
        if (password === undefined)
          throw new MailLoginNeeded("This account's password is missing; add it again.");
        return password;
      });
    }
    this.#boxes.set(account.id, box);
    return box;
  }

  /** Runs one piece of work on an account and keeps its state (ok, needs_login, error) current. */
  async #use<T>(accountId: string, work: (box: MailBox) => Promise<T>): Promise<T> {
    const account = this.#account(accountId);
    try {
      const result = await work(this.#box(account));
      if (account.state !== "ok") this.#mark(accountId, "ok");
      return result;
    } catch (error) {
      if (error instanceof MailLoginNeeded) {
        this.#mark(accountId, "needs_login", error.message);
        throw new Error(
          `${account.label} <${account.address}> needs the user to sign in again in Settings › Mail accounts.`,
        );
      }
      // A refused request (bad id, missing folder) says nothing about the account itself.
      if (!(error instanceof RequestError))
        this.#mark(accountId, "error", error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  #mark(accountId: string, state: MailAccountView["state"], error?: string): void {
    const account = this.deps.db.listMailAccounts().find((a) => a.id === accountId);
    if (account === undefined) return;
    if (account.state === state && account.error === error) return;
    const { error: _old, ...rest } = account;
    this.deps.db.saveMailAccount({
      ...rest,
      state,
      ...(error === undefined ? {} : { error: error.slice(0, 300) }),
    });
    this.deps.onChange();
  }

  /**
   * What an agent may reach: `"all"` for the owner's own chats and runs, else the listed account ids
   * (a bot's `mailAccounts`); accounts removed since are left out.
   */
  access(allowedNow: () => "all" | readonly string[]): MailAccess {
    const permitted = (): MailAccountView[] => {
      const allowed = allowedNow();
      return this.deps.db.listMailAccounts().filter((a) => allowed === "all" || allowed.includes(a.id));
    };
    const use = async <T>(account: string, work: (box: MailBox) => Promise<T>): Promise<T> => {
      if (!permitted().some((a) => a.id === account))
        throw new RequestError("That mail account is not open to this conversation.");
      return this.#use(account, work);
    };
    return {
      accounts: (): MailAccountInfo[] =>
        permitted().map((a) => ({
          id: a.id,
          label: a.label,
          address: a.address,
          provider: a.provider,
          state: a.state,
        })),
      folders: (account) => use(account, (box) => box.folders()),
      list: (account, query) => use(account, (box) => box.list(query)),
      read: (account, id) => use(account, (box) => box.read(id)),
      headers: (account, ids) => use(account, (box) => box.headers(ids)),
      update: (account, ids, action, target) => use(account, (box) => box.update(ids, action, target)),
      draft: (account, input) => use(account, (box) => box.draft(input)),
      outgoing: (account, draftId) => use(account, (box) => box.outgoing(draftId)),
      send: (account, draftId) => use(account, (box) => box.send(draftId)),
      trash: (account, ids) => use(account, (box) => box.trash(ids)),
    };
  }

  /** Whether any account exists that the allowed list reaches. */
  any(allowed: "all" | readonly string[]): boolean {
    return this.deps.db.listMailAccounts().some((a) => allowed === "all" || allowed.includes(a.id));
  }
}
