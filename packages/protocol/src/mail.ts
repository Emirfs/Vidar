/**
 * Mail accounts (ADR 0033). The owner connects several mailboxes: Gmail through Google's OAuth sign-in in
 * the browser (with the owner's own Google Cloud client), or any mailbox over IMAP and SMTP with an app
 * password. Tokens, passwords and the client secret stay in the OS credential store, never in a frame;
 * SQLite keeps only what an account is called and where it lives. Agents reach the accounts through the
 * `mail` tool group; a bot only those listed in its `mailAccounts`.
 */
import { z } from "zod";

/** gmail: Google's sign-in and the Gmail API · imap: IMAP and SMTP with a password (an app password). */
export const MailProvider = z.enum(["gmail", "imap"]);
export type MailProvider = z.infer<typeof MailProvider>;

/** ok: usable · needs_login: the sign-in ended or was refused; sign in again · error: the last use failed. */
export const MailAccountState = z.enum(["ok", "needs_login", "error"]);
export type MailAccountState = z.infer<typeof MailAccountState>;

const Label = z.string().trim().min(1).max(80);
const Host = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9.-]+$/, "A host name, e.g. imap.example.com");
const Port = z.number().int().min(1).max(65_535);

/** Where an IMAP account's server and SMTP server are; never its password. */
export const MailServer = z.object({
  host: Host,
  port: Port,
  smtpHost: Host,
  smtpPort: Port,
  username: z.string().trim().min(1).max(320),
});
export type MailServer = z.infer<typeof MailServer>;

/** One mailbox as the owner sees it. */
export const MailAccountView = z.object({
  id: z.string(),
  provider: MailProvider,
  /** The owner's name for it, e.g. "Work Gmail". */
  label: z.string(),
  /** The address it reads and sends as. */
  address: z.string(),
  state: MailAccountState,
  error: z.string().optional(),
  /** IMAP accounts only. */
  server: MailServer.optional(),
  createdAt: z.iso.datetime(),
});
export type MailAccountView = z.infer<typeof MailAccountView>;

/** The owner's mail accounts and whether the Google client is set; the owner's only (others get it empty). */
export const MailView = z.object({
  accounts: z.array(MailAccountView),
  /** The OAuth client of the owner's Google Cloud project; its secret is never sent. */
  google: z.object({ clientId: z.string().optional() }),
});
export type MailView = z.infer<typeof MailView>;

/** The fields of each mail request (the `type` and `id` are added in `index.ts`). All are owner-only. */
export const MAIL_REQUESTS = {
  /**
   * Sets the OAuth client Gmail sign-ins use: the client ID and secret of a "Desktop app" client in the
   * owner's Google Cloud project. The secret goes to the credential store; omitted, the stored one stays.
   */
  mail_client_set: {
    provider: z.literal("gmail"),
    clientId: z.string().trim().min(10).max(300),
    clientSecret: z.string().trim().min(1).max(300).optional(),
  },
  /**
   * Starts a Gmail sign-in in the browser; the ack's `createdId` is the login id, and it goes on as
   * `login_event`s and `login_done` like `account_login`. With `accountId` it signs that account in again.
   */
  mail_login: { label: Label, accountId: z.string().optional() },
  /**
   * Adds an IMAP account (or, with `accountId`, changes one; the stored password stays when omitted).
   * The servers are tried first; only then is anything stored.
   */
  mail_imap_add: {
    label: Label,
    address: z.email().max(320),
    server: MailServer,
    password: z.string().min(1).max(500).optional(),
    accountId: z.string().optional(),
  },
  mail_account_rename: { accountId: z.string(), label: Label },
  /** Removes an account and deletes its token or password; nothing in the mailbox changes. */
  mail_account_remove: { accountId: z.string() },
  /** Reaches the mailbox now; the ack's `text` says what it found. */
  mail_account_test: { accountId: z.string() },
} as const;
