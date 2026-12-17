import "server-only";
import { q } from "./db.ts";
import { config } from "./config.ts";
import { log } from "./log.ts";
import { embed } from "./llm.ts";
import { profileIn, profileOut } from "./stored.ts";
import { profileSetSql } from "./habits.ts";
import { VOICE_DEFAULT, VOICE_OFF } from "./ai.ts";
import { voiceChoice, voiceChoices } from "./aikeys.ts";
import { mailboxFor, type MailProvider } from "./mail.ts";
import { stillOwns } from "./accounts.ts";
import { withAccount } from "./scope.ts";
import { getPersona } from "./learning.ts";
import { recentDecisions } from "./pending.ts";
import { planSkill, runSkill } from "./skillrun.ts";
import { linkRun, serverHost } from "./skillhost.ts";
import { voiceSkill, type VoiceInput, type VoiceOutput } from "./skills/voice.ts";
import { VOICE_NEW, VOICE_SENT, VOICE_SENT_DAYS, editsFrom, mergeKinds, nextKinds, voiceDue, voiceKindsMaterial, voiceWorth, type VoiceKinds } from "./voicekinds.ts";
import { edition } from "./editionserver.ts";
import type { TextSample } from "./identity.ts";
import {
  EMBED_BATCH,
  EMBED_DIMS,
  INDEX_DAYS,
  INDEX_PER_RUN,
  KNOWN_IDS_SQL,
  LIST_VECTORS_SQL,
  SAVE_VECTOR_SQL,
  SIMILAR_MAX,
  SIMILAR_MIN,
  TRIM_VECTORS_SQL,
  embedText,
  packVector,
  topSimilar,
  type VectorRow,
} from "./similar.ts";

// The voice bible's server side (docs/ROADMAP.md M2.6): the voice profile per kind of contact
// (lib/voicekinds.ts, the `voice` skill) stored in mail_profile.profile.kinds, and the similarity
// index of the owner's sent replies (lib/similar.ts, vectors and Gmail ids only). The profile is on by
// itself (UI.22) wherever a model can write it, until the owner switches it off in Settings → AI
// connections; the index is off until `ai.embeddings` names an embedding model in angel.config.ts. The scheduled task
// `voice` (lib/scheduler.ts voiceTask) keeps both up to date; Draft for me reads them.

// ── The voice profile per kind ───────────────────────────────────────────────────────────────────

export async function getKinds(owner: string, account: string): Promise<VoiceKinds | null> {
  const r = await q<{ profile: unknown }>("select profile from mail_profile where owner_email = $1 and account_email = $2", [owner, account]);
  const k = (profileOut(r[0]?.profile) as { kinds?: VoiceKinds } | null)?.kinds;
  return k && typeof k === "object" && Array.isArray(k.kinds) ? k : null;
}

export async function saveKinds(owner: string, account: string, v: VoiceKinds): Promise<void> {
  await q(profileSetSql("kinds"), [owner, account, profileIn(v)]);
}

export type VoiceBuild = { status: "off" | "fresh" | "quiet" | "saved" | "refused" | "failed"; reason?: string; version?: number; kinds?: number };

// Builds (or rebuilds, once a week) the profile for one inbox on the model the owner picked. The
// route is planned before any mail is read; a failed run keeps the profile there was.
// The voice skill's input for one inbox: the owner's own sent replies, what they changed in drafts
// they sent since the last version (review_diff), and the earlier profile. Shared with the agent
// engine (MCP build_voice_profile, lib/skilltools.ts).
export async function voiceInputFor(owner: string, account: string, box: MailProvider, prev: VoiceKinds | null, now: number): Promise<VoiceInput> {
  const me = await box.me();
  // The first version reads the last half year; an update only what was sent since the one before.
  const days = prev ? Math.max(1, Math.ceil((now - prev.at) / 86400_000)) : VOICE_SENT_DAYS;
  const [persona, read, decided] = await Promise.all([getPersona(owner, account, me.name), box.textSample("sent", days, prev ? VOICE_NEW : VOICE_SENT), recentDecisions(owner, account, 50)]);
  const sent = prev ? read.filter((m) => m.date > prev.at) : read;
  const edits = editsFrom(
    decided.filter((p) => p.status === "sent").map((p) => ({ to: (p.finalMail || p.mail).to[0]?.email || "", diff: p.diff, at: p.decidedAt || 0 })),
    prev?.at || 0,
  );
  const contacts = [...new Set([...sent.flatMap((m) => m.to), ...(prev?.kinds.flatMap((k) => k.covers.contacts) || [])])];
  return { material: voiceKindsMaterial({ name: persona.name, sent, edits, previous: prev }), contacts, emailsRead: sent.length, edits: edits.length, now };
}

// A checked answer of the voice skill as the inbox's next version.
export async function storeVoice(owner: string, account: string, prev: VoiceKinds | null, out: VoiceOutput, meta: { at: number; model: string; emailsRead: number; edits: number }): Promise<VoiceKinds> {
  const v = nextKinds(prev, prev ? mergeKinds(prev.kinds, out.kinds) : out.kinds, { ...meta, changes: out.changes });
  await saveKinds(owner, account, v);
  return v;
}

export async function buildVoice(owner: string, account: string, box: MailProvider, opts: { choice?: string; force?: boolean; now?: number } = {}): Promise<VoiceBuild> {
  const choice = opts.choice ?? (await voiceChoice(owner));
  if (choice === VOICE_OFF) return { status: "off" };
  const now = opts.now ?? Date.now();
  const prev = await getKinds(owner, account);
  if (!opts.force && !voiceDue(prev, now)) return { status: "fresh", version: prev?.version };
  let read = { emailsRead: 0, edits: 0 };
  // Planned before any mail is read: with nothing to write it on, nothing is.
  const host = serverHost();
  const route = await planSkill(voiceSkill, owner, { host, account, choice });
  if (!route.plan.ok) return { status: "refused", reason: route.plan.reason };
  if (!route.plan.attempts.some((a) => a.engine === "api" || a.engine === "gateway")) return { status: "refused", reason: "Only a model builds the voice profile for now" };
  let ready: VoiceInput | null = null;
  if (prev && !opts.force) {
    ready = await voiceInputFor(owner, account, box, prev, now);
    if (!voiceWorth(prev, { edits: ready.edits, sent: ready.emailsRead, now })) return { status: "quiet", version: prev.version };
  }
  const load = async (): Promise<VoiceInput> => {
    const i = ready ?? (await voiceInputFor(owner, account, box, prev, now));
    read = { emailsRead: i.emailsRead, edits: i.edits };
    return i;
  };
  const r = await runSkill(voiceSkill, owner, load, { host, account, choice, route });
  if (r.kind === "answer") {
    const v = await storeVoice(owner, account, prev, r.value, { at: now, model: r.label, ...read });
    await linkRun(r.runId, { items: v.kinds.length, outcome: "saved" });
    return { status: "saved", version: v.version, kinds: v.kinds.length };
  }
  if (r.kind === "refused") return { status: "refused", reason: r.reason };
  if (r.kind === "failed") {
    log.warn("voice profile failed", { account, reason: r.reason.slice(0, 200) });
    return { status: "failed", reason: r.reason };
  }
  return { status: "refused", reason: "Only a model builds the voice profile for now" };
}

// ── The similarity index ─────────────────────────────────────────────────────────────────────────

export const embeddingModel = () => config().ai.embeddings;

// Embeds the owner's sent replies not in the index yet (ids and vectors only), then keeps the newest
// MAX_VECTORS. The first run looks back a year; later ones only at the last two weeks.
export async function indexSent(owner: string, account: string, box: MailProvider): Promise<{ indexed: number }> {
  const model = embeddingModel();
  if (!model) return { indexed: 0 };
  const have = await q<{ n: number }>("select count(*)::integer as n from sent_vectors where owner_email = $1 and account_email = $2 and model = $3", [owner, account, model]);
  const first = !have[0]?.n;
  const sent = (await box.textSample("sent", first ? INDEX_DAYS : 14, first ? INDEX_PER_RUN : 100)).filter((m) => m.id && m.text.trim().length >= 20);
  if (!sent.length) return { indexed: 0 };
  const known = new Set((await q<{ message_id: string }>(KNOWN_IDS_SQL, [owner, account, model, sent.map((m) => m.id!)])).map((r) => r.message_id));
  const fresh = sent.filter((m) => !known.has(m.id!));
  let indexed = 0;
  for (let i = 0; i < fresh.length; i += EMBED_BATCH) {
    const batch = fresh.slice(i, i + EMBED_BATCH);
    const { vectors } = await embed(owner, model, batch.map((m) => embedText(m.subject, m.text)), EMBED_DIMS);
    for (const [j, m] of batch.entries()) {
      await q(SAVE_VECTOR_SQL, [owner, account, model, m.id!, vectors[j].length, packVector(vectors[j]), m.date]);
      indexed++;
    }
  }
  if (indexed) await q(TRIM_VECTORS_SQL, [owner, account, model]);
  return { indexed };
}

// The owner's own sent replies most like `query` (the email being answered), fetched from the mail
// provider by id, best first. Null when there is no embedding model, no index yet, too few
// matches or anything fails: Draft for me then picks its examples as before.
export async function similarSent(owner: string, account: string, box: MailProvider, query: string): Promise<TextSample[] | null> {
  const model = embeddingModel();
  if (!model || !box.textsById || !query.trim()) return null;
  try {
    const rows = await q<VectorRow>(LIST_VECTORS_SQL, [owner, account, model]);
    if (rows.length < SIMILAR_MIN) return null;
    const { vectors } = await embed(owner, model, [query], EMBED_DIMS);
    const top = topSimilar(vectors[0], rows.map((r) => ({ ...r, sent_at: Number(r.sent_at) })), SIMILAR_MAX * 2);
    if (top.length < SIMILAR_MIN) return null;
    const texts = await box.textsById(top.map((t) => t.id));
    const order = new Map(top.map((t, i) => [t.id, i]));
    return texts.filter((m) => m.id && order.has(m.id)).sort((a, b) => order.get(a.id!)! - order.get(b.id!)!);
  } catch (e) {
    log.warn("similar examples", { account, error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    return null;
  }
}

// ── The scheduled task (lib/scheduler.ts voiceTask) ──────────────────────────────────────────────

// Every studied inbox: the similarity index when an embedding model is set, and the voice profile
// when it is due and worth it (voiceWorth), unless the owner switched it off. A few side by side, within
// `budgetMs`; the next day picks up the rest.
const VOICE_AT_ONCE = 4;
export async function keepVoiceBible(budgetMs = 240_000): Promise<{ inboxes: number; built: number; indexed: number; failed: number }> {
  const until = Date.now() + budgetMs;
  const chosen = await voiceChoices();
  const embeddings = !!embeddingModel();
  const out = { inboxes: 0, built: 0, indexed: 0, failed: 0 };
  const rows = await q<{ owner_email: string; account_id: string; account_email: string }>("select owner_email, account_id, account_email from mail_study order by owner_email, account_email");
  // Only for an owner who may sign in and use the app (lib/edition.ts), asked once each.
  const may = new Map<string, Promise<boolean>>();
  const mayRun = (owner: string) => {
    if (!may.has(owner)) may.set(owner, (async () => (await edition().signIn.session(owner)) && (await edition().access(owner)).ok)().catch(() => false));
    return may.get(owner)!;
  };
  const one = async (r: (typeof rows)[number]) => {
    const choice = chosen.get(r.owner_email) ?? VOICE_DEFAULT;
    if (choice === VOICE_OFF && !embeddings) return;
    // In the inbox's own account (lib/scope.ts), and only while it is still the owner's (C13).
    await withAccount(r.account_id, async () => {
      if (!(await mayRun(r.owner_email)) || !(await stillOwns(r.owner_email, r.account_email))) return;
      out.inboxes++;
      const box = await mailboxFor(r.owner_email, r.account_email);
      if (embeddings) out.indexed += (await indexSent(r.owner_email, r.account_email, box)).indexed;
      const b = await buildVoice(r.owner_email, r.account_email, box, { choice });
      if (b.status === "saved") out.built++;
      if (b.status === "failed") out.failed++;
    });
  };
  const queue = [...rows];
  const line = async () => {
    for (let r = queue.shift(); r && Date.now() < until; r = queue.shift()) {
      const row = r;
      await one(row).catch((e) => {
        out.failed++;
        log.error("voice task", e, { account: row.account_email });
      });
    }
  };
  await Promise.all(Array.from({ length: VOICE_AT_ONCE }, line));
  return out;
}
