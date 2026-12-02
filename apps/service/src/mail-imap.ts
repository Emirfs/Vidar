/**
 * A mailbox over IMAP and SMTP with a password, normally an app password (ADR 0033): imapflow reads and
 * organises, mailparser reads a message, nodemailer sends. Each call opens its own connection and logs
 * out. A message id is `<folder path>:<uid>`. Gmail's IMAP gets its labels (X-GM-LABELS) and search
 * syntax (X-GM-RAW); other servers get IMAP keywords for labels. Nothing is ever expunged by Vidar except
 * what a move to the trash does on servers without MOVE.
 */

import type {
  MailAction,
  MailDraftInput,
  MailFolderInfo,
  MailHeaderInfo,
  MailMessageInfo,
  MailOutgoing,
  MailQuery,
} from "@vidar/harness";
import type { MailServer } from "@vidar/protocol";
import { ImapFlow, type ListResponse, type MessageAddressObject, type SearchObject } from "imapflow";
import { type AddressObject, simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import type { MailBox } from "./mail.ts";
import { composeRaw, htmlToText, replyReferences, replySubject } from "./mail-text.ts";
import { RequestError } from "./runs.ts";

const TIMEOUT_MS = 30_000;

const ROLES: Record<string, string> = {
  "\\Inbox": "inbox",
  "\\Sent": "sent",
  "\\Drafts": "drafts",
  "\\Trash": "trash",
  "\\Junk": "spam",
  "\\Archive": "archive",
  "\\All": "all",
  "\\Flagged": "starred",
  "\\Important": "important",
};

function addresses(list: MessageAddressObject[] | undefined): string {
  return (list ?? [])
    .map((a) => (a.name ? `${a.name} <${a.address ?? ""}>` : (a.address ?? "")))
    .filter((a) => a !== "")
    .join(", ");
}

function parsedAddresses(value: AddressObject | AddressObject[] | undefined): string {
  if (value === undefined) return "";
  return (Array.isArray(value) ? value : [value]).map((a) => a.text).join(", ");
}

function bareAddresses(value: AddressObject | AddressObject[] | undefined): string[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value])
    .flatMap((a) => a.value)
    .map((a) => a.address ?? "")
    .filter((a) => a !== "");
}

function iso(value: Date | string | undefined): string {
  const date = value instanceof Date ? value : new Date(value ?? 0);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

/** `<path>:<uid>` both ways. */
export function imapId(path: string, uid: number): string {
  return `${path}:${uid}`;
}
function splitId(id: string): { path: string; uid: number } {
  const at = id.lastIndexOf(":");
  const uid = Number(id.slice(at + 1));
  if (at <= 0 || !Number.isInteger(uid) || uid < 1)
    throw new RequestError(`"${id}" is not a message id from mail_list.`);
  return { path: id.slice(0, at), uid };
}
function byFolder(ids: readonly string[]): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  for (const id of ids) {
    const { path, uid } = splitId(id);
    groups.set(path, [...(groups.get(path) ?? []), uid]);
  }
  return groups;
}

export class ImapBox implements MailBox {
  constructor(
    private readonly address: string,
    private readonly server: MailServer,
    private readonly password: () => Promise<string>,
  ) {}

  /** Opens a connection for one piece of work and always logs out. */
  async #with<T>(work: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = new ImapFlow({
      host: this.server.host,
      port: this.server.port,
      secure: this.server.port !== 143,
      auth: { user: this.server.username, pass: await this.password() },
      logger: false,
      disableAutoIdle: true,
    });
    client.on("error", () => undefined);
    try {
      await Promise.race([
        client.connect(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("The IMAP server did not answer in time.")), TIMEOUT_MS).unref(),
        ),
      ]);
    } catch (error) {
      client.close();
      const message = error instanceof Error ? error.message : String(error);
      const authFailed = (error as { authenticationFailed?: boolean }).authenticationFailed === true;
      throw new Error(
        authFailed
          ? `The IMAP server refused the user name or password of ${this.address}. For Gmail use an app password.`
          : `Could not reach ${this.server.host}:${this.server.port}: ${message}`,
      );
    }
    try {
      return await work(client);
    } finally {
      await client.logout().catch(() => client.close());
    }
  }

  #gmail(client: ImapFlow): boolean {
    return client.capabilities.has("X-GM-EXT-1");
  }

  async #folders(client: ImapFlow): Promise<ListResponse[]> {
    return client.list();
  }

  /** A folder by path, name or role ("inbox", "trash"), any case. */
  async #folder(client: ImapFlow, name: string): Promise<ListResponse> {
    const wanted = name.trim().toLowerCase();
    const folders = await this.#folders(client);
    const found =
      folders.find((f) => f.path.toLowerCase() === wanted) ??
      folders.find((f) => f.specialUse !== undefined && ROLES[f.specialUse] === wanted) ??
      folders.find((f) => f.name.toLowerCase() === wanted);
    if (found === undefined) throw new RequestError(`No folder "${name}" in ${this.address}.`);
    return found;
  }

  async #role(client: ImapFlow, role: string): Promise<ListResponse | undefined> {
    return (await this.#folders(client)).find(
      (f) => f.specialUse !== undefined && ROLES[f.specialUse] === role,
    );
  }

  async test(): Promise<string> {
    const inbox = await this.#with(async (client) =>
      client.status("INBOX", { messages: true, unseen: true }),
    );
    const transport = this.#smtp(await this.password());
    try {
      await transport.verify();
    } catch (error) {
      throw new Error(
        `IMAP works, but SMTP (${this.server.smtpHost}:${this.server.smtpPort}) refused: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      transport.close();
    }
    return `IMAP and SMTP reached: ${this.address}, ${inbox ? `${inbox.messages ?? 0} messages in the inbox, ${inbox.unseen ?? 0} unread` : "inbox read"}.`;
  }

  #smtp(password: string) {
    return nodemailer.createTransport({
      host: this.server.smtpHost,
      port: this.server.smtpPort,
      secure: this.server.smtpPort === 465,
      auth: { user: this.server.username, pass: password },
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
    });
  }

  async folders(): Promise<MailFolderInfo[]> {
    return this.#with(async (client) => {
      const folders = (await client.list({ statusQuery: { messages: true, unseen: true } })).filter(
        (f) => !f.flags.has("\\Noselect"),
      );
      return folders.map((f) => ({
        name: f.path,
        ...(f.specialUse && ROLES[f.specialUse] ? { role: ROLES[f.specialUse] } : {}),
        ...(f.status?.unseen !== undefined ? { unread: f.status.unseen } : {}),
        ...(f.status?.messages !== undefined ? { total: f.status.messages } : {}),
      }));
    });
  }

  async list(query: MailQuery): Promise<{ messages: MailHeaderInfo[]; next?: string }> {
    return this.#with(async (client) => {
      const folder = await this.#folder(client, query.folder?.trim() || "inbox");
      const lock = await client.getMailboxLock(folder.path, { readOnly: true });
      try {
        const search: SearchObject = {};
        if (query.from) search.from = query.from;
        if (query.subject) search.subject = query.subject;
        if (query.text) {
          if (this.#gmail(client)) search.gmraw = query.text;
          else search.text = query.text;
        }
        if (query.since) search.since = new Date(`${query.since}T00:00:00`);
        if (query.unread !== undefined) search.seen = !query.unread;
        const found = await client.search(Object.keys(search).length > 0 ? search : { all: true }, {
          uid: true,
        });
        const uids = (found || []).sort((a, b) => b - a);
        const offset = Number(query.page ?? 0) || 0;
        const page = uids.slice(offset, offset + query.limit);
        const messages = page.length === 0 ? [] : await this.#headersIn(client, folder.path, page);
        const nextOffset = offset + query.limit;
        return { messages, ...(nextOffset < uids.length ? { next: String(nextOffset) } : {}) };
      } finally {
        lock.release();
      }
    });
  }

  /** Headers of messages in the open folder, newest first. */
  async #headersIn(client: ImapFlow, path: string, uids: readonly number[]): Promise<MailHeaderInfo[]> {
    const gmail = this.#gmail(client);
    const fetched = await client.fetchAll(
      uids.join(","),
      {
        uid: true,
        envelope: true,
        flags: true,
        internalDate: true,
        ...(gmail ? { labels: true, threadId: true } : {}),
      },
      { uid: true },
    );
    return fetched
      .map((m) => ({
        id: imapId(path, m.uid),
        ...(m.threadId ? { threadId: m.threadId } : {}),
        from: addresses(m.envelope?.from),
        to: addresses(m.envelope?.to),
        subject: m.envelope?.subject ?? "",
        date: iso(m.envelope?.date ?? m.internalDate),
        snippet: "",
        unread: !(m.flags?.has("\\Seen") ?? false),
        starred: m.flags?.has("\\Flagged") ?? false,
        labels: gmail
          ? [...(m.labels ?? [])].filter((l) => l !== "\\Starred").map((l) => l.replace(/^\\/, ""))
          : [path, ...[...(m.flags ?? [])].filter((f) => !f.startsWith("\\") && !f.startsWith("$"))],
      }))
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  async headers(ids: readonly string[]): Promise<MailHeaderInfo[]> {
    return this.#with(async (client) => {
      const out: MailHeaderInfo[] = [];
      for (const [path, uids] of byFolder(ids)) {
        const lock = await client.getMailboxLock(path, { readOnly: true });
        try {
          out.push(...(await this.#headersIn(client, path, uids)));
        } finally {
          lock.release();
        }
      }
      return out;
    });
  }

  async #source(client: ImapFlow, path: string, uid: number): Promise<Buffer> {
    const lock = await client.getMailboxLock(path, { readOnly: true });
    try {
      const message = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      if (message === false || message.source === undefined)
        throw new RequestError(`No message ${imapId(path, uid)} in ${this.address}.`);
      return message.source;
    } finally {
      lock.release();
    }
  }

  async read(id: string): Promise<MailMessageInfo> {
    const { path, uid } = splitId(id);
    return this.#with(async (client) => {
      const [head] = await (async () => {
        const lock = await client.getMailboxLock(path, { readOnly: true });
        try {
          return await this.#headersIn(client, path, [uid]);
        } finally {
          lock.release();
        }
      })();
      if (head === undefined) throw new RequestError(`No message ${id} in ${this.address}.`);
      const parsed = await simpleParser(await this.#source(client, path, uid));
      const body = parsed.text?.trim()
        ? parsed.text
        : typeof parsed.html === "string"
          ? htmlToText(parsed.html)
          : "";
      const replyTo = parsedAddresses(parsed.replyTo);
      return {
        ...head,
        cc: parsedAddresses(parsed.cc),
        ...(replyTo ? { replyTo } : {}),
        body,
        attachments: parsed.attachments.map((a) => ({
          name: a.filename ?? "(unnamed)",
          type: a.contentType,
          size: a.size,
        })),
      };
    });
  }

  async update(ids: readonly string[], action: MailAction, target?: string): Promise<string> {
    return this.#with(async (client) => {
      const gmail = this.#gmail(client);
      let destination: ListResponse | undefined;
      if (action === "move") destination = await this.#folder(client, target ?? "");
      if (action === "archive") {
        destination =
          (await this.#role(client, "archive")) ?? (gmail ? await this.#role(client, "all") : undefined);
        if (destination === undefined)
          throw new RequestError(`${this.address} has no archive folder; use action "move" with a folder.`);
      }
      for (const [path, uids] of byFolder(ids)) {
        const lock = await client.getMailboxLock(path);
        try {
          const range = uids.join(",");
          switch (action) {
            case "read":
              await client.messageFlagsAdd(range, ["\\Seen"], { uid: true });
              break;
            case "unread":
              await client.messageFlagsRemove(range, ["\\Seen"], { uid: true });
              break;
            case "star":
              await client.messageFlagsAdd(range, ["\\Flagged"], { uid: true });
              break;
            case "unstar":
              await client.messageFlagsRemove(range, ["\\Flagged"], { uid: true });
              break;
            case "label":
            case "unlabel": {
              const name = (target ?? "").trim();
              const labels = gmail ? [name] : [name.replace(/[^A-Za-z0-9_.-]/g, "_")];
              const options = { uid: true, ...(gmail ? { useLabels: true } : {}) };
              if (action === "label") await client.messageFlagsAdd(range, labels, options);
              else await client.messageFlagsRemove(range, labels, options);
              break;
            }
            case "move":
            case "archive":
              if (destination && destination.path !== path)
                await client.messageMove(range, destination.path, { uid: true });
              break;
          }
        } finally {
          lock.release();
        }
      }
      const what: Record<MailAction, string> = {
        read: "marked read",
        unread: "marked unread",
        star: "starred",
        unstar: "unstarred",
        label: `labelled "${target}"`,
        unlabel: `unlabelled "${target}"`,
        move: `moved to "${destination?.path}"`,
        archive: `archived to "${destination?.path}"`,
      };
      return `${ids.length} message(s) ${what[action]}.`;
    });
  }

  async draft(input: MailDraftInput): Promise<MailOutgoing> {
    return this.#with(async (client) => {
      let to = input.to ?? "";
      let subject = input.subject ?? "";
      let inReplyTo: string | undefined;
      let references: string | undefined;
      if (input.replyTo) {
        const { path, uid } = splitId(input.replyTo);
        const original = await simpleParser(await this.#source(client, path, uid), { skipHtmlToText: true });
        to ||= parsedAddresses(original.replyTo) || parsedAddresses(original.from);
        subject ||= replySubject(original.subject ?? "");
        inReplyTo = original.messageId;
        const refs = Array.isArray(original.references) ? original.references.join(" ") : original.references;
        references = replyReferences(refs, inReplyTo);
      }
      if (to === "") throw new RequestError("The draft has no recipient.");
      const raw = await composeRaw({
        from: this.address,
        to,
        cc: input.cc,
        subject,
        text: input.body,
        inReplyTo,
        references,
      });
      const drafts = await this.#role(client, "drafts");
      if (drafts === undefined) throw new RequestError(`${this.address} has no Drafts folder.`);
      const saved = await client.append(drafts.path, raw, ["\\Draft", "\\Seen"]);
      let uid = saved ? saved.uid : undefined;
      if (uid === undefined) {
        // Servers without UIDPLUS do not say where it went: find it by its Message-ID.
        const messageId = (await simpleParser(raw, { skipHtmlToText: true })).messageId ?? "";
        const lock = await client.getMailboxLock(drafts.path, { readOnly: true });
        try {
          const found = await client.search({ header: { "message-id": messageId } }, { uid: true });
          uid = found ? found.at(-1) : undefined;
        } finally {
          lock.release();
        }
      }
      if (uid === undefined) throw new Error("The draft was saved, but the server did not say where.");
      return {
        draftId: imapId(drafts.path, uid),
        from: this.address,
        to,
        cc: input.cc ?? "",
        subject,
        body: input.body,
      };
    });
  }

  async outgoing(draftId: string): Promise<MailOutgoing> {
    const { path, uid } = splitId(draftId);
    return this.#with(async (client) => {
      const parsed = await simpleParser(await this.#source(client, path, uid));
      return {
        draftId,
        from: parsedAddresses(parsed.from) || this.address,
        to: parsedAddresses(parsed.to),
        cc: parsedAddresses(parsed.cc),
        subject: parsed.subject ?? "",
        body: parsed.text?.trim()
          ? parsed.text
          : typeof parsed.html === "string"
            ? htmlToText(parsed.html)
            : "",
      };
    });
  }

  async send(draftId: string): Promise<string> {
    const { path, uid } = splitId(draftId);
    return this.#with(async (client) => {
      const source = await this.#source(client, path, uid);
      const parsed = await simpleParser(source, { skipHtmlToText: true });
      const recipients = [
        ...bareAddresses(parsed.to),
        ...bareAddresses(parsed.cc),
        ...bareAddresses(parsed.bcc),
      ];
      if (recipients.length === 0) throw new RequestError("The draft has no recipient.");
      const transport = this.#smtp(await this.password());
      try {
        await transport.sendMail({ envelope: { from: this.address, to: recipients }, raw: source });
      } finally {
        transport.close();
      }
      const gmail = this.#gmail(client);
      // Gmail files what its SMTP sends by itself; other servers need the copy in Sent.
      if (!gmail) {
        const sent = await this.#role(client, "sent");
        if (sent) await client.append(sent.path, source, ["\\Seen"]).catch(() => undefined);
      }
      // The draft is done: it goes to the trash like any message, never deleted for good.
      const trash = await this.#role(client, "trash");
      if (trash) {
        const lock = await client.getMailboxLock(path);
        try {
          await client.messageMove(String(uid), trash.path, { uid: true }).catch(() => undefined);
        } finally {
          lock.release();
        }
      }
      return `Sent from ${this.address} to ${recipients.join(", ")}.`;
    });
  }

  async trash(ids: readonly string[]): Promise<string> {
    return this.#with(async (client) => {
      const trash = await this.#role(client, "trash");
      if (trash === undefined)
        throw new RequestError(`${this.address} has no trash folder, so nothing was moved.`);
      for (const [path, uids] of byFolder(ids)) {
        if (path === trash.path) continue;
        const lock = await client.getMailboxLock(path);
        try {
          await client.messageMove(uids.join(","), trash.path, { uid: true });
        } finally {
          lock.release();
        }
      }
      return `${ids.length} message(s) moved to "${trash.path}" of ${this.address}.`;
    });
  }
}
