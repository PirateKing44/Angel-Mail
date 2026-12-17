// Examples by similarity (docs/ROADMAP.md M2.6, MODELS 5): for each draft, 5–10 of the owner's own
// sent replies to mail like this one, found by embedding. The index keeps only vectors and Gmail
// message ids, never text: the replies themselves are fetched from Gmail when a draft is written
// (MailProvider.textsById), so there is no copy of anyone's Sent folder here. Per owner and inbox,
// deleted with the account (lib/datamap.ts). Without an embedding model (`ai.embeddings` in
// angel.config.ts, off by default) nothing here runs and Draft for me picks its examples exactly
// as before (lib/voice.ts pickExamples).
//
// The vectors are a plain float array (float32, base64) with cosine in code rather than pgvector: it
// needs no extension on Neon or PGlite, and the index is bounded (MAX_VECTORS per inbox, about 1.4 MB
// at 256 dimensions), so scoring it in code stays cheap. Pure: packing, cosine, the pick, the SQL.

import type { TextSample } from "./identity.ts";

export const EMBED_DIMS = 256; // asked for where the provider lets us choose (OpenAI, Gemini)
export const MAX_VECTORS = 1000; // per inbox and model, newest kept
export const INDEX_DAYS = 365; // sent mail looked at when indexing
export const INDEX_PER_RUN = 200; // new sent emails embedded per run at most
export const EMBED_BATCH = 50;
export const SIMILAR_MIN = 5; // fewer similar replies than this: fall back to pickExamples
export const SIMILAR_MAX = 10;
export const SIMILAR_TO_PERSON = 3; // of those, replies to this very person first
export const MIN_SCORE = 0.2;
const EMBED_CHARS = 2000;

// What a sent email is embedded as (its subject and the owner's own words), and what the incoming
// email is: the same shape, so "a reply to mail like this" is near "this mail". Never stored.
export const embedText = (subject: string, text: string) => `${subject.trim()}\n\n${text.trim()}`.slice(0, EMBED_CHARS);

export function packVector(v: ArrayLike<number>): string {
  const f = Float32Array.from(v);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString("base64");
}
export function unpackVector(s: string): Float32Array {
  const b = Buffer.from(s, "base64");
  const out = new Float32Array(Math.floor(b.byteLength / 4));
  for (let i = 0; i < out.length; i++) out[i] = b.readFloatLE(i * 4);
  return out;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export type VectorRow = { message_id: string; vec: string; sent_at: number };

// The ids of the most similar stored replies, best first, above MIN_SCORE.
export function topSimilar(query: ArrayLike<number>, rows: VectorRow[], k = SIMILAR_MAX * 2): { id: string; score: number }[] {
  return rows
    .map((r) => ({ id: r.message_id, score: cosine(query, unpackVector(r.vec)) }))
    .filter((x) => x.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

// The examples for one draft: up to SIMILAR_TO_PERSON replies to this person (newest first), then the
// most similar replies, SIMILAR_MAX in all; null when too few similar ones were found, so the caller
// uses pickExamples exactly as before. `similar` comes in best first.
export function pickSimilarExamples(toPerson: TextSample[], similar: TextSample[]): TextSample[] | null {
  const seen = new Set<string>();
  const ok = (m: TextSample) => {
    const t = m.text.trim();
    const key = m.id || t.slice(0, 200);
    if (t.length < 20 || seen.has(key) || seen.has(t.slice(0, 200))) return false;
    seen.add(key);
    seen.add(t.slice(0, 200));
    return true;
  };
  const sim = similar.filter(ok);
  if (sim.length < SIMILAR_MIN) return null;
  const mine = [...toPerson].sort((a, b) => b.date - a.date).filter(ok).slice(0, SIMILAR_TO_PERSON);
  return [...mine, ...sim].slice(0, SIMILAR_MAX);
}

// ── Table (migration 6 voice_bible, lib/migrations.ts) ──────────────────────────────────────────────────────

// Vectors and ids only: no subject, no text, no addresses other than the owner's and the inbox.
export const SENT_VECTORS_SCHEMA = `
create table if not exists sent_vectors (
  owner_email text not null,
  account_email text not null,
  message_id text not null,
  model text not null,
  dims integer not null,
  vec text not null,
  sent_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (owner_email, account_email, model, message_id)
);
create index if not exists sent_vectors_recent on sent_vectors (owner_email, account_email, model, sent_at);
`;

// $1 owner, $2 inbox, $3 model, $4 Gmail ids (text[]): which are already in.
export const KNOWN_IDS_SQL = `select message_id from sent_vectors where owner_email = $1 and account_email = $2 and model = $3 and message_id = any($4::text[])`;
// $1 owner, $2 inbox, $3 model, $4 id, $5 dims, $6 vector, $7 sent at (ms).
export const SAVE_VECTOR_SQL = `insert into sent_vectors (owner_email, account_email, model, message_id, dims, vec, sent_at)
  values ($1, $2, $3, $4, $5, $6, to_timestamp($7::double precision / 1000))
  on conflict (owner_email, account_email, model, message_id) do nothing`;
// The newest MAX_VECTORS stay. $1 owner, $2 inbox, $3 model.
export const TRIM_VECTORS_SQL = `delete from sent_vectors where owner_email = $1 and account_email = $2 and model = $3 and message_id not in (
  select message_id from sent_vectors where owner_email = $1 and account_email = $2 and model = $3 order by sent_at desc limit ${MAX_VECTORS})`;
// $1 owner, $2 inbox, $3 model.
export const LIST_VECTORS_SQL = `select message_id, vec, (extract(epoch from sent_at) * 1000)::double precision as sent_at from sent_vectors
  where owner_email = $1 and account_email = $2 and model = $3 order by sent_at desc limit ${MAX_VECTORS}`;
