import "server-only";
import { profileIn, profileOut } from "./stored.ts";
import { q } from "./db.ts";
import { HttpError } from "./auth.ts";
import { getIdentity, writtenByAgent, personaFor } from "./learning.ts";
import { ownWords } from "./identity.ts";
import { textToHtml } from "./replydraft.ts";
import type { MailProvider } from "./mail.ts";
import { listWorkers } from "./workers.ts";
import { offlineMessage } from "./jobs.ts";
import { profileSetSql } from "./habits.ts";
import { draftChoice } from "./aikeys.ts";
import { SkillCheckError, planSkill, runSkill } from "./skillrun.ts";
import { serverHost } from "./skillhost.ts";
import { checkDraft, draftSources, draftSkill, type Draft, type DraftInput } from "./skills/draft.ts";
import { factcheckSkill, MAX_PROMISES } from "./skills/factcheck.ts";
import { settleOpen, type FactSources } from "./factcheck.ts";
import { decrypt, encrypt } from "./crypt.ts";
import { log } from "./log.ts";
import { DRAFT_DEFAULT } from "./ai.ts";
import { getKinds, similarSent } from "./voicebible.ts";
import { kindFor, kindSection } from "./voicekinds.ts";
import { embedText, pickSimilarExamples } from "./similar.ts";
import { EXAMPLES_GENERAL, EXAMPLES_TO_PERSON, VOICE_DRAFT_SCHEMA, cleanVoice, pickExamples, type DraftAsk, type DraftMode, type VoiceFile } from "./voice.ts";

// Draft for me (lib/voice.ts): the voice file per inbox (mail_profile.profile.voice), the material for
// Claude, and who writes it: Claude Code in the Mac app or on a worker (free on the owner's plan), the
// API, or the demo's stand-in. Returns text for the composer; never saves or sends anything itself.
// Every answer goes through the same checks (M2.5, lib/skills/draft.ts checkDraft: format, then
// facts and promises) before it is shown, whoever wrote it; promises code couldn't settle get one
// yes-or-no model pass when a model is set up (settleDraft), else they are bracketed. The voice
// bible's newer parts (M2.6, lib/voicebible.ts) join the prompt only once configured: the profile
// for this kind of contact, and examples chosen by similarity.

export async function getVoice(owner: string, account: string): Promise<VoiceFile> {
  const r = await q<{ profile: unknown }>("select profile from mail_profile where owner_email = $1 and account_email = $2", [owner, account]);
  const p = profileOut(r[0]?.profile) as { voice?: VoiceFile };
  return p?.voice && typeof p.voice.text === "string" ? p.voice : { text: "", at: 0 };
}

export async function saveVoice(owner: string, account: string, text: unknown): Promise<VoiceFile> {
  const voice: VoiceFile = { text: cleanVoice(text), at: Date.now() };
  await q(
    profileSetSql("voice"),
    [owner, account, profileIn(voice)],
  );
  return voice;
}

export type DraftRequest = { mode: DraftMode; threadId?: string; to: { name: string; email: string }[]; subject: string; notes: string };
export type DraftResult = { text: string; html: string; unsure: string[]; model: string; costUsd: number; examples: number; usedVoice: boolean; aiDraftRunId?: string };
// What Claude needs, for whoever runs it (the Mac app, a Mac drafter, or the API here). `check` is
// what the fact check counts as support, sealed, for the Mac app to send back with its answer.
export type Prepared = { system: string; prompt: string; schema: typeof VOICE_DRAFT_SCHEMA; examples: number; usedVoice: boolean; ownerName: string; ask: DraftAsk; input: DraftInput; check?: string };

export async function prepareDraft(owner: string, account: string, box: MailProvider, req: DraftRequest): Promise<Prepared> {
  const thread = req.threadId ? await box.thread(req.threadId).catch(() => null) : null;
  const messages = (thread?.messages || []).filter((m) => !m.reminderNote);
  const ask: DraftAsk = {
    mode: req.mode,
    to: req.to,
    subject: req.subject,
    notes: req.notes,
    thread: messages.map((m) => ({ from: m.from.name ? `${m.from.name} <${m.from.email}>` : m.from.email, fromMe: m.fromMe, date: m.date, text: ownWords(m.text || "") })),
  };
  // Whose voice to match first: the person this goes to, else whoever wrote last.
  const lastTheirs = [...messages].reverse().find((m) => !m.fromMe);
  const person = (req.to[0]?.email || lastTheirs?.from.email || "").toLowerCase();
  // What similar replies are looked for by (only with an embedding model): the email being answered.
  const query = lastTheirs ? embedText(lastTheirs.subject || req.subject, ownWords(lastTheirs.text || "")) : embedText(req.subject, req.notes);
  const [persona, identity, voice, toPerson, general, kinds, similar] = await Promise.all([
    personaFor(owner, account, box),
    getIdentity(owner, account),
    getVoice(owner, account),
    person ? box.textSample("sent", 365, EXAMPLES_TO_PERSON, person).catch(() => []) : Promise.resolve([]),
    box.textSample("sent", 90, EXAMPLES_GENERAL + 4).catch(() => []),
    getKinds(owner, account).catch(() => null),
    similarSent(owner, account, box, query),
  ]);
  const unverified = await writtenByAgent(owner, account, identity).catch(() => true);
  const kind = kindFor(kinds, [...req.to.map((p) => p.email), lastTheirs?.from.email || ""]);
  const input: DraftInput = {
    ask,
    examples: (similar && pickSimilarExamples(toPerson, similar)) || pickExamples(toPerson, general),
    person,
    now: Date.now(),
    writer: { name: persona.name, about: persona.about, context: persona.context, style: identity?.style || "", facts: (identity?.facts || []).map((f) => f.fact), voice: voice.text, ...(unverified ? { unverified: true } : {}), ...(kind ? { kind: kindSection(kind, persona.name) } : {}) },
    usedVoice: !!voice.text,
    account,
  };
  const p = draftSkill.prompt!(input);
  return { system: p.system, prompt: p.user, schema: VOICE_DRAFT_SCHEMA, examples: input.examples.length, usedVoice: input.usedVoice, ownerName: persona.name, ask, input, check: sealCheck(draftSources(input), persona.name) };
}

// The fact check's sources for the Mac app's round trip: sealed with the server's key, so the
// browser only carries them back.
type CheckToken = { sources: FactSources; name: string };
// No token when the fact check is off (`ai.factCheck`): finish then runs the format check only.
const sealCheck = (sources: FactSources | null, name: string) => (sources ? encrypt(JSON.stringify({ sources, name } satisfies CheckToken)) : undefined);
export function openCheck(token: unknown): CheckToken | null {
  if (typeof token !== "string" || !token) return null;
  try {
    const t = JSON.parse(decrypt(token)) as CheckToken;
    return t && t.sources && typeof t.sources.notes === "string" ? t : null;
  } catch {
    return null;
  }
}

type Meta = { model: string; examples: number; usedVoice: boolean; costUsd?: number };
type Checked = { draft: Draft; meta: Meta };

const result = (d: Draft, meta: Meta, aiDraftRunId?: string): DraftResult => ({ text: d.body, html: textToHtml(d.body), unsure: d.unsure, model: meta.model.slice(0, 80), costUsd: meta.costUsd || 0, examples: meta.examples, usedVoice: meta.usedVoice, ...(aiDraftRunId ? { aiDraftRunId } : {}) });

// A draft Claude wrote somewhere else (the Mac app, a worker), checked in code (lib/skills/draft.ts
// checkDraft): empty is a 502 as before; without sources (an old Mac app) only the format check runs.
export function finishDraft(raw: unknown, meta: Meta, check?: { sources: FactSources | null; name: string } | null): Checked {
  try {
    return { draft: checkDraft(raw, check?.sources || null, check?.name || ""), meta };
  } catch (e) {
    if (e instanceof SkillCheckError) throw new HttpError(e.status, e.message);
    throw e;
  }
}

// The promises code couldn't settle: one yes-or-no pass on a model (lib/skills/factcheck.ts) when
// one is set up (the model chosen for Draft for me, else Automatic: Claude Haiku on an Anthropic
// key); none, or a failed call, brackets them all. Then the draft as the composer takes it.
export async function settleDraft(owner: string, account: string, c: Checked, sources: FactSources | null, aiDraftRunId?: string): Promise<DraftResult> {
  const { draft, meta } = c;
  if (!draft.open.length || !sources) return result(draft, meta, aiDraftRunId);
  const promises = draft.open.slice(0, MAX_PROMISES).map((o) => o.text);
  let made: boolean[] = [];
  try {
    const host = serverHost();
    const picked = await draftChoice(owner);
    const r = await runSkill(factcheckSkill, owner, { notes: sources.notes, own: sources.own, others: sources.others, promises }, { host, account, choice: picked === DRAFT_DEFAULT ? undefined : picked });
    if (r.kind === "answer") {
      made = r.value;
      meta.costUsd = (meta.costUsd || 0) + r.costUsd;
    }
  } catch (e) {
    log.warn("factcheck pass", { error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
  }
  const s = settleOpen(draft.body, draft.unsure, draft.open, (t) => made[promises.indexOf(t)], sources);
  return result({ body: s.body, unsure: [...new Set(s.unsure)].slice(0, 6), open: [] }, meta, aiDraftRunId);
}

// A reply auto triage suggested, written again by the draft skill exactly as Draft for me writes it
// (the owner's Draft for me choice; on Automatic in the cloud Claude Sonnet 5.5), with the same format
// and fact checks. Only model calls: a worker, the Mac app or an agent would answer somewhere else, so
// those plans, a refusal (no room left this month) and any failure return null and the pass keeps its
// own text.
const WRITES_HERE = new Set(["api", "gateway", "demo"]);
export async function replyInVoice(owner: string, account: string, box: MailProvider, req: DraftRequest): Promise<DraftResult | null> {
  try {
    const host = serverHost();
    const opts = { host, account, choice: await draftChoice(owner) };
    const route = await planSkill(draftSkill, owner, opts);
    if (!route.plan.ok || !route.plan.attempts.length || route.plan.attempts.some((a) => !WRITES_HERE.has(a.engine))) return null;
    let p: Prepared | null = null;
    const r = await runSkill(draftSkill, owner, async () => (p = await prepareDraft(owner, account, box, req)).input, { ...opts, route });
    if (r.kind !== "answer") return null;
    const done = p as Prepared | null;
    const meta = { model: r.engine === "demo" ? "demo" : r.label, examples: done?.examples || 0, usedVoice: !!done?.usedVoice, costUsd: r.costUsd };
    return await settleDraft(owner, account, { draft: r.value, meta }, done && r.engine !== "demo" ? draftSources(done.input) : null, r.runId);
  } catch (e) {
    log.warn("triage reply", { account, error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    return null;
  }
}

// The Mac app's answer (action "finish"): checked with the sources its prepare step sealed.
export async function finishMacDraft(owner: string, account: string, raw: unknown, meta: Meta, token: unknown): Promise<DraftResult> {
  const t = openCheck(token);
  const host = serverHost();
  const aiDraftRunId = host.id();
  const out = await settleDraft(owner, account, finishDraft(raw, meta, t), t?.sources || null, aiDraftRunId);
  // The Mac app used the owner's Claude Code plan. It still counts as a generated draft, while
  // retaining zero provider calls and zero hosted-model cost.
  await host.saveRun({
    id: aiDraftRunId,
    owner_email: owner,
    account_email: account,
    skill: "draft",
    engine: "desktop",
    model: meta.model.slice(0, 120),
    prompt_version: draftSkill.version,
    status: "ok",
    calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    cost_usd: 0,
    latency_ms: 0,
    job_id: null,
  });
  return out;
}

// Handed to a worker: the client long-waits on the job (GET /api/jobs/:id) for the DraftResult.
export type QueuedDraft = { runId: string; job: string; worker: string };

// Draft for me from the iPhone or a browser (docs/ROADMAP.md 5.2): the `draft` skill
// (lib/skills/draft.ts) through the runner. The model chosen in Settings → AI connections → Draft for
// me; on Automatic a worker that is online (Claude Code on the owner's always-on Mac), then Claude
// Sonnet when an Anthropic key is set, the demo's stand-in, else a message naming the worker and the
// Mac app. The route is planned before anything is read; a failed call ends the run with its error.
export async function draftInVoice(owner: string, account: string, box: MailProvider, req: DraftRequest): Promise<DraftResult | QueuedDraft> {
  const host = serverHost();
  const opts = { host, account, choice: await draftChoice(owner) };
  const route = await planSkill(draftSkill, owner, opts);
  if (!route.plan.ok) throw new HttpError(503, route.plan.code === "nothing" ? offlineMessage(await listWorkers(owner), Date.now()) : `Draft for me: ${route.plan.reason}`);
  let p: Prepared | null = null;
  const r = await runSkill(draftSkill, owner, async () => (p = await prepareDraft(owner, account, box, req)).input, { ...opts, route });
  switch (r.kind) {
    case "queued":
      return { runId: r.runId, job: r.job, worker: r.worker };
    case "answer": {
      const done = p as Prepared | null;
      const meta = { model: r.engine === "demo" ? "demo" : r.label, examples: done?.examples || 0, usedVoice: !!done?.usedVoice, costUsd: r.costUsd };
      // The skill's check already ran (format and facts); the demo's stand-in has nothing to check.
      return settleDraft(owner, account, { draft: r.value, meta }, done && r.engine !== "demo" ? draftSources(done.input) : null, r.runId);
    }
    case "failed":
      throw r.error instanceof SkillCheckError ? new HttpError(r.error.status, r.error.message) : r.error;
    default:
      throw new HttpError(503, offlineMessage(await listWorkers(owner), Date.now()));
  }
}
