/**
 * Gmail (ADR 0033): Google's OAuth sign-in in the browser with the owner's own "Desktop app" client (PKCE,
 * a one-shot page on 127.0.0.1 receives the redirect, or the user pastes the address it ends on), and the
 * Gmail REST API over fetch. The only scope is `gmail.modify`: read, label, draft, send and trash, never
 * delete for good. Nothing here stores a token; `MailManager` keeps them in the credential store.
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
import {
  type LoginInteraction,
  type OAuthCredential,
  pkce,
  postFor,
  randomToken,
  startCallbackServer,
  tokensFrom,
  waitForCode,
} from "@vidar/llm";
import type { MailBox } from "./mail.ts";
import { composeRaw, htmlToText, replyReferences, replySubject } from "./mail-text.ts";
import { RequestError } from "./runs.ts";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
const REQUEST_TIMEOUT_MS = 30_000;
/** How long a mailbox's label list is trusted before it is read again. */
const LABELS_FOR_MS = 5 * 60_000;
/** Labels whose counts `folders` reads at most (one request each). */
const COUNTED_LABELS = 40;

/** The owner's Google Cloud OAuth client ("Desktop app"). */
export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

/** Google refused the stored sign-in (revoked, expired, client changed): the user must sign in again. */
export class MailLoginNeeded extends Error {}

/** Signs in with Google in the browser; resolves to the tokens and the address they belong to. */
export async function gmailLogin(
  client: GoogleClient,
  interaction: LoginInteraction,
  loginHint?: string,
): Promise<{ credential: OAuthCredential; address: string }> {
  const { verifier, challenge } = await pkce();
  const state = randomToken();
  // Google lets a desktop client return to any port on 127.0.0.1, so any free one does.
  const server = startCallbackServer({
    port: 0,
    path: "/",
    redirectHost: "127.0.0.1",
    providerName: "Google",
    check: (params) => (params.get("state") === state ? undefined : "The sign-in state did not match."),
  });
  if (server === undefined) throw new Error("Could not open a local page for Google's redirect.");
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: server.redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPE,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    // A refresh token every time, so a second sign-in of the same account still gets one.
    access_type: "offline",
    prompt: "consent",
    ...(loginHint ? { login_hint: loginHint } : {}),
  }).toString();
  interaction.notify({
    type: "auth_url",
    url: url.href,
    instructions:
      "Sign in with the Gmail account and allow Vidar to manage its mail. Google may say the app is not verified: it is your own client, so choose Advanced › Go to it. If the browser cannot reach this computer, paste the address it ends on.",
  });
  const params = await waitForCode(interaction, server, {
    message: "Waiting for the browser, or paste the address the browser ends on:",
    placeholder: server.redirectUri,
  });
  const code = params.get("code");
  if (!code) throw new Error("Google's sign-in returned no code.");
  if (params.get("state") !== null && params.get("state") !== state)
    throw new Error("The sign-in state did not match; start again.");
  interaction.notify({ type: "progress", message: "Exchanging the code for tokens…" });
  const data = await postFor(
    TOKEN_URL,
    {
      form: {
        code,
        client_id: client.clientId,
        client_secret: client.clientSecret,
        redirect_uri: server.redirectUri,
        grant_type: "authorization_code",
        code_verifier: verifier,
      },
    },
    { what: "Google token exchange", signal: interaction.signal },
  );
  const granted = typeof data.scope === "string" ? data.scope.split(" ") : [];
  if (!granted.includes(GMAIL_SCOPE))
    throw new Error(
      "Google did not grant access to the mail. Sign in again and tick the box that lets Vidar read, compose, send and manage the mail.",
    );
  const credential = tokensFrom(data, "Google token exchange");
  if (credential.refresh === "")
    throw new Error(
      "Google returned no refresh token; remove Vidar's access in your Google account and try again.",
    );
  const profile = await gmailFetch(credential.access, "/profile", {}, interaction.signal);
  const address = typeof profile.emailAddress === "string" ? profile.emailAddress : "";
  if (address === "") throw new Error("Gmail did not say which address this is.");
  return { credential, address };
}

/** New access token for a stored sign-in; `MailLoginNeeded` when Google no longer accepts it. */
export async function refreshGmail(
  client: GoogleClient,
  credential: OAuthCredential,
  signal: AbortSignal,
): Promise<OAuthCredential> {
  const data = await postFor(
    TOKEN_URL,
    {
      form: {
        client_id: client.clientId,
        client_secret: client.clientSecret,
        refresh_token: credential.refresh,
        grant_type: "refresh_token",
      },
    },
    { what: "Google token refresh", signal, allowError: true },
  );
  if (typeof data.access_token !== "string") {
    const reason = typeof data.error === "string" ? data.error : "no token";
    if (reason === "invalid_grant" || reason === "invalid_client" || reason === "unauthorized_client")
      throw new MailLoginNeeded(`Google no longer accepts this sign-in (${reason}); sign in again.`);
    throw new Error(`Google token refresh failed: ${reason}`);
  }
  const fresh = tokensFrom(data, "Google token refresh");
  return { ...credential, ...fresh, refresh: fresh.refresh || credential.refresh };
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (typeof value === "object" && value !== null ? (value as Json) : {});
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** An HTTP error from Gmail; `status` 401 means the access token was refused. */
class GmailError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function gmailFetch(
  token: string,
  path: string,
  init: { method?: string; body?: unknown; query?: URLSearchParams },
  signal?: AbortSignal,
): Promise<Json> {
  const url = `${API}${path}${init.query && [...init.query].length > 0 ? `?${init.query}` : ""}`;
  const response = await fetch(url, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    redirect: "error",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  let body: unknown = {};
  try {
    body = text === "" ? {} : JSON.parse(text);
  } catch {
    body = {};
  }
  if (!response.ok) {
    const message = str(obj(obj(body).error).message) || response.statusText;
    throw new GmailError(`Gmail answered ${response.status}: ${message}`, response.status);
  }
  return obj(body);
}

function header(headers: unknown, name: string): string {
  const wanted = name.toLowerCase();
  for (const item of list(headers)) {
    const h = obj(item);
    if (str(h.name).toLowerCase() === wanted) return str(h.value);
  }
  return "";
}

function decodeBody(data: string): string {
  return Buffer.from(data, "base64url").toString("utf8");
}

/** The text of a message's parts: text/plain preferred, else text/html turned into text; attachments listed. */
function walk(
  part: Json,
  out: { plain: string[]; html: string[]; attachments: MailMessageInfo["attachments"] },
) {
  const mime = str(part.mimeType).toLowerCase();
  const filename = str(part.filename);
  const body = obj(part.body);
  if (filename !== "") {
    out.attachments.push({
      name: filename,
      type: mime || "application/octet-stream",
      size: Number(body.size) || 0,
    });
    return;
  }
  if (mime === "text/plain" && typeof body.data === "string") out.plain.push(decodeBody(body.data));
  else if (mime === "text/html" && typeof body.data === "string") out.html.push(decodeBody(body.data));
  for (const child of list(part.parts)) walk(obj(child), out);
}

function isoDate(dateHeader: string, internalDate: unknown): string {
  const ms = Number(internalDate);
  if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString();
  const parsed = new Date(dateHeader);
  return Number.isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString();
}

interface Label {
  id: string;
  name: string;
  type: string;
}

/** Gmail's own labels and the role each plays. */
const SYSTEM_ROLES: Record<string, string> = {
  INBOX: "inbox",
  SENT: "sent",
  DRAFT: "drafts",
  TRASH: "trash",
  SPAM: "spam",
  STARRED: "starred",
  IMPORTANT: "important",
  UNREAD: "unread",
};
/** Labels the agent never sets or removes by name: the actions do that. */
const ACTION_LABELS = new Set(["UNREAD", "STARRED", "TRASH", "SPAM", "DRAFT", "SENT"]);
/** Gmail's category labels and chat; too noisy to list as folders. */
const HIDDEN = /^(CATEGORY_|CHAT$)/;

/** One Gmail mailbox, reached with a token getter that refreshes as needed. */
export class GmailBox implements MailBox {
  #labels?: { at: number; labels: Promise<Label[]> };

  constructor(
    private readonly address: string,
    /** The access token; `fresh` forces a refresh after Gmail refused one. */
    private readonly token: (fresh?: boolean) => Promise<string>,
  ) {}

  async #call(
    path: string,
    init: { method?: string; body?: unknown; query?: URLSearchParams } = {},
  ): Promise<Json> {
    try {
      return await gmailFetch(await this.token(), path, init);
    } catch (error) {
      if (error instanceof GmailError && error.status === 401)
        return gmailFetch(await this.token(true), path, init);
      throw error;
    }
  }

  #allLabels(): Promise<Label[]> {
    if (this.#labels === undefined || Date.now() - this.#labels.at > LABELS_FOR_MS) {
      const labels = this.#call("/labels").then((data) =>
        list(data.labels).map((raw) => {
          const l = obj(raw);
          return { id: str(l.id), name: str(l.name), type: str(l.type) };
        }),
      );
      labels.catch(() => {
        this.#labels = undefined;
      });
      this.#labels = { at: Date.now(), labels };
    }
    return this.#labels.labels;
  }

  /** A label by id or name (any case); system labels by their role too ("inbox", "spam"). */
  async #label(name: string): Promise<Label | undefined> {
    const wanted = name.trim().toLowerCase();
    const labels = await this.#allLabels();
    return labels.find(
      (l) =>
        l.id.toLowerCase() === wanted || l.name.toLowerCase() === wanted || SYSTEM_ROLES[l.id] === wanted,
    );
  }

  async #labelOrMake(name: string): Promise<Label> {
    const found = await this.#label(name);
    if (found) return found;
    const made = await this.#call("/labels", {
      method: "POST",
      body: { name: name.trim(), labelListVisibility: "labelShow", messageListVisibility: "show" },
    });
    this.#labels = undefined;
    return { id: str(made.id), name: str(made.name), type: "user" };
  }

  async #names(ids: unknown): Promise<string[]> {
    const labels = await this.#allLabels();
    return list(ids)
      .map(str)
      .filter((id) => id !== "UNREAD" && id !== "STARRED" && !HIDDEN.test(id))
      .map((id) => labels.find((l) => l.id === id)?.name ?? id);
  }

  async test(): Promise<string> {
    const profile = await this.#call("/profile");
    return `Gmail reached: ${str(profile.emailAddress)}, ${Number(profile.messagesTotal) || 0} messages.`;
  }

  async folders(): Promise<MailFolderInfo[]> {
    const labels = (await this.#allLabels()).filter((l) => !HIDDEN.test(l.id) && l.id !== "UNREAD");
    const counted = await Promise.all(
      labels.slice(0, COUNTED_LABELS).map(async (l) => {
        const detail = await this.#call(`/labels/${encodeURIComponent(l.id)}`).catch(() => ({}) as Json);
        return {
          name: l.name,
          ...(SYSTEM_ROLES[l.id] ? { role: SYSTEM_ROLES[l.id] } : {}),
          ...(typeof detail.messagesUnread === "number" ? { unread: detail.messagesUnread } : {}),
          ...(typeof detail.messagesTotal === "number" ? { total: detail.messagesTotal } : {}),
        };
      }),
    );
    return [...counted, ...labels.slice(COUNTED_LABELS).map((l) => ({ name: l.name }))];
  }

  async list(query: MailQuery): Promise<{ messages: MailHeaderInfo[]; next?: string }> {
    const params = new URLSearchParams({ maxResults: String(query.limit) });
    const folder = query.folder?.trim() || "inbox";
    let spamOrTrash = false;
    if (folder.toLowerCase() !== "all") {
      const label = await this.#label(folder);
      if (label === undefined) throw new RequestError(`No folder or label "${folder}" in ${this.address}.`);
      params.append("labelIds", label.id);
      spamOrTrash = label.id === "SPAM" || label.id === "TRASH";
    }
    const q = [
      query.from ? `from:(${query.from})` : "",
      query.subject ? `subject:(${query.subject})` : "",
      query.text ?? "",
      query.since ? `after:${query.since.replaceAll("-", "/")}` : "",
      query.unread === true ? "is:unread" : query.unread === false ? "-is:unread" : "",
    ]
      .filter((part) => part !== "")
      .join(" ");
    if (q !== "") params.set("q", q);
    if (spamOrTrash) params.set("includeSpamTrash", "true");
    if (query.page) params.set("pageToken", query.page);
    const found = await this.#call("/messages", { query: params });
    const ids = list(found.messages).map((m) => str(obj(m).id));
    const messages = await this.headers(ids);
    const next = str(found.nextPageToken);
    return { messages, ...(next ? { next } : {}) };
  }

  async headers(ids: readonly string[]): Promise<MailHeaderInfo[]> {
    const query = new URLSearchParams({ format: "metadata" });
    for (const name of ["From", "To", "Subject", "Date"]) query.append("metadataHeaders", name);
    const found = await Promise.all(
      ids.map((id) =>
        this.#call(`/messages/${encodeURIComponent(id)}`, { query }).then(
          (m) => this.#header(m),
          (error) => {
            if (error instanceof GmailError && error.status === 404) return undefined;
            throw error;
          },
        ),
      ),
    );
    return found.filter((m): m is MailHeaderInfo => m !== undefined);
  }

  async #header(m: Json): Promise<MailHeaderInfo> {
    const payload = obj(m.payload);
    const labelIds = list(m.labelIds).map(str);
    return {
      id: str(m.id),
      threadId: str(m.threadId),
      from: header(payload.headers, "From"),
      to: header(payload.headers, "To"),
      subject: header(payload.headers, "Subject"),
      date: isoDate(header(payload.headers, "Date"), m.internalDate),
      snippet: htmlToText(str(m.snippet)),
      unread: labelIds.includes("UNREAD"),
      starred: labelIds.includes("STARRED"),
      labels: await this.#names(labelIds),
    };
  }

  async read(id: string): Promise<MailMessageInfo> {
    const m = await this.#call(`/messages/${encodeURIComponent(id)}`, {
      query: new URLSearchParams({ format: "full" }),
    });
    const payload = obj(m.payload);
    const parts = {
      plain: [] as string[],
      html: [] as string[],
      attachments: [] as MailMessageInfo["attachments"],
    };
    walk(payload, parts);
    const body = parts.plain.length > 0 ? parts.plain.join("\n\n") : htmlToText(parts.html.join("\n\n"));
    const replyTo = header(payload.headers, "Reply-To");
    return {
      ...(await this.#header(m)),
      cc: header(payload.headers, "Cc"),
      ...(replyTo ? { replyTo } : {}),
      body,
      attachments: parts.attachments,
    };
  }

  async update(ids: readonly string[], action: MailAction, target?: string): Promise<string> {
    let add: string[] = [];
    let remove: string[] = [];
    let what: string;
    switch (action) {
      case "read":
        remove = ["UNREAD"];
        what = "marked read";
        break;
      case "unread":
        add = ["UNREAD"];
        what = "marked unread";
        break;
      case "star":
        add = ["STARRED"];
        what = "starred";
        break;
      case "unstar":
        remove = ["STARRED"];
        what = "unstarred";
        break;
      case "archive":
        remove = ["INBOX"];
        what = "archived (out of the inbox)";
        break;
      case "label":
      case "move": {
        const label = await this.#labelOrMake(target ?? "");
        if (ACTION_LABELS.has(label.id))
          throw new RequestError(
            `"${label.name}" is set by the actions (read, star, mail_trash), not as a label.`,
          );
        add = [label.id];
        // Moving out of the inbox: the message keeps only the new place, as a folder move would.
        remove = action === "move" && label.id !== "INBOX" ? ["INBOX"] : [];
        what = action === "move" ? `moved to "${label.name}"` : `labelled "${label.name}"`;
        break;
      }
      case "unlabel": {
        const label = await this.#label(target ?? "");
        if (label === undefined) throw new RequestError(`No label "${target}" in ${this.address}.`);
        if (ACTION_LABELS.has(label.id))
          throw new RequestError(
            `"${label.name}" is set by the actions (read, star, mail_trash), not as a label.`,
          );
        remove = [label.id];
        what = `unlabelled "${label.name}"`;
        break;
      }
    }
    await this.#call("/messages/batchModify", {
      method: "POST",
      body: { ids, addLabelIds: add, removeLabelIds: remove },
    });
    return `${ids.length} message(s) ${what}.`;
  }

  async draft(input: MailDraftInput): Promise<MailOutgoing> {
    let to = input.to ?? "";
    let subject = input.subject ?? "";
    let inReplyTo: string | undefined;
    let references: string | undefined;
    let threadId: string | undefined;
    if (input.replyTo) {
      const query = new URLSearchParams({ format: "metadata" });
      for (const name of ["From", "Reply-To", "Subject", "Message-ID", "References"])
        query.append("metadataHeaders", name);
      const original = await this.#call(`/messages/${encodeURIComponent(input.replyTo)}`, { query });
      const headers = obj(original.payload).headers;
      to ||= header(headers, "Reply-To") || header(headers, "From");
      subject ||= replySubject(header(headers, "Subject"));
      inReplyTo = header(headers, "Message-ID") || undefined;
      references = replyReferences(header(headers, "References"), inReplyTo);
      threadId = str(original.threadId) || undefined;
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
    const saved = await this.#call("/drafts", {
      method: "POST",
      body: { message: { raw: raw.toString("base64url"), ...(threadId ? { threadId } : {}) } },
    });
    return { draftId: str(saved.id), from: this.address, to, cc: input.cc ?? "", subject, body: input.body };
  }

  async outgoing(draftId: string): Promise<MailOutgoing> {
    const draft = await this.#call(`/drafts/${encodeURIComponent(draftId)}`, {
      query: new URLSearchParams({ format: "full" }),
    }).catch((error) => {
      if (error instanceof GmailError && error.status === 404)
        throw new RequestError(`No draft ${draftId} in ${this.address}.`);
      throw error;
    });
    const payload = obj(obj(draft.message).payload);
    const parts = {
      plain: [] as string[],
      html: [] as string[],
      attachments: [] as MailMessageInfo["attachments"],
    };
    walk(payload, parts);
    return {
      draftId,
      from: header(payload.headers, "From") || this.address,
      to: header(payload.headers, "To"),
      cc: header(payload.headers, "Cc"),
      subject: header(payload.headers, "Subject"),
      body: parts.plain.length > 0 ? parts.plain.join("\n\n") : htmlToText(parts.html.join("\n\n")),
    };
  }

  async send(draftId: string): Promise<string> {
    const sent = await this.#call("/drafts/send", { method: "POST", body: { id: draftId } });
    return `Sent from ${this.address} (message ${str(sent.id)}).`;
  }

  async trash(ids: readonly string[]): Promise<string> {
    for (const id of ids) await this.#call(`/messages/${encodeURIComponent(id)}/trash`, { method: "POST" });
    return `${ids.length} message(s) moved to the trash of ${this.address} (Gmail empties it after 30 days).`;
  }
}
