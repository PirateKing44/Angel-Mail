import "server-only";
import { draftBodyHtml } from "./draft-html.ts";
import { accessToken, accountName } from "./google.ts";
import { HttpError } from "./auth.ts";
import { parsePerson, parsePeople, fromBase64Url, toBase64Url, htmlToText } from "./mime.ts";
import { stripPixels } from "./tracking.ts";
import { parseInvite } from "./ics.ts";
import { GMAIL_PATH } from "./gmailids.ts";
import { autoLabel } from "./labels.ts";
import { isReminderNote } from "./remind.ts";
import { cleanSignature, extractSignature, type InboxSignature } from "./signature.ts";
import { getSavedSignature } from "./store.ts";
import { attachmentUrl, cidToComposer } from "./attachments.ts";
import { randomBytes } from "node:crypto";
import type { Attachment, Folder, Message, OutgoingFile, Person, Thread, ThreadAction, ThreadSummary } from "./types.ts";
import type { AttachmentFile, MailProvider, ListResult, DraftData, SeparateSend, SeparateResult, SentInInbox, SentInInboxPage, ThreadMeta, UnsubSource } from "./mail.ts";
import { copiesToFile, extraSentCopies, inboxWithSent } from "./inboxrules.ts";
import type { HistoryRecord, StudyPage, StudyThread } from "./habits.ts";
import { MAX_TEXT, ownWords, type TextSample } from "./identity.ts";
import { filterQuery, type CleanupRow, type MailFilter } from "./forever.ts";
import nodemailer from "nodemailer";
import { log } from "./log.ts";
import { pacedMap, STUDY_GAP_MS } from "./pace.ts";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
// Gmail's upload endpoints take the message as message/rfc822 (up to 35 MB) instead of base64 in JSON.
const UPLOAD_API = "https://gmail.googleapis.com/upload/gmail/v1/users/me";

// Emails with files (and anything big) go through the upload endpoint.
function needsUpload(mime: string): boolean {
  const head = mime.slice(0, mime.indexOf("\r\n\r\n") >>> 0);
  return mime.length > 1_000_000 || /^Content-Type: multipart\/(mixed|related)/im.test(head);
}

type GHeader = { name: string; value: string };
type GPart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GHeader[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GPart[];
};
type GMessage = {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  sizeEstimate?: number;
  payload?: GPart;
};
type GThread = { id: string; messages?: GMessage[] };

const FOLDER_QUERY: Record<Folder, { labelIds?: string[]; q?: string; includeSpamTrash?: boolean }> = {
  inbox: { labelIds: ["INBOX"] },
  important: { labelIds: ["IMPORTANT"] },
  starred: { labelIds: ["STARRED"] },
  drafts: { labelIds: ["DRAFT"] },
  sent: { labelIds: ["SENT"] },
  done: { q: "-in:inbox -in:drafts -in:spam -in:trash" },
  reminders: {}, // listed from the reminders table (app/api/threads)
  scheduled: { labelIds: ["DRAFT"] }, // listed from scheduled_sends (app/api/threads); a search looks in Drafts
  unsubscribed: { q: `label:"${"Unsubscribed"}"` },
  followup: { q: "label:follow-up" }, // Gmail search writes the label "Follow up" with a hyphen
  spam: { labelIds: ["SPAM"], includeSpamTrash: true },
  trash: { labelIds: ["TRASH"], includeSpamTrash: true },
  all: {},
};

const fromMe = (m: GMessage) => !!m.labelIds?.includes("SENT");

function header(m: GMessage, name: string): string {
  return m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || "";
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// A file part as found in the message; `cid` is its Content-ID when the HTML shows it inline.
type FilePart = { partId: string; attachmentId: string; filename: string; mimeType: string; size: number; cid: string };
type Walked = { html: string; text: string; attachments: FilePart[]; calendar?: { data?: string; attachmentId?: string } };

function partHeader(part: GPart, name: string): string {
  return part.headers?.find((h) => h.name.toLowerCase() === name)?.value || "";
}

function walk(part: GPart | undefined, acc: Walked) {
  if (!part) return acc;
  const mime = (part.mimeType || "").toLowerCase();
  // The invitation itself: Google and Outlook send a text/calendar alternative and often the same
  // file again as an invite.ics attachment. Either will do.
  if ((mime === "text/calendar" || mime === "application/ics" || /\.ics$/i.test(part.filename || "")) && !acc.calendar?.data) {
    if (part.body?.data) acc.calendar = { data: part.body.data };
    else if (part.body?.attachmentId && !acc.calendar) acc.calendar = { attachmentId: part.body.attachmentId };
  }
  const cid = partHeader(part, "content-id").replace(/^<|>$/g, "").trim();
  // Files, and inline images that come without a name (shown through their Content-ID).
  if (part.body?.attachmentId && (part.filename || (cid && mime.startsWith("image/")))) {
    acc.attachments.push({
      partId: part.partId || "",
      attachmentId: part.body.attachmentId,
      filename: part.filename || `image.${mime.split("/")[1] || "png"}`,
      mimeType: mime || "application/octet-stream",
      size: part.body.size || 0,
      cid,
    });
  } else if (part.mimeType === "text/html" && part.body?.data && !acc.html) {
    acc.html = fromBase64Url(part.body.data);
  } else if (part.mimeType === "text/plain" && part.body?.data && !acc.text) {
    acc.text = fromBase64Url(part.body.data);
  }
  for (const p of part.parts || []) walk(p, acc);
  return acc;
}

// Finds one part by its id, for the download route.
function findPart(part: GPart | undefined, partId: string): GPart | undefined {
  if (!part) return undefined;
  if ((part.partId || "") === partId) return part;
  for (const p of part.parts || []) {
    const hit = findPart(p, partId);
    if (hit) return hit;
  }
  return undefined;
}

// Points cid: images at the download route and returns which Content-IDs the HTML used, so those
// stay out of the attachment cards (mail apps show them only in the body).
function linkInlineImages(html: string, files: FilePart[], url: (f: FilePart) => string): { html: string; used: Set<string> } {
  const used = new Set<string>();
  const byCid = new Map(files.filter((f) => f.cid).map((f) => [f.cid.toLowerCase(), f]));
  if (!byCid.size) return { html, used };
  const out = html.replace(/(["'(])cid:([^"')\s>]+)/gi, (all, q: string, id: string) => {
    let key = id;
    try {
      key = decodeURIComponent(id);
    } catch {}
    const f = byCid.get(key.toLowerCase());
    if (!f) return all;
    used.add(f.cid);
    return `${q}${url(f)}`;
  });
  return { html: out, used };
}

// Gmail label that holds what ⌘D filed. Ids are looked up (or the label created) once per inbox.
export const UNSUB_LABEL = "Unsubscribed";
// Gmail label of the Follow up folder: "if no reply" reminders that came back (lib/remind.ts returnsTo).
export const FOLLOW_UP_LABEL = "Follow up";
const labelIds = new Map<string, string>();
const missingLabels = new Map<string, number>(); // labels not made yet in an inbox, and when that was seen
const userLabelIds = new Map<string, string>();

// Kept for the life of a warm server instance; keyed by account and thread.
const summaryCache = new Map<string, { historyId: string; summary: ThreadSummary }>();
const signatureCache = new Map<string, { at: number; sig: InboxSignature }>();

export class GmailProvider implements MailProvider {
  constructor(private email: string) {}

  private async call<T>(path: string, init?: RequestInit & { query?: Record<string, string | string[] | undefined>; upload?: boolean }): Promise<T> {
    // Every id in a path is Gmail's own ([A-Za-z0-9_-]); anything else (an agent's "<id>/trash?") could
    // reach another endpoint than the one asked for, so it is refused before any request (SEC.2).
    if (!GMAIL_PATH.test(path)) throw new HttpError(400, "That isn't a Gmail id.");
    let token = await accessToken(this.email);
    let retriedAuth = false;
    const url = new URL(`${init?.upload ? UPLOAD_API : API}${path}`);
    for (const [k, v] of Object.entries(init?.query || {})) {
      if (v === undefined) continue;
      for (const one of Array.isArray(v) ? v : [v]) url.searchParams.append(k, one);
    }
    // Gmail limits each account to a few hundred quota units per second. A request it refuses for
    // rate (429, or 403 with a quota/rate message) was not carried out, so it is safe to retry
    // after a pause, whatever the method.
    for (let attempt = 0; ; attempt++) {
      const { query: _q, upload: _u, ...rest } = init || {};
      const r = await fetch(url, {
        ...rest,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init?.headers || {}) },
      });
      if (r.status === 204) return undefined as T;
      // A token Google no longer accepts (lib/google.ts accessToken): once more with a newer one.
      if (r.status === 401 && !retriedAuth) {
        retriedAuth = true;
        token = await accessToken(this.email, token);
        continue;
      }
      const j = await r.json().catch(() => ({}));
      if (r.ok) return j as T;
      const msg = (j as { error?: { message?: string } }).error?.message || r.statusText;
      const rateLimited = r.status === 429 || (r.status === 403 && /quota|rate ?limit/i.test(msg));
      if (rateLimited && attempt < 4) {
        const after = Number(r.headers.get("retry-after")) * 1000;
        await new Promise((res) => setTimeout(res, after > 0 ? after : 400 * 2 ** attempt + Math.random() * 250));
        continue;
      }
      if (rateLimited) log.warn("gmail rate limit", { account: this.email, path: path.split("?")[0], status: r.status, message: msg });
      throw new HttpError(rateLimited ? 429 : r.status, rateLimited ? "Gmail is rate-limiting this account for a moment. Try again in a minute." : `Gmail: ${msg}`);
    }
  }

  // A whole message to Gmail: `meta(raw)` is the JSON body (raw is set for the plain endpoint, unset
  // for the upload endpoint, where the message follows as its own part).
  private async callRaw<T>(path: string, method: "POST" | "PUT", mime: string, meta: (raw?: string) => object, query?: Record<string, string>): Promise<T> {
    if (!needsUpload(mime)) return this.call<T>(path, { method, query, body: JSON.stringify(meta(toBase64Url(mime))) });
    const b = `sm_up_${randomBytes(12).toString("hex")}`;
    const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta())}\r\n--${b}\r\nContent-Type: message/rfc822\r\n\r\n${mime}\r\n--${b}--\r\n`;
    return this.call<T>(path, { method, upload: true, query: { ...query, uploadType: "multipart" }, body, headers: { "content-type": `multipart/related; boundary=${b}` } });
  }

  async attachment(messageId: string, partId: string): Promise<AttachmentFile | null> {
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(messageId) || !/^[0-9]+(\.[0-9]+)*$/.test(partId)) return null;
    const m = await this.call<GMessage>(`/messages/${messageId}`, { query: { format: "full" } }).catch((e) => {
      if (e instanceof HttpError && (e.status === 404 || e.status === 400)) return null;
      throw e;
    });
    const part = findPart(m?.payload, partId);
    if (!part?.body) return null;
    const mimeType = (part.mimeType || "application/octet-stream").toLowerCase();
    const filename = part.filename || `image.${mimeType.split("/")[1] || "bin"}`;
    let data = part.body.data;
    if (!data && part.body.attachmentId) {
      data = (await this.call<{ data?: string }>(`/messages/${messageId}/attachments/${part.body.attachmentId}`)).data;
    }
    if (data === undefined) return null;
    return { filename, mimeType, data: new Uint8Array(Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64")) };
  }

  async me(): Promise<Person> {
    return { name: await accountName(this.email), email: this.email };
  }

  async list(folder: Folder, search?: string, pageToken?: string, opts?: { everywhere?: boolean }): Promise<ListResult> {
    if (folder === "drafts" && !search) return this.listDrafts(pageToken);
    if (folder === "reminders" && !search) return { threads: [] }; // app/api/threads lists these from the reminders table
    const f = FOLDER_QUERY[folder];
    const qParts = [f.q, search].filter(Boolean).join(" ");
    const res = await this.call<{ threads?: { id: string; historyId?: string }[]; nextPageToken?: string }>("/threads", {
      query: {
        maxResults: "40",
        labelIds: f.labelIds,
        q: qParts || undefined,
        includeSpamTrash: f.includeSpamTrash || (opts?.everywhere && search) ? "true" : undefined,
        pageToken,
      },
    });
    // Only conversations that changed since last time are fetched again (historyId moves on any
    // new message or label change), and a few at a time, to stay inside Gmail's per-second limit.
    const threads = await mapLimit(res.threads || [], 4, (t) => this.summaryOf(t.id, t.historyId));
    return { threads, next: res.nextPageToken };
  }

  private async summaryOf(id: string, historyId?: string): Promise<ThreadSummary> {
    const key = `v2:${this.email}:${id}`; // v2: summaries carry unsubscribable
    const hit = summaryCache.get(key);
    if (hit && historyId && hit.historyId === historyId) return hit.summary;
    const full = await this.call<GThread & { historyId?: string }>(`/threads/${id}`, {
      query: { format: "metadata", metadataHeaders: ["From", "To", "Subject", "Date", "List-Unsubscribe", "List-Id"] },
    });
    const summary = this.summarize(full);
    const h = historyId || full.historyId;
    if (h) summaryCache.set(key, { historyId: h, summary });
    if (summaryCache.size > 5000) summaryCache.delete(summaryCache.keys().next().value!);
    return summary;
  }

  async summaries(ids: string[]): Promise<ThreadSummary[]> {
    const out = await mapLimit(ids, 4, (id) => this.summaryOf(id).catch(() => null));
    return out.filter((t): t is ThreadSummary => !!t && !!t.messageCount);
  }

  async threadMeta(id: string): Promise<ThreadMeta | null> {
    let t: GThread;
    try {
      t = await this.call<GThread>(`/threads/${id}`, { query: { format: "metadata", metadataHeaders: ["From", "To", "Cc", "Subject"] } });
    } catch (e) {
      if (e instanceof HttpError && (e.status === 404 || e.status === 400)) return null;
      throw e;
    }
    // Reminder notes another mail app adds to the thread are left out: they are no one's reply and no one to remind.
    const all = (t.messages || []).filter((m) => !m.labelIds?.includes("DRAFT"));
    const msgs = all.filter((m) => fromMe(m) || !isReminderNote(parsePerson(header(m, "From")).email));
    if (!msgs.length) return null;
    const labels = new Set(all.flatMap((m) => m.labelIds || []));
    if (labels.has("TRASH") && !labels.has("INBOX")) return null;
    return {
      subject: header(msgs[0], "Subject") || "(no subject)",
      inInbox: labels.has("INBOX"),
      messages: msgs.map((m) => ({
        date: Number(m.internalDate || 0),
        fromMe: fromMe(m),
        from: parsePerson(header(m, "From")),
        to: parsePeople(header(m, "To")),
        cc: parsePeople(header(m, "Cc")),
      })),
    };
  }

  private async listDrafts(pageToken?: string): Promise<ListResult> {
    const res = await this.call<{ drafts?: { id: string; message: { id: string; threadId: string } }[]; nextPageToken?: string }>("/drafts", {
      query: { maxResults: "40", pageToken },
    });
    const drafts = await mapLimit(res.drafts || [], 10, async (d) => {
      const m = await this.call<GMessage>(`/messages/${d.message.id}`, {
        query: { format: "metadata", metadataHeaders: ["From", "To", "Subject", "Date"] },
      });
      return { ...this.summarize({ id: m.threadId, messages: [m] }), draftId: d.id };
    });
    return { threads: drafts, next: res.nextPageToken };
  }

  private summarize(t: GThread): ThreadSummary {
    const msgs = t.messages || [];
    // Another mail app's reminder note dates the row (when it came back) but isn't a person or the snippet.
    const note = (m: GMessage) => !fromMe(m) && isReminderNote(parsePerson(header(m, "From")).email);
    const real = msgs.filter((m) => !note(m));
    const last = real[real.length - 1] || msgs[msgs.length - 1];
    const newest = msgs[msgs.length - 1];
    const first = msgs[0];
    const seen = new Map<string, Person>();
    for (const m of real) {
      const isMe = m.labelIds?.includes("SENT");
      const p = isMe ? { name: "me", email: this.email } : parsePerson(header(m, "From"));
      if (!seen.has(p.email)) seen.set(p.email, p);
    }
    const labels = new Set(msgs.flatMap((m) => m.labelIds || []));
    return {
      id: t.id,
      subject: header(first || ({} as GMessage), "Subject") || "(no subject)",
      snippet: decodeEntities(last?.snippet || ""),
      participants: [...seen.values()],
      date: Number(newest?.internalDate || 0),
      unread: labels.has("UNREAD"),
      starred: labels.has("STARRED"),
      inInbox: labels.has("INBOX"),
      spam: (labels.has("SPAM") && !labels.has("INBOX")) || undefined,
      messageCount: msgs.filter((m) => !m.labelIds?.includes("DRAFT")).length || msgs.length,
      hasAttachment: msgs.some((m) => m.payload?.mimeType === "multipart/mixed"),
      lastFromMe: !!last?.labelIds?.includes("SENT"),
      label: autoLabel(labels, msgs.some((m) => !fromMe(m) && !!(header(m, "List-Unsubscribe") || header(m, "List-Id")))),
      unsubscribable: msgs.some((m) => !fromMe(m) && !!header(m, "List-Unsubscribe")),
    };
  }

  async thread(id: string): Promise<Thread> {
    const t = await this.call<GThread>(`/threads/${id}`, { query: { format: "full" } });
    const kept = (t.messages || []).filter((m) => !m.labelIds?.includes("DRAFT"));
    const walked = kept.map((m) => walk(m.payload, { html: "", text: "", attachments: [] }));
    // Invitations whose calendar part was too large to inline are fetched separately.
    const ics = await mapLimit(kept.map((_, i) => i), 4, async (i) => {
      const c = walked[i].calendar;
      if (!c) return "";
      if (c.data) return fromBase64Url(c.data);
      const a = await this.call<{ data?: string }>(`/messages/${kept[i].id}/attachments/${c.attachmentId}`).catch(() => ({ data: "" }));
      return a.data ? fromBase64Url(a.data) : "";
    });
    const messages: Message[] = kept.map((m, i) => {
        const body = walked[i];
        // A calendar part over 1 MB is no real invitation; it isn't read (SEC.2).
        const invite = ics[i] && ics[i].length <= 1_000_000 ? parseInvite(ics[i], this.email) : null;
        const url = (f: FilePart) => attachmentUrl(this.email, m.id, f.partId);
        const linked = linkInlineImages(body.html || `<div style="white-space:pre-wrap">${escapeHtml(body.text)}</div>`, body.attachments, url);
        const html = linked.html;
        return {
          id: m.id,
          threadId: m.threadId,
          from: parsePerson(header(m, "From")),
          to: parsePeople(header(m, "To")),
          cc: parsePeople(header(m, "Cc")),
          bcc: parsePeople(header(m, "Bcc")),
          replyTo: parsePeople(header(m, "Reply-To")),
          subject: header(m, "Subject"),
          date: Number(m.internalDate || 0),
          html: stripPixels(html),
          text: body.text,
          snippet: decodeEntities(m.snippet || ""),
          fromMe: !!m.labelIds?.includes("SENT"),
          messageIdHeader: header(m, "Message-ID") || header(m, "Message-Id"),
          references: header(m, "References"),
          attachments: body.attachments
            .filter((a) => !(invite && /\.ics$/i.test(a.filename)) && !(a.cid && linked.used.has(a.cid)) && a.partId)
            .map((a): Attachment => ({ messageId: m.id, partId: a.partId, attachmentId: a.attachmentId, filename: a.filename, mimeType: a.mimeType, size: a.size, url: url(a) })),
          ...(invite ? { invite } : {}),
          ...(!fromMe(m) && isReminderNote(parsePerson(header(m, "From")).email) ? { reminderNote: true } : {}),
        };
      });
    const labels = new Set((t.messages || []).flatMap((m) => m.labelIds || []));
    return {
      id: t.id,
      subject: messages[0]?.subject || "(no subject)",
      messages,
      starred: labels.has("STARRED"),
      inInbox: labels.has("INBOX"),
      unread: labels.has("UNREAD"),
      label: autoLabel(labels, kept.some((m) => !fromMe(m) && !!(header(m, "List-Unsubscribe") || header(m, "List-Id")))),
      unsubscribable: kept.some((m) => !fromMe(m) && !!header(m, "List-Unsubscribe")),
    };
  }

  async act(ids: string[], action: ThreadAction): Promise<void> {
    const modify = (add: string[], remove: string[]) =>
      mapLimit(ids, 8, (id) =>
        this.call(`/threads/${id}/modify`, { method: "POST", body: JSON.stringify({ addLabelIds: add, removeLabelIds: remove }) }),
      );
    switch (action) {
      case "done": {
        // Done is "handled" wherever it was: out of the Inbox and out of the Follow up folder.
        const follow = await this.ownLabel(FOLLOW_UP_LABEL, false).catch(() => "");
        await modify([], follow ? ["INBOX", follow] : ["INBOX"]);
        break;
      }
      case "undone":
        await modify(["INBOX"], []);
        break;
      case "star":
        await modify(["STARRED"], []);
        break;
      case "unstar":
        await modify([], ["STARRED"]);
        break;
      case "read":
        await modify([], ["UNREAD"]);
        break;
      case "unread":
        await modify(["UNREAD"], []);
        break;
      case "spam":
        await modify(["SPAM"], ["INBOX"]);
        break;
      case "unspam":
        await modify(["INBOX"], ["SPAM"]);
        break;
      case "unsubscribe":
        await modify([await this.unsubLabel()], ["INBOX", "UNREAD"]);
        break;
      case "resubscribe":
        await modify(["INBOX"], [await this.unsubLabel()]);
        break;
      case "followup":
        await modify([await this.ownLabel(FOLLOW_UP_LABEL, true)], ["INBOX"]);
        break;
      case "unfollowup": {
        const id = await this.ownLabel(FOLLOW_UP_LABEL, false);
        if (id) await modify([], [id]);
        break;
      }
      case "trash":
        await mapLimit(ids, 8, (id) => this.call(`/threads/${id}/trash`, { method: "POST" }));
        break;
      case "untrash":
        await mapLimit(ids, 8, (id) => this.call(`/threads/${id}/untrash`, { method: "POST" }));
        break;
    }
  }

  // ---- Deleting forever (lib/forever.ts). These need the https://mail.google.com/ scope; nothing
  // here goes through Trash. The filters come only from lib/forever.ts (groups and rules), never
  // from a request's text. ----

  async scanForCleanup(filter: MailFilter, max: number): Promise<{ rows: CleanupRow[]; count: number; more: boolean }> {
    const { q, includeSpamTrash } = filterQuery(filter);
    const res = await this.call<{ threads?: { id: string }[]; nextPageToken?: string; resultSizeEstimate?: number }>("/threads", {
      query: { q, maxResults: String(Math.min(100, max)), includeSpamTrash: includeSpamTrash ? "true" : undefined },
    });
    const ids = (res.threads || []).map((t) => t.id);
    const rows = await mapLimit(ids, 4, async (id): Promise<CleanupRow | null> => {
      const t = await this.call<GThread>(`/threads/${id}`, { query: { format: "metadata", metadataHeaders: ["From", "Subject"] } }).catch(() => null);
      const msgs = t?.messages || [];
      if (!msgs.length) return null;
      const first = msgs[0];
      return {
        id,
        subject: header(first, "Subject") || "(no subject)",
        from: header(msgs.find((m) => !fromMe(m)) || first, "From"),
        date: Math.max(...msgs.map((m) => Number(m.internalDate || 0))),
        bytes: msgs.reduce((n, m) => n + (m.sizeEstimate || 0), 0),
        messages: msgs.length,
        hasAttachment: msgs.some((m) => m.payload?.mimeType === "multipart/mixed"),
      };
    });
    const kept = rows.filter((r): r is CleanupRow => !!r);
    return { rows: kept, count: Math.max(kept.length, res.resultSizeEstimate || 0), more: !!res.nextPageToken };
  }

  // Whole conversations, gone for good (threads.delete). Returns what was deleted, with the message
  // ids it held (lib/forever-server.ts forgets them too). One already gone counts as deleted.
  async deleteThreadsForever(ids: string[]): Promise<{ threads: string[]; messages: string[] }> {
    const done: string[] = [];
    const messages: string[] = [];
    await mapLimit(ids, 4, async (id) => {
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) return;
      const t = await this.call<GThread>(`/threads/${id}`, { query: { format: "minimal" } }).catch((e) => {
        if (e instanceof HttpError && (e.status === 404 || e.status === 400)) return null;
        throw e;
      });
      if (t) await this.call(`/threads/${id}`, { method: "DELETE" });
      messages.push(...(t?.messages || []).map((m) => m.id));
      done.push(id);
      summaryCache.delete(`v2:${this.email}:${id}`);
    });
    return { threads: done, messages };
  }

  // Every message a filter finds, up to `max`, in batches of 500 (messages.batchDelete takes 1,000),
  // until the time budget runs out. `more`: there is still some left for the next slice.
  async deleteMatchingForever(filter: MailFilter, max: number, budgetMs: number): Promise<{ deleted: number; more: boolean }> {
    const { q, includeSpamTrash } = filterQuery(filter);
    const until = Date.now() + budgetMs;
    let deleted = 0;
    let lastFirst = "";
    for (;;) {
      const want = Math.min(500, max - deleted);
      if (want <= 0) return { deleted, more: true };
      const res = await this.call<{ messages?: { id: string }[]; nextPageToken?: string }>("/messages", {
        query: { q, maxResults: String(want), includeSpamTrash: includeSpamTrash ? "true" : undefined },
      });
      const ids = (res.messages || []).map((m) => m.id);
      if (!ids.length) return { deleted, more: false };
      // The same first message twice means Gmail didn't delete the last batch: stop rather than loop.
      if (ids[0] === lastFirst) throw new HttpError(502, "Gmail didn't delete the last batch. Try again in a minute.");
      lastFirst = ids[0];
      await this.call("/messages/batchDelete", { method: "POST", body: JSON.stringify({ ids }) });
      deleted += ids.length;
      if (!res.nextPageToken && ids.length < want) return { deleted, more: false };
      if (Date.now() > until) return { deleted, more: true };
    }
  }

  private async unsubLabel(): Promise<string> {
    return (await this.ownLabel(UNSUB_LABEL, true))!;
  }

  // One of Sterling's own labels (Unsubscribed, Follow up): looked up once per inbox, made when
  // `create` (else "" when it doesn't exist yet).
  private async ownLabel(name: string, create: boolean): Promise<string> {
    const key = `${this.email}\u0000${name}`;
    const cached = labelIds.get(key);
    if (cached) return cached;
    if (!create && Date.now() - (missingLabels.get(key) || 0) < 10 * 60_000) return ""; // looked 10 min ago: not there
    const { labels = [] } = await this.call<{ labels?: { id: string; name: string }[] }>("/labels");
    let id = labels.find((l) => l.name.toLowerCase() === name.toLowerCase())?.id;
    if (!id && !create) return void missingLabels.set(key, Date.now()), "";
    if (!id) {
      const made = await this.call<{ id: string }>("/labels", {
        method: "POST",
        body: JSON.stringify({ name, labelListVisibility: "labelShow", messageListVisibility: "show" }),
      });
      id = made.id;
    }
    labelIds.set(key, id);
    return id;
  }

  // A user label by name (agent proposals' "label" action): found or made once per inbox, then added
  // to or removed from the conversations.
  async label(ids: string[], name: string, on: boolean): Promise<void> {
    const key = `${this.email}\u0000${name.toLowerCase()}`;
    let id = userLabelIds.get(key);
    if (!id) {
      const { labels = [] } = await this.call<{ labels?: { id: string; name: string }[] }>("/labels");
      id = labels.find((l) => l.name.toLowerCase() === name.toLowerCase())?.id;
      if (!id && !on) return;
      id ||= (await this.call<{ id: string }>("/labels", { method: "POST", body: JSON.stringify({ name, labelListVisibility: "labelShow", messageListVisibility: "show" }) })).id;
      userLabelIds.set(key, id);
    }
    const labelId = id;
    await mapLimit(ids, 8, (t) => this.call(`/threads/${t}/modify`, { method: "POST", body: JSON.stringify(on ? { addLabelIds: [labelId] } : { removeLabelIds: [labelId] }) }));
  }

  // The signature this inbox sends: one written in Sterling Mail, else the one on its latest sent
  // email (some mail apps keep their own signature, not Gmail's), else Gmail's setting. Found ones are
  // cached for a while per inbox.
  async signature(): Promise<InboxSignature> {
    const saved = await getSavedSignature(this.email);
    if (saved !== null) return { html: saved, source: "saved" };
    const hit = signatureCache.get(this.email);
    if (hit && Date.now() - hit.at < (hit.sig.html ? 30 : 5) * 60_000) return hit.sig;
    let html = "";
    let source: InboxSignature["source"] = "none";
    const sent = await this.call<{ messages?: { id: string }[] }>("/messages", { query: { labelIds: ["SENT"], maxResults: "15" } });
    const recent = await mapLimit(sent.messages || [], 4, (m) => this.call<GMessage>(`/messages/${m.id}`, { query: { format: "full" } }).catch(() => null));
    for (const m of recent) {
      if (!m || parsePerson(header(m, "From")).email.toLowerCase() !== this.email.toLowerCase()) continue;
      html = cleanSignature(extractSignature(walk(m.payload, { html: "", text: "", attachments: [] }).html));
      if (html) {
        source = "sent";
        break;
      }
    }
    if (!html) {
      const r = await this.call<{ sendAs?: { sendAsEmail: string; isDefault?: boolean; signature?: string }[] }>("/settings/sendAs").catch(() => ({ sendAs: [] }));
      const list = r.sendAs || [];
      const mine = list.find((x) => x.sendAsEmail.toLowerCase() === this.email.toLowerCase()) || list.find((x) => x.isDefault);
      html = cleanSignature(mine?.signature || "");
      if (html) source = "gmail";
    }
    const sig = { html, source };
    signatureCache.set(this.email, { at: Date.now(), sig });
    return sig;
  }

  async unsubscribeSource(threadId: string): Promise<UnsubSource | null> {
    const t = await this.call<GThread>(`/threads/${threadId}`, { query: { format: "full" } });
    const msgs = (t.messages || []).filter((m) => !m.labelIds?.includes("SENT") && !m.labelIds?.includes("DRAFT") && !isReminderNote(parsePerson(header(m, "From")).email));
    const m = msgs[msgs.length - 1];
    if (!m) return null;
    const label = await this.unsubLabel();
    const body = walk(m.payload, { html: "", text: "", attachments: [] });
    return {
      from: parsePerson(header(m, "From")),
      subject: header(m, "Subject"),
      listUnsubscribe: header(m, "List-Unsubscribe"),
      listUnsubscribePost: header(m, "List-Unsubscribe-Post"),
      listId: header(m, "List-Id"),
      html: body.html || body.text,
      queued: (t.messages || []).some((x) => x.labelIds?.includes(label)),
    };
  }

  async send(mime: string, threadId?: string, draftId?: string): Promise<{ id: string; threadId: string }> {
    if (draftId) {
      // Sending through the draft keeps Gmail's own threading and removes the draft in one step.
      await this.saveDraft(mime, threadId, draftId);
      return this.call<{ id: string; threadId: string }>("/drafts/send", { method: "POST", body: JSON.stringify({ id: draftId }) });
    }
    const sent = await this.callRaw<{ id: string; threadId: string }>("/messages/send", "POST", mime, (raw) => ({ raw, threadId }));
    // Sent to one of the owner's own addresses, Gmail labels it INBOX too: our own mail stays out of the Inbox.
    await this.fileOutOfInbox([sent.id]).catch(() => 0);
    return sent;
  }

  async sendSeparately(m: SeparateSend, threadId?: string, draftId?: string): Promise<SeparateResult> {
    // 1. File the clean copy in Sent ourselves, so the Sent copy never holds a tracker.
    const filed = await this.callRaw<{ id: string; threadId: string }>("/messages", "POST", m.clean, (raw) => ({ raw, threadId, labelIds: ["SENT"] }), { internalDateSource: "dateHeader" });

    // 2. One SMTP submission per recipient through Gmail's own servers, signed in as the user.
    //    The envelope names one recipient; the headers still show the real To and Cc.
    const transport = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { type: "OAuth2", user: this.email, accessToken: await accessToken(this.email) },
    });
    const delivered: string[] = [];
    const failed: { rcpt: string; error: string }[] = [];
    try {
      for (const c of m.copies) {
        try {
          await transport.sendMail({ envelope: { from: this.email, to: [c.rcpt] }, raw: c.mime });
          delivered.push(c.rcpt);
        } catch (e) {
          // Never retried automatically: a retry after an unclear failure could deliver twice.
          failed.push({ rcpt: c.rcpt, error: e instanceof Error ? e.message : String(e) });
        }
      }
    } finally {
      transport.close();
    }

    if (draftId) await this.deleteDraft(draftId).catch(() => undefined);
    // Gmail normally drops a second message with an existing Message-ID; count any it kept, and file
    // every copy it left in the Inbox (a copy to one of the owner's own addresses) out of it. Never deleted.
    const extra = await this.fileOwnCopies(m.messageId, filed.id).catch(() => 0);
    return { id: filed.id, threadId: filed.threadId, delivered, failed, extraSentCopies: extra };
  }

  private async fileOwnCopies(messageId: string, keepId: string): Promise<number> {
    const res = await this.call<{ messages?: { id: string }[] }>("/messages", {
      query: { q: `rfc822msgid:${messageId.replace(/[<>]/g, "")}`, maxResults: "50" },
    });
    const ids = [...new Set([keepId, ...(res.messages || []).map((x) => x.id)])];
    const copies = await mapLimit(ids, 4, (id) => this.call<GMessage>(`/messages/${id}`, { query: { format: "minimal" } }));
    await this.modifyMessages(copiesToFile(copies), [], ["INBOX"]);
    return extraSentCopies(copies, keepId);
  }

  private async fileOutOfInbox(ids: string[]): Promise<number> {
    const copies = await mapLimit(ids, 4, (id) => this.call<GMessage>(`/messages/${id}`, { query: { format: "minimal" } }));
    const filed = copiesToFile(copies);
    await this.modifyMessages(filed, [], ["INBOX"]);
    return filed.length;
  }

  private async modifyMessages(ids: string[], add: string[], remove: string[]): Promise<void> {
    await mapLimit(ids, 4, (id) => this.call(`/messages/${id}/modify`, { method: "POST", body: JSON.stringify({ addLabelIds: add, removeLabelIds: remove }) }));
  }

  // Ids only for both lists (cheap), then metadata for the conversations in both.
  // Slow and patient on purpose: Gmail throttles a mailbox's sustained thread reads well below its
  // stated quota, and a big Inbox has hundreds to read. One read at a time, about four a second; a
  // refusal waits and tries again; when the time budget or Gmail's patience runs out, `next` says
  // where to carry on (the page calls again from there).
  async sentInInbox(from = 0, budgetMs = 80_000): Promise<SentInInboxPage> {
    const stopAt = Date.now() + budgetMs;
    const patient = async <T>(fn: () => Promise<T>): Promise<T> => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await fn();
        } catch (e) {
          if (!(e instanceof HttpError && e.status === 429) || attempt >= 2 || Date.now() + 8000 > stopAt) throw e;
          await new Promise((r) => setTimeout(r, 8000));
        }
      }
    };
    const ids = async (query: Record<string, string | string[] | undefined>) => {
      const out: string[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < 20; page++) {
        const r = await patient(() => this.call<{ threads?: { id: string }[]; nextPageToken?: string }>("/threads", { query: { ...query, maxResults: "500", pageToken } }));
        out.push(...(r.threads || []).map((t) => t.id));
        if (!(pageToken = r.nextPageToken)) break;
      }
      return out;
    };
    const both = inboxWithSent(await ids({ labelIds: ["INBOX"] }), await ids({ labelIds: ["SENT"] }));
    const threads: SentInInbox[] = [];
    let i = Math.max(0, from);
    for (; i < both.length; i++) {
      if (Date.now() > stopAt) break;
      const started = Date.now();
      let t: GThread;
      try {
        t = await patient(() => this.call<GThread>(`/threads/${both[i]}`, { query: { format: "metadata", metadataHeaders: ["From", "Subject"] } }));
      } catch (e) {
        if (e instanceof HttpError && e.status === 429) break; // carry on from here next time
        if (e instanceof HttpError && (e.status === 404 || e.status === 400)) continue;
        throw e;
      }
      const msgs = (t.messages || []).filter((m) => !m.labelIds?.includes("DRAFT"));
      if (msgs.length && msgs.some((m) => m.labelIds?.includes("INBOX"))) {
        threads.push({
          id: both[i],
          subject: header(msgs[0], "Subject") || "(no subject)",
          messages: msgs.map((m) => ({
            date: Number(m.internalDate || 0),
            fromMe: fromMe(m),
            ...(!fromMe(m) && isReminderNote(parsePerson(header(m, "From")).email) ? { reminderNote: true } : {}),
          })),
        });
      }
      const wait = 250 - (Date.now() - started);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    return { threads, next: i < both.length ? i : null, total: both.length };
  }

  async saveDraft(mime: string, threadId?: string, draftId?: string): Promise<{ draftId: string; messageId: string; threadId?: string }> {
    const meta = (raw?: string) => ({ ...(draftId ? { id: draftId } : {}), message: { ...(raw ? { raw } : {}), threadId } });
    type Saved = { id: string; message?: { id: string; threadId?: string } };
    const d = draftId ? await this.callRaw<Saved>(`/drafts/${draftId}`, "PUT", mime, meta) : await this.callRaw<Saved>("/drafts", "POST", mime, meta);
    return { draftId: d.id, messageId: d.message?.id || "", threadId: d.message?.threadId };
  }

  async getDraft(draftId: string): Promise<DraftData> {
    const d = await this.call<{ message: GMessage }>(`/drafts/${draftId}`, { query: { format: "full" } });
    const body = walk(d.message.payload, { html: "", text: "", attachments: [] });
    const raw = draftBodyHtml(body.html, body.text);
    // Files stay where they are (the draft's message) until it is saved again or sent.
    const used = new Set([...raw.matchAll(/\bsrc=["']cid:([^"']+)["']/gi)].map((m) => m[1].toLowerCase()));
    const url = (f: FilePart) => attachmentUrl(this.email, d.message.id, f.partId);
    const files = body.attachments.filter((f) => f.partId);
    const attachments: OutgoingFile[] = files.map((f, i) => {
      const inline = !!f.cid && used.has(f.cid.toLowerCase());
      const id = inline ? f.cid.replace(/[^A-Za-z0-9._@-]/g, "_").slice(0, 100) : `g${i}-${f.partId}`;
      return { id, filename: f.filename, mimeType: f.mimeType, size: f.size, inline, source: { kind: "gmail", messageId: d.message.id, partId: f.partId } };
    });
    const html = cidToComposer(raw, (cid) => {
      const f = files.find((x) => x.cid && x.cid.toLowerCase() === cid.toLowerCase());
      return f ? url(f) : null;
    }).replace(/data-sm-cid="([^"]+)"/g, (_m, id: string) => `data-sm-cid="${id.replace(/[^A-Za-z0-9._@-]/g, "_").slice(0, 100)}"`);
    return {
      to: parsePeople(header(d.message, "To")),
      cc: parsePeople(header(d.message, "Cc")),
      bcc: parsePeople(header(d.message, "Bcc")),
      subject: header(d.message, "Subject"),
      html,
      threadId: d.message.threadId,
      inReplyTo: header(d.message, "In-Reply-To"),
      references: header(d.message, "References"),
      attachments,
    };
  }

  async deleteDraft(draftId: string): Promise<void> {
    await this.call(`/drafts/${draftId}`, { method: "DELETE" });
  }

  // The mailbox study: 100 conversations of the last `days` per page, headers only (no bodies),
  // two at a time and paced (lib/pace.ts) so it uses at most half of Gmail's per-user minute and
  // the Inbox the owner just opened still loads.
  async studyPage(days: number, pageToken?: string): Promise<StudyPage> {
    const res = await this.call<{ threads?: { id: string }[]; nextPageToken?: string }>("/threads", {
      query: { maxResults: "100", q: `newer_than:${Math.max(1, Math.round(days))}d -in:chats`, pageToken },
    });
    const me = this.email.toLowerCase();
    const threads = await pacedMap(res.threads || [], 2, STUDY_GAP_MS, async (t): Promise<StudyThread | null> => {
      const full = await this.call<GThread>(`/threads/${t.id}`, {
        query: { format: "metadata", metadataHeaders: ["From", "To", "Cc", "List-Id", "List-Unsubscribe"] },
      }).catch(() => null);
      const msgs = (full?.messages || []).filter((m) => !m.labelIds?.includes("DRAFT"));
      if (!msgs.length) return null;
      const labels = new Set(msgs.flatMap((m) => m.labelIds || []));
      return {
        id: t.id,
        inInbox: labels.has("INBOX"),
        starred: labels.has("STARRED"),
        labelled: [...labels].some((l) => l.startsWith("Label_")),
        messages: msgs.map((m) => {
          const from = parsePerson(header(m, "From"));
          return {
            date: Number(m.internalDate || 0),
            fromMe: fromMe(m) || from.email.toLowerCase() === me,
            from: from.email.toLowerCase(),
            fromName: from.name,
            to: [...parsePeople(header(m, "To")), ...parsePeople(header(m, "Cc"))].map((p) => p.email.toLowerCase()),
            unread: !!m.labelIds?.includes("UNREAD"),
            listId: header(m, "List-Id").slice(0, 200),
            unsubscribable: !!header(m, "List-Unsubscribe"),
          };
        }),
      };
    });
    return { threads: threads.filter((t): t is StudyThread => !!t), next: res.nextPageToken };
  }

  // The profile's material (lib/identity.ts): the owner's own sent mail, or recent personal mail from
  // others (no promotions, social, updates or forums), newest first, as plain text without quotes.
  async textSample(kind: "sent" | "others", days: number, max: number, to?: string): Promise<TextSample[]> {
    const d = Math.max(1, Math.round(days));
    const only = to && /^[^\s"()<>]+@[^\s"()<>]+$/.test(to) ? ` to:${to}` : "";
    const q = kind === "sent" ? `in:sent newer_than:${d}d${only}` : `-in:sent -in:chats -in:drafts -category:promotions -category:social -category:updates -category:forums newer_than:${d}d`;
    const ids: string[] = [];
    let pageToken: string | undefined;
    while (ids.length < max) {
      const res = await this.call<{ messages?: { id: string }[]; nextPageToken?: string }>("/messages", { query: { q, maxResults: String(Math.min(100, max - ids.length)), pageToken } });
      ids.push(...(res.messages || []).map((m) => m.id));
      if (!res.nextPageToken) break;
      pageToken = res.nextPageToken;
    }
    return this.textsById(ids.slice(0, max));
  }

  async textsById(ids: string[]): Promise<TextSample[]> {
    const me = this.email.toLowerCase();
    const out = await mapLimit(ids, 4, async (id): Promise<TextSample | null> => {
      const m = await this.call<GMessage>(`/messages/${id}`, { query: { format: "full" } }).catch(() => null);
      if (!m || m.labelIds?.includes("DRAFT")) return null;
      const w = walk(m.payload, { html: "", text: "", attachments: [] });
      // Gmail marks the quote and the signature in HTML; plain text falls back to ownWords alone.
      const html = w.html ? w.html.split(/<div[^<>]*class=["'][^"'<>]*gmail_(?:quote|signature)[^"']*["']/i)[0] : "";
      const text = ownWords(html ? htmlToText(html) : w.text).slice(0, MAX_TEXT * 2);
      const from = parsePerson(header(m, "From"));
      return {
        id: m.id || id,
        date: Number(m.internalDate || 0),
        fromMe: fromMe(m) || from.email.toLowerCase() === me,
        from: from.email.toLowerCase(),
        fromName: from.name,
        to: [...parsePeople(header(m, "To")), ...parsePeople(header(m, "Cc"))].map((p) => p.email.toLowerCase()),
        subject: header(m, "Subject"),
        text,
      };
    });
    return out.filter((x): x is TextSample => !!x);
  }

  async userLabels(): Promise<string[]> {
    const { labels = [] } = await this.call<{ labels?: { name: string; type?: string }[] }>("/labels");
    return labels.filter((l) => l.type === "user").map((l) => l.name);
  }

  async historyId(): Promise<string> {
    return String((await this.call<{ historyId?: string }>("/profile")).historyId || "");
  }

  // Gmail push (lib/gmailpush.ts): Gmail publishes to the Pub/Sub `topic` when the Inbox changes.
  // A new call replaces the inbox's watch; it lasts 7 days, so it is renewed every day.
  async watch(topic: string): Promise<{ historyId: string; expiration: number }> {
    const r = await this.call<{ historyId?: string | number; expiration?: string | number }>("/watch", {
      method: "POST",
      body: JSON.stringify({ topicName: topic, labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" }),
    });
    return { historyId: String(r.historyId || ""), expiration: Number(r.expiration || 0) };
  }

  async stopWatch(): Promise<void> {
    await this.call("/stop", { method: "POST" });
  }

  // What changed since `since` (users.history.list), up to 5 pages of 500. Gmail keeps about a week
  // of history; an older mark answers 404, and the caller starts again from now.
  async history(since: string): Promise<{ records: HistoryRecord[]; historyId: string } | null> {
    const records: HistoryRecord[] = [];
    let pageToken: string | undefined;
    let historyId = since;
    for (let page = 0; page < 5; page++) {
      let res: { history?: HistoryRecord[]; nextPageToken?: string; historyId?: string };
      try {
        res = await this.call("/history", {
          query: { startHistoryId: since, maxResults: "500", historyTypes: ["messageAdded", "labelAdded", "labelRemoved"], pageToken },
        });
      } catch (e) {
        if (e instanceof HttpError && e.status === 404) return null;
        throw e;
      }
      records.push(...(res.history || []));
      historyId = res.historyId || historyId;
      if (!res.nextPageToken) break;
      pageToken = res.nextPageToken;
    }
    return { records, historyId };
  }
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}
