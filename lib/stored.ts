// Which stored columns hold mail content or secrets, and how each is written and read (docs/ROADMAP.md
// F.5; the format and keys are lib/crypt.ts). Every module that stores one of these goes through the
// codec here, so a row never holds an email's text, a profile or a token in the clear:
// - pending_sends: the email (payload, final_payload), the owner's edits (review_diff), each earlier version
//   (history, one sealed entry per version, so REVISE_SQL's `history || $5` still appends), their note.
// - agent_proposal_items: params (a reply's text), the thread snapshot, the agent's original (proposed).
// - ai_jobs: the job's input (the prompt with the mail), meta (triage candidates) and result.
// - mail_profile.profile: each key (identity, voice, persona, kinds) sealed on its own, so the
//   `profile || jsonb_build_object(key, $3)` upserts still merge one key.
// - scheduled_sends: the email waiting to go (payload) and why one didn't (error).
// - google_accounts refresh and access tokens, ai_providers keys, zoom_connections tokens (UI.24).
// jsonb columns keep their type (the ciphertext is a jsonb string), so no migration is needed, and rows
// written before F.5 read as they are. Nothing filters on these columns in SQL.
// Pure apart from rekeyOwner(), which takes the query function as an argument (tested on PGlite).

import {
  keyIdOf,
  keyring,
  openFields,
  openJson,
  openJsonArray,
  openText,
  rekeyFields,
  rekeyJson,
  rekeyJsonArray,
  rekeyText,
  sealJson,
  sealJsonArray,
  sealText,
  storedForm,
  type Keyring,
} from "./crypt.ts";

// ── pending_sends ────────────────────────────────────────────────────────────────────────────────
export const pendingIn = {
  mail: (m: unknown, ring?: Keyring) => sealJson(m, ring)!,
  json: (v: unknown, ring?: Keyring) => sealJson(v, ring), // final_payload, review_diff (null stays null)
  history: (entries: unknown[], ring?: Keyring) => sealJsonArray(entries, ring),
  note: (s: string, ring?: Keyring) => sealText(s, ring),
};

type PendingStored = { payload: unknown; final_payload?: unknown; review_diff?: unknown; history?: unknown; note?: string | null };
export function pendingOut<M, D, H>(r: PendingStored, ring?: Keyring): { mail: M; finalMail: M | null; diff: D | null; history: H[]; note: string } {
  return {
    mail: openJson<M>(r.payload, ring) as M,
    finalMail: openJson<M>(r.final_payload, ring),
    diff: openJson<D>(r.review_diff, ring),
    history: openJsonArray<H>(r.history, ring),
    note: openText(r.note, ring),
  };
}

// ── scheduled_sends (Send later, lib/sendlater.ts) ─────────────────────────────────────────────
export const scheduledIn = {
  mail: (m: unknown, ring?: Keyring) => sealJson(m, ring)!,
  error: (s: string | null, ring?: Keyring) => (s ? sealText(s, ring) : null),
};
export function scheduledOut<M>(r: { payload: unknown; error?: string | null }, ring?: Keyring): { mail: M; error: string } {
  return { mail: openJson<M>(r.payload, ring) as M, error: r.error ? openText(r.error, ring) : "" };
}

// ── agent_proposal_items ─────────────────────────────────────────────────────────────────────────
export const itemIn = {
  json: (v: unknown, ring?: Keyring) => sealJson(v, ring), // params, thread, proposed
};
type ItemStored = { params?: unknown; thread?: unknown; proposed?: unknown };
export function itemOut<P, T, O>(r: ItemStored, ring?: Keyring): { params: P | null; thread: T | null; proposed: O | null } {
  return { params: openJson<P>(r.params, ring), thread: openJson<T>(r.thread, ring), proposed: openJson<O>(r.proposed, ring) };
}

// ── ai_jobs ──────────────────────────────────────────────────────────────────────────────────────
export const jobIn = {
  json: (v: unknown, ring?: Keyring) => sealJson(v, ring), // input, meta, result
};
export const jobOut = <T,>(v: unknown, ring?: Keyring) => openJson<T>(v, ring);

// ── mail_profile ─────────────────────────────────────────────────────────────────────────────────
// The value of one profile key, for `jsonb_build_object(key, $3::jsonb)`.
export const profileIn = (v: unknown, ring?: Keyring) => sealJson(v, ring)!;
export const profileOut = (v: unknown, ring?: Keyring) => openFields(v, ring);

// ── Tokens and keys (lib/auth.ts encryptToken / decryptToken) ────────────────────────────────────
// The short-lived Google access token sits next to the refresh token; plain ones from before read as they are.
export const accessIn = (s: string, ring?: Keyring) => sealText(s, ring);
export const accessOut = (s: string | null, ring?: Keyring) => (s ? openText(s, ring) : null);

// ── Re-keying (POST /api/rekey) ──────────────────────────────────────────────────────────────────
// Every sealed column, how it is stored, and the rows that belong to one owner ($1).
type Kind = "text" | "json" | "array" | "fields";
type Table = { table: string; key: string[]; cols: [string, Kind][]; owner: string };
export const SEALED_TABLES: Table[] = [
  {
    table: "google_accounts",
    key: ["email"],
    cols: [["refresh_token_enc", "text"], ["access_token", "text"]],
    owner: "email = $1 or email in (select account_email from account_links where owner_email = $1)",
  },
  { table: "ai_providers", key: ["owner_email", "provider"], cols: [["key_enc", "text"]], owner: "owner_email = $1" },
  { table: "zoom_connections", key: ["owner_email"], cols: [["access_token", "text"], ["refresh_token_enc", "text"]], owner: "owner_email = $1" },
  {
    table: "pending_sends",
    key: ["id"],
    cols: [["payload", "json"], ["final_payload", "json"], ["review_diff", "json"], ["history", "array"], ["note", "text"]],
    owner: "owner_email = $1",
  },
  { table: "scheduled_sends", key: ["id"], cols: [["payload", "json"], ["error", "text"]], owner: "owner_email = $1" },
  {
    table: "agent_proposal_items",
    key: ["id"],
    cols: [["params", "json"], ["thread", "json"], ["proposed", "json"]],
    owner: "proposal_id in (select id from agent_proposals where owner_email = $1)",
  },
  { table: "ai_jobs", key: ["id"], cols: [["input", "json"], ["meta", "json"], ["result", "json"]], owner: "owner_email = $1" },
  { table: "mail_profile", key: ["owner_email", "account_email"], cols: [["profile", "fields"]], owner: "owner_email = $1" },
];

const REKEY: Record<Kind, (v: unknown, ring: Keyring) => string | null> = {
  text: (v, ring) => rekeyText(v as string | null, ring),
  json: rekeyJson,
  array: rekeyJsonArray,
  fields: rekeyFields,
};

// What a stored value is written with now: a key id, "plain", or null when empty.
function kidsOf(v: unknown, kind: Kind): string[] {
  if (v === null || v === undefined || v === "") return [];
  if (kind === "text") return [keyIdOf(v) ?? "plain"];
  const s = storedForm(v);
  const one = (x: unknown) => keyIdOf(x) ?? "plain";
  if (kind === "array") return Array.isArray(s) ? s.map(one) : [one(s)];
  if (kind === "fields") return s && typeof s === "object" && !Array.isArray(s) ? Object.values(s).map(one) : [one(s)];
  return [one(s)];
}

export type RekeyReport = {
  current: string; // the key id new values use
  values: Record<string, number>; // stored values per key id ("plain": not encrypted yet)
  changed: number; // values rewritten with the current key (0 on a dry run)
  pending: number; // values still not on the current key after this run
  done: boolean; // false: the time ran out; run it again
};

type Run = (text: string, params: unknown[]) => Promise<Record<string, unknown>[]>;

// Rewrites one owner's sealed values with the newest key (and encrypts plain ones from before F.5),
// a page at a time inside `budgetMs`. Each row is written with one conditional update that only lands
// if the row still holds what was read, so a change made meanwhile is never overwritten. `dryRun`
// only counts.
export async function rekeyOwner(run: Run, owner: string, opts: { dryRun?: boolean; budgetMs?: number; ring?: Keyring; page?: number } = {}): Promise<RekeyReport> {
  const ring = opts.ring ?? keyring();
  const until = Date.now() + (opts.budgetMs ?? 40_000);
  const page = opts.page ?? 200;
  const report: RekeyReport = { current: ring.current, values: {}, changed: 0, pending: 0, done: true };
  for (const t of SEALED_TABLES) {
    const cols = [...t.key, ...t.cols.map(([c]) => c)];
    for (let offset = 0; ; offset += page) {
      if (Date.now() > until) return { ...report, done: false };
      const rows = await run(`select ${cols.join(", ")} from ${t.table} where ${t.owner} order by ${t.key.join(", ")} limit ${page} offset ${offset}`, [owner]);
      for (const r of rows) {
        const sets: string[] = [];
        const params: unknown[] = t.key.map((k) => r[k]);
        const where = t.key.map((k, i) => `${k} = $${i + 1}`);
        let behind = 0;
        for (const [c, kind] of t.cols) {
          for (const kid of kidsOf(r[c], kind)) report.values[kid] = (report.values[kid] || 0) + 1;
          const next = REKEY[kind](r[c], ring);
          if (next === null) continue;
          const n = kidsOf(r[c], kind).filter((k) => k !== ring.current).length;
          report.pending += n;
          if (opts.dryRun) continue;
          behind += n;
          const cast = kind === "text" ? "" : "::jsonb";
          sets.push(`${c} = $${params.push(next)}${cast}`);
          where.push(kind === "text" ? `${c} = $${params.push(r[c])}` : `${c} = $${params.push(JSON.stringify(storedForm(r[c])))}::jsonb`);
        }
        if (!sets.length) continue;
        const done = await run(`update ${t.table} set ${sets.join(", ")} where ${where.join(" and ")} returning 1`, params);
        if (done.length) report.changed += behind;
        else report.done = false; // changed meanwhile: the next run takes it
      }
      if (rows.length < page) break;
    }
  }
  if (!opts.dryRun) report.pending = Math.max(0, report.pending - report.changed);
  return report;
}

// A row as "Export my data" gives it to its owner: sealed columns decrypted (lib/accountdata.ts).
// Columns the export leaves out (tokens, keys) are dropped before this, so they never open here.
export function openRow(table: string, row: Record<string, unknown>, ring?: Keyring): Record<string, unknown> {
  const t = SEALED_TABLES.find((x) => x.table === table);
  if (!t) return row;
  const out = { ...row };
  for (const [c, kind] of t.cols) {
    if (!(c in out)) continue;
    const v = out[c];
    out[c] = kind === "text" ? openText(v as string | null, ring) : kind === "array" ? openJsonArray(v, ring) : kind === "fields" ? openFields(v, ring) : openJson(v, ring);
  }
  return out;
}
