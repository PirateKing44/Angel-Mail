import "server-only";
import { ownWordsOnly } from "./errors.ts";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { withAccount } from "./scope.ts";
import { isDemo } from "./auth.ts";
import { stillOwns } from "./accounts.ts";
import { mailboxFor, type MailProvider, type UnsubSource } from "./mail.ts";
import { buildMime } from "./mime.ts";
import { bodyUnsubscribeLinks, parseListUnsubscribe, readUnsubPage } from "./unsubparse.ts";
import { safeFetch } from "./safefetch.ts";
import type { Unsubscribe } from "./types.ts";
import type { Browser } from "puppeteer-core";

// ⌘D (or ⌘U): a real unsubscribe, the way the sender offers it, never a filter. In order of preference:
//   1. one-click (RFC 8058): one POST to the sender's own unsubscribe URL;
//   2. mailto: an "unsubscribe" email from this inbox to the sender's unsubscribe address;
//   3. the unsubscribe page: opened once; if it confirms, done; if it wants a button pressed, the
//      request goes to status "agent" and Sterling's headless browser presses the sender's own
//      unsubscribe / confirm button straight away (lib/unsubclick.ts). A page it can't finish is
//      tried once more by the daily cron, then marked failed with the reason; agents can still
//      work it through the MCP queue, and the owner has "Open page" / "I did it".
// The thread is marked Done and filed under Unsubscribed straight away; the work starts a few
// seconds later so Undo (Z) can still cancel it.

export const UNDO_GRACE_MS = 6000;
// Automatic attempts at a page before it is marked failed.
export const AUTO_TRIES = 2;

type Row = {
  id: string;
  account_email: string;
  thread_id: string;
  sender_email: string;
  sender_name: string;
  subject: string;
  status: Unsubscribe["status"];
  method: Unsubscribe["method"];
  url: string;
  detail: string;
  auto_tries: number;
  created_at: string | Date;
  updated_at: string | Date;
};

const toUnsub = (r: Row): Unsubscribe => ({
  id: r.id,
  account: r.account_email,
  threadId: r.thread_id,
  sender: { name: r.sender_name, email: r.sender_email },
  subject: r.subject,
  status: r.status,
  method: r.method,
  url: r.url,
  detail: r.detail,
  createdAt: new Date(r.created_at).getTime(),
  updatedAt: new Date(r.updated_at).getTime(),
});

export async function createUnsubscribe(owner: string, account: string, threadId: string): Promise<string> {
  const id = randomBytes(9).toString("base64url");
  await q("insert into unsubscribes (id, owner_email, account_email, thread_id) values ($1, $2, $3, $4)", [id, owner, account, threadId]);
  return id;
}

async function update(id: string, f: Partial<{ status: string; method: string; url: string; detail: string; sender_email: string; sender_name: string; subject: string; list_id: string }>) {
  const keys = Object.keys(f) as (keyof typeof f)[];
  if (!keys.length) return;
  await q(`update unsubscribes set ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() where id = $1`, [id, ...keys.map((k) => f[k] ?? "")]);
}

export async function listUnsubscribes(owner: string, opts: { status?: Unsubscribe["status"]; account?: string; limit?: number } = {}): Promise<Unsubscribe[]> {
  const where = ["owner_email = $1"];
  const params: unknown[] = [owner];
  if (opts.status) where.push(`status = $${params.push(opts.status)}`);
  if (opts.account) where.push(`account_email = $${params.push(opts.account.toLowerCase())}`);
  const rows = await q<Row>(`select * from unsubscribes where ${where.join(" and ")} order by created_at desc limit ${Math.min(opts.limit || 100, 200)}`, params);
  return rows.map(toUnsub);
}

export async function getUnsubscribe(owner: string, id: string): Promise<Unsubscribe | null> {
  const rows = await q<Row>("select * from unsubscribes where owner_email = $1 and id = $2", [owner, id]);
  return rows[0] ? toUnsub(rows[0]) : null;
}

// An agent (or the owner, by "manual") reports back on a page that needed a click.
export async function finishUnsubscribe(owner: string, id: string, ok: boolean, note: string, by: "agent" | "manual" = "agent"): Promise<Unsubscribe | null> {
  const u = await getUnsubscribe(owner, id);
  if (!u) return null;
  await update(id, { status: ok ? "done" : "failed", method: u.method === "link" || u.method === "auto" || !u.method ? by : u.method, detail: note.slice(0, 500) || (ok ? "Unsubscribed by an agent on the sender's page." : "The agent couldn't unsubscribe.") });
  return getUnsubscribe(owner, id);
}

// ---------- the work ----------

export async function runUnsubscribe(owner: string, id: string): Promise<Unsubscribe | null> {
  const u = await getUnsubscribe(owner, id);
  if (!u || u.status !== "working") return u;
  let box: MailProvider;
  let src: UnsubSource | null;
  try {
    box = await mailboxFor(owner, u.account || undefined);
    src = await box.unsubscribeSource(u.threadId);
  } catch (e) {
    await update(id, { status: "failed", detail: `Couldn't read the email: ${ownWordsOnly(e)}` });
    return getUnsubscribe(owner, id);
  }
  if (!src) {
    await update(id, { status: "none", detail: "No email from a sender in this thread." });
    return getUnsubscribe(owner, id);
  }
  await update(id, { sender_email: src.from.email, sender_name: src.from.name, subject: src.subject.slice(0, 300), list_id: src.listId.slice(0, 300) });
  if (!src.queued) {
    await update(id, { status: "cancelled", detail: "Undone before it started." });
    return getUnsubscribe(owner, id);
  }

  const header = parseListUnsubscribe(src.listUnsubscribe, src.listUnsubscribePost);
  const links = [...new Set([...header.https, ...bodyUnsubscribeLinks(src.html)])];
  const notes: string[] = [];

  if (isDemo()) {
    const method = header.oneClick ? "one_click" : header.mailto ? "email" : links.length ? "agent" : "";
    await update(id, method === "agent" ? { status: "agent", method: "link", url: links[0], detail: "Demo: the page needs a click." } : method ? { status: "done", method, detail: "Demo: unsubscribed." } : { status: "none", detail: "This email has no unsubscribe option." });
    if (method === "agent") return autoClick(owner, id);
    return getUnsubscribe(owner, id);
  }

  // 1. One-click.
  if (header.oneClick) {
    try {
      const r = await safeFetch(header.oneClick, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } });
      if (r.status >= 200 && r.status < 300) {
        await update(id, { status: "done", method: "one_click", detail: `The sender confirmed the one-click unsubscribe (${new URL(header.oneClick).hostname}).` });
        return getUnsubscribe(owner, id);
      }
      notes.push(`One-click returned ${r.status}.`);
    } catch (e) {
      notes.push(`One-click failed: ${(e as Error).message}`);
    }
  }

  // 2. Unsubscribe by email.
  if (header.mailto) {
    try {
      const me = await box.me();
      await box.send(buildMime({ from: me, to: [{ name: "", email: header.mailto.to }], cc: [], bcc: [], subject: header.mailto.subject, html: `<p>${header.mailto.body.replace(/</g, "&lt;")}</p>` }));
      await update(id, { status: "done", method: "email", detail: `Sent "${header.mailto.subject}" to ${header.mailto.to} from ${me.email}.${notes.length ? ` ${notes.join(" ")}` : ""}` });
      return getUnsubscribe(owner, id);
    } catch (e) {
      notes.push(`Unsubscribe email failed: ${(e as Error).message}`);
    }
  }

  // 3. The sender's unsubscribe page.
  for (const link of links.slice(0, 2)) {
    try {
      const r = await safeFetch(link);
      const read = r.status < 400 ? readUnsubPage(r.html) : "unclear";
      if (read === "done") {
        await update(id, { status: "done", method: "link", detail: `The sender's page confirmed it (${new URL(r.finalUrl).hostname}).` });
        return getUnsubscribe(owner, id);
      }
      await update(id, { status: "agent", method: "link", url: link, detail: [...notes, read === "needs_click" ? "The sender's page needs a button pressed." : `The sender's page didn't confirm (HTTP ${r.status}).`].join(" ") });
      return autoClick(owner, id);
    } catch (e) {
      notes.push(`Page failed: ${(e as Error).message}`);
    }
  }

  await update(id, links.length || header.mailto || header.oneClick
    ? { status: links.length ? "agent" : "failed", method: links.length ? "link" : "", url: links[0] || "", detail: notes.join(" ") || "Couldn't unsubscribe." }
    : { status: "none", detail: "This email has no unsubscribe link or header. Nothing to click." });
  return links.length ? autoClick(owner, id) : getUnsubscribe(owner, id);
}

// ---------- pressing the button on the sender's page ----------

// One automatic attempt on an item waiting for a click. Only rows the owner queued with ⌘D ever reach
// status "agent", and the claim (one conditional update) keeps two runs off the same row.
export async function autoClick(owner: string, id: string, browser?: Browser): Promise<Unsubscribe | null> {
  const claimed = await q<Row>(
    "update unsubscribes set auto_tries = auto_tries + 1, auto_at = now(), updated_at = now() where id = $1 and owner_email = $2 and status = 'agent' and url <> '' and auto_tries < $3 returning *",
    [id, owner, AUTO_TRIES],
  );
  const row = claimed[0];
  if (!row) return getUnsubscribe(owner, id);
  const u = toUnsub(row);
  if (isDemo()) {
    await update(id, { status: "done", method: "auto", detail: `Demo: pressed "Unsubscribe" on the sender's page (${new URL(u.url).hostname}); it confirmed.` });
    return getUnsubscribe(owner, id);
  }
  const { clickUnsubscribe, openBrowser } = await import("./unsubclick.ts");
  let own: Browser | null = null;
  try {
    const b = browser || (own = await openBrowser());
    const r = await clickUnsubscribe(b, u.url, u.account);
    if (r.ok) await update(id, { status: "done", method: "auto", detail: r.note });
    else if (r.final || row.auto_tries >= AUTO_TRIES) await update(id, { status: "failed", detail: r.note });
    else await update(id, { detail: `Tried automatically: ${r.note} Trying again within a day.` });
  } catch (e) {
    const msg = (e as Error).message.split("\n")[0].slice(0, 200);
    await update(id, row.auto_tries >= AUTO_TRIES ? { status: "failed", detail: `The automatic click failed: ${msg}` } : { detail: `Tried automatically: ${msg}. Trying again within a day.` });
  } finally {
    await own?.close().catch(() => {});
  }
  return getUnsubscribe(owner, id);
}

// The daily cron: every item still waiting for a click whose last automatic try was over 20 hours
// ago (or never happened), across owners, sharing one browser, until the time budget runs out.
export async function runClickQueue(opts: { budgetMs: number }): Promise<{ done: number; failed: number; waiting: number }> {
  const until = Date.now() + opts.budgetMs;
  const rows = await q<Row & { owner_email: string; account_id: string }>(
    "select * from unsubscribes where status = 'agent' and url <> '' and auto_tries < $1 and (auto_at is null or auto_at < now() - interval '20 hours') order by created_at limit 40",
    [AUTO_TRIES],
  );
  const tally = { done: 0, failed: 0, waiting: 0 };
  if (!rows.length) return tally;
  const { openBrowser } = await import("./unsubclick.ts");
  const browser = isDemo() ? undefined : await openBrowser();
  try {
    for (const r of rows) {
      if (Date.now() > until) break;
      // In the item's own account (lib/scope.ts).
      const u = await withAccount(r.account_id, async () => {
        if (await stillOwns(r.owner_email, r.account_email || r.owner_email)) return autoClick(r.owner_email, r.id, browser);
        // Looked at today, so it doesn't hold a place in the queue.
        await q("update unsubscribes set auto_at = now() where id = $1", [r.id]);
        return null;
      });
      if (u?.status === "done") tally.done++;
      else if (u?.status === "failed") tally.failed++;
      else tally.waiting++;
    }
  } finally {
    await browser?.close().catch(() => {});
  }
  return tally;
}
