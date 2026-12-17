import "server-only";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { asSystem, withAccount } from "./scope.ts";
import { classifyOpen, SEND_GRACE_MS } from "./tracking.ts";
import { TRACKED_SQL } from "./mailboxes.ts";
import { displayName } from "./mime.ts";
import type { ClickEvent, OpenEvent, Person, ReadStatus, Snippet } from "./types.ts";

export function newId(bytes = 12): string {
  return randomBytes(bytes).toString("base64url");
}

// ---------- Snippets ----------

type SnippetRow = { id: string; name: string; subject: string; body_html: string; sends: number; opened: string | number; updated_at: string | Date };

function toSnippet(r: SnippetRow): Snippet {
  return {
    id: r.id,
    name: r.name,
    subject: r.subject,
    bodyHtml: r.body_html,
    sends: Number(r.sends),
    opened: Number(r.opened || 0),
    updatedAt: new Date(r.updated_at).getTime(),
  };
}

export async function listSnippets(): Promise<Snippet[]> {
  const rows = await q<SnippetRow>(
    `select s.*, (
       select count(distinct t.gmail_message_id) from tracked_messages t
       where t.snippet_ids @> jsonb_build_array(s.id)
         and exists (select 1 from open_events o where o.tracked_id = t.id)
     ) as opened
     from snippets s order by lower(s.name)`,
  );
  return rows.map(toSnippet);
}

export async function saveSnippet(input: { id?: string; name: string; subject?: string; bodyHtml: string; source?: string }): Promise<Snippet> {
  const id = input.id || newId(9);
  const rows = await q<SnippetRow>(
    `insert into snippets (id, name, subject, body_html, source) values ($1, $2, $3, $4, $5)
     on conflict (id) do update set name = excluded.name, subject = excluded.subject, body_html = excluded.body_html, updated_at = now()
     returning *, 0 as opened`,
    [id, input.name.trim() || "Untitled snippet", input.subject || "", input.bodyHtml, input.source || "manual"],
  );
  return toSnippet(rows[0]);
}

export async function deleteSnippet(id: string): Promise<void> {
  await q("delete from snippets where id = $1", [id]);
}

// Import keeps one snippet per name: a re-import updates the body instead of duplicating it.
export async function importSnippets(items: { name: string; subject?: string; bodyHtml: string; source?: string }[]): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;
  for (const it of items) {
    if (!it.name?.trim() || !it.bodyHtml?.trim()) continue;
    const existing = await q<{ id: string }>("select id from snippets where lower(name) = lower($1)", [it.name.trim()]);
    await saveSnippet({ id: existing[0]?.id, name: it.name, subject: it.subject, bodyHtml: it.bodyHtml, source: it.source || "import" });
    if (existing[0]) updated++;
    else created++;
  }
  return { created, updated };
}

// ---------- Tracking ----------

// One row per recipient: each recipient's copy has its own tracker, so an open names the person.
export async function recordSend(t: {
  gmailMessageId: string;
  gmailThreadId: string;
  subject: string;
  snippetIds: string[];
  links: string[];
  account: string;
  copies: { trackedId: string; recipient: Person }[];
}): Promise<void> {
  for (const c of t.copies) {
    await q(
      `insert into tracked_messages (id, gmail_message_id, gmail_thread_id, subject, recipients, snippet_ids, links, account_email)
       values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8)`,
      [c.trackedId, t.gmailMessageId, t.gmailThreadId, t.subject, JSON.stringify([c.recipient]), JSON.stringify(t.snippetIds), JSON.stringify(t.links), t.account],
    );
  }
  // A snippet's send count goes up once per email, however many recipients it had.
  if (t.snippetIds.length && t.copies.length) await q("update snippets set sends = sends + 1 where id = any($1::text[])", [t.snippetIds]);
}

// The pixel and the click route come from recipients, not from a sign-in: the send is found across
// accounts and the event is written in its account (lib/scope.ts).
export async function recordOpen(trackedId: string, ua: string, ip: string): Promise<"logged" | "ignored" | "unknown"> {
  const rows = await asSystem("tracking", () => q<{ sent_at: string | Date; account_id: string }>("select sent_at, account_id from tracked_messages where id = $1", [trackedId]));
  if (!rows[0]) return "unknown";
  const c = classifyOpen(ua);
  if (c.ignore || Date.now() - new Date(rows[0].sent_at).getTime() < SEND_GRACE_MS) return "ignored";
  await withAccount(rows[0].account_id, () => q("insert into open_events (tracked_id, device, client, user_agent, ip) values ($1, $2, $3, $4, $5)", [
    trackedId,
    c.device,
    c.client,
    ua.slice(0, 500),
    ip.slice(0, 64),
  ]));
  return "logged";
}

// Returns the link to forward to, or null when the id or index is unknown. Scanners and the
// sender's own browser are forwarded but not counted.
export async function recordClick(trackedId: string, index: number, ua: string, ip: string, count: boolean): Promise<string | null> {
  const rows = await asSystem("tracking", () => q<{ links: string[] | string; account_id: string }>("select links, account_id from tracked_messages where id = $1", [trackedId]));
  if (!rows[0]) return null;
  const links = (typeof rows[0].links === "string" ? JSON.parse(rows[0].links) : rows[0].links) as string[];
  const url = links[index];
  if (!url) return null;
  const c = classifyOpen(ua);
  if (count && !c.ignore) {
    await withAccount(rows[0].account_id, () => q("insert into link_clicks (tracked_id, link_index, url, device, client, user_agent, ip) values ($1, $2, $3, $4, $5, $6, $7)", [
      trackedId,
      index,
      url,
      c.device,
      c.client,
      ua.slice(0, 500),
      ip.slice(0, 64),
    ]));
  }
  return url;
}

type TrackedRow = {
  id: string;
  gmail_message_id: string;
  gmail_thread_id: string;
  recipients: Person[] | string;
  sent_at: string | Date;
};
type OpenRow = { tracked_id: string; opened_at: string | Date; device: OpenEvent["device"]; client: string; user_agent: string };

// `inboxes`: the ones the caller may see (their own and the inboxes they linked); sends from any other
// inbox are never shown, whatever thread id is asked for (C17). Sends from before several inboxes have none.
export async function readStatusByMessage(threadIds: string[], inboxes: string[]): Promise<Record<string, ReadStatus>> {
  if (!threadIds.length || !inboxes.length) return {};
  const tracked = await q<TrackedRow>(TRACKED_SQL, [threadIds, inboxes]);
  if (!tracked.length) return {};
  const opens = await q<OpenRow>(
    "select tracked_id, opened_at, device, client, user_agent from open_events where tracked_id = any($1::text[]) order by opened_at desc",
    [tracked.map((t) => t.id)],
  );
  const clicks = await q<{ tracked_id: string; clicked_at: string | Date; url: string; device: ClickEvent["device"]; client: string }>(
    "select tracked_id, clicked_at, url, device, client from link_clicks where tracked_id = any($1::text[]) order by clicked_at desc",
    [tracked.map((t) => t.id)],
  );
  const out: Record<string, ReadStatus> = {};
  for (const t of tracked) {
    const recipients = (typeof t.recipients === "string" ? JSON.parse(t.recipients) : t.recipients) as Person[];
    const who = recipients[0] ? displayName(recipients[0]) : "Recipient";
    const status = (out[t.gmail_message_id] ??= { trackedId: t.id, sentAt: new Date(t.sent_at).getTime(), recipients: [], opens: [], clicks: [], copies: [] });
    const myClicks = clicks
      .filter((c) => c.tracked_id === t.id)
      .map((c) => ({ clickedAt: new Date(c.clicked_at).getTime(), url: c.url, device: c.device, client: c.client, who }));
    status.clicks.push(...myClicks);
    const mine = opens
      .filter((o) => o.tracked_id === t.id)
      .map((o) => ({ openedAt: new Date(o.opened_at).getTime(), device: o.device, client: o.client, who, ua: o.user_agent }));
    status.recipients.push(...recipients);
    status.opens.push(...mine);
    if (recipients[0]) status.copies.push({ trackedId: t.id, recipient: recipients[0], opens: mine.length, clicks: myClicks.length });
  }
  for (const st of Object.values(out)) {
    st.opens.sort((x, y) => y.openedAt - x.openedAt);
    st.clicks.sort((x, y) => y.clickedAt - x.clickedAt);
  }
  return out;
}

// For list rows: opens of the latest tracked email in each thread, across all its recipients.
export async function readStatusByThread(threadIds: string[]): Promise<Record<string, { opens: number; lastOpenAt: number | null; clicks: number }>> {
  if (!threadIds.length) return {};
  const rows = await q<{ gmail_thread_id: string; opens: string | number; last_open: string | Date | null; clicks: string | number }>(
    `with latest as (
       select distinct on (gmail_thread_id) gmail_thread_id, gmail_message_id
       from tracked_messages where gmail_thread_id = any($1::text[])
       order by gmail_thread_id, sent_at desc
     )
     select l.gmail_thread_id,
       (select count(*) from open_events o join tracked_messages t on t.id = o.tracked_id where t.gmail_message_id = l.gmail_message_id) as opens,
       (select max(o.opened_at) from open_events o join tracked_messages t on t.id = o.tracked_id where t.gmail_message_id = l.gmail_message_id) as last_open,
       (select count(*) from link_clicks c join tracked_messages t on t.id = c.tracked_id where t.gmail_message_id = l.gmail_message_id) as clicks
     from latest l`,
    [threadIds],
  );
  return Object.fromEntries(
    rows.map((r) => [r.gmail_thread_id, { opens: Number(r.opens), lastOpenAt: r.last_open ? new Date(r.last_open).getTime() : null, clicks: Number(r.clicks) }]),
  );
}

// A signature written in Sterling Mail for one inbox. null: none saved, so the one found in the
// inbox's sent mail (or Gmail's setting) is used. "" means the writer chose no signature.
export async function getSavedSignature(account: string): Promise<string | null> {
  const rows = await q<{ html: string }>("select html from signatures where account_email = $1", [account.toLowerCase()]);
  return rows.length ? rows[0].html : null;
}

export async function saveSignature(account: string, html: string | null): Promise<void> {
  if (html === null) {
    await q("delete from signatures where account_email = $1", [account.toLowerCase()]);
    return;
  }
  await q(
    "insert into signatures (account_email, html) values ($1, $2) on conflict (account_email) do update set html = excluded.html, updated_at = now()",
    [account.toLowerCase(), html],
  );
}
