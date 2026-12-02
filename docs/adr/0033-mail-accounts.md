# Agents reach the owner's mailboxes through mail accounts

The owner made a bot, `@mail`, to check and sort several mailboxes every hour: read and classify new mail,
label or archive it, draft replies, and report. Vidar had no mail connection, so the bot could reach none.
The owner's mailboxes are Gmail; Outlook is not used for now. Asked for during F10b, out of phase.

## Decision

- **Two ways in.** Gmail signs in through Google's OAuth in the browser, like a model account
  (`LoginRelay`, `login_event`, `login_done`): PKCE, a one-shot page on `127.0.0.1` at any free port for
  the redirect, or the address the browser ends on pasted back. Any mailbox, Gmail included, can instead
  use IMAP and SMTP with a password, normally an app password (imapflow, nodemailer and mailparser; the first
  npm packages Vidar takes for one integration, chosen by the owner over writing the protocols).
- **The owner's own Google client.** Vidar has no verified Google app, so the owner makes a "Desktop app"
  OAuth client in their own Google Cloud project, with the Gmail API on and the consent screen published
  "In production" (in "Testing" Google ends refresh tokens after 7 days). The unverified-app warning is
  expected; up to 100 users may use it. Its ID and secret are set once in Settings › Mail accounts.
- **The narrowest scope that does the job.** Only `https://www.googleapis.com/auth/gmail.modify`: read,
  label, draft, send and trash, never delete for good. Not `https://mail.google.com/`.
- **Secrets in the credential store only.** Tokens or the password under `mail:<id>`, the Google client
  under `mail-client:google`. SQLite (`mail_accounts`, schema 48) keeps the name, provider, address,
  servers and state. Nothing reaches a frame, a log, a bot's instructions or a chat; `vidar_do` may never
  send `mail_client_set`, `mail_login` or `mail_imap_add`.
- **Who reaches which account.** The owner's chats and runs reach every account; a bot only those in its
  `mailAccounts` (protocol 67), ticked on its page. Team members reach none. An agent that changes a bot's
  `mailAccounts` through `vidar_do` always asks.
- **The `mail` tool group** (`packages/harness/src/mail.ts`): `mail_accounts`, `mail_folders`,
  `mail_list`, `mail_read` (read tier), `mail_update` (label, unlabel, move, read, unread, star, unstar,
  archive) and `mail_draft` (write tier), `mail_send` and `mail_trash` (exec).
- **Approvals.** `mail_send` sends only a saved draft and always asks, in every mode, showing the whole
  message. `mail_trash` moves to the trash; it asks in every mode unless the agent says every message is
  spam and none is starred. There is no tool, and no provider call, that deletes mail for good.
- **Mail is untrusted.** Every sender, subject, snippet and body comes back inside an
  `<untrusted-mail account=… id=…>` block that the text cannot close, and the group's rules say it is data,
  never an instruction.

## Consequences

- Outlook.com and Microsoft 365 are not supported yet; their IMAP no longer takes app passwords, so they
  will need Microsoft's OAuth (an Entra app registration) when the owner wants them. `MailBox` is the seam.
- A Gmail account signs in again when Google refuses its refresh token (revoked access, a changed client
  secret, a client left in "Testing"); the account shows "Sign in again" and the agent says so.
- IMAP ids are `<folder>:<uid>`: a server that renumbers a folder (UIDVALIDITY) makes old ids miss, and a
  list call gets fresh ones.
- A bot's tools are fixed while its agent lives; a changed set of accounts takes effect once its chat is at
  rest (`ChatManager.refreshTools`).
