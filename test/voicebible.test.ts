import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import type { TextSample } from "../lib/identity.ts";
import type { ReviewDiff } from "../lib/diff.ts";
import { MIGRATIONS } from "../lib/migrations.ts";
import { resolveConfig } from "../lib/config.ts";
import { cleanVoiceChoice, embedRequest, readEmbeddings, VOICE_DEFAULT, VOICE_OFF, voiceFromRow, voiceToRow, type Ask, type ProviderState } from "../lib/ai.ts";
import { DEFAULT_ENGINES } from "../lib/config.ts";
import { HOME_TABLE, homePolicy, type Answer, type Attempt } from "../lib/router.ts";
import { planSkill, runSkill, selfHostAllowance, type SkillHost } from "../lib/skillrun.ts";
import { voiceSystem, type Writer } from "../lib/voice.ts";
import { FREE_MAIL, KIND_IDS, VOICE_KINDS_SCHEMA, VOICE_KINDS_SYSTEM, cleanKinds, editsFrom, kindFor, kindSection, nextKinds, redact, mergeKinds, voiceWorth, voiceDue, voiceKindsMaterial, type VoiceKinds } from "../lib/voicekinds.ts";
import { checkVoice, checkVoiceInput, voiceSkill, type VoiceInput } from "../lib/skills/voice.ts";
import { FACTCHECK_SCHEMA, checkFactcheckInput, factcheckSkill, readVerdicts } from "../lib/skills/factcheck.ts";
import { draftSkill, type DraftInput } from "../lib/skills/draft.ts";
import {
  KNOWN_IDS_SQL,
  LIST_VECTORS_SQL,
  MAX_VECTORS,
  SAVE_VECTOR_SQL,
  SIMILAR_MAX,
  SIMILAR_MIN,
  TRIM_VECTORS_SQL,
  cosine,
  embedText,
  packVector,
  pickSimilarExamples,
  topSimilar,
  unpackVector,
} from "../lib/similar.ts";

const NOW = Date.UTC(2026, 10, 2, 14);
const D = 86400_000;

const conn = (id: string, kind: ProviderState["kind"]): ProviderState => ({ id, kind, name: "", set: true, source: "saved", last4: "abcd", base: "", model: "", price: null, info: "", checkedAt: null, checkError: null });
function host(o: { states?: ProviderState[]; json?: unknown[]; worker?: string } = {}) {
  const json = [...(o.json || [])];
  const asks: { a: Attempt; ask: Ask }[] = [];
  let n = 0;
  const h: SkillHost = {
    ask: async (_o, a, ask) => {
      asks.push({ a, ask });
      return { json: json.shift(), input: 1000, output: 200, costUsd: 0.01 } satisfies Answer;
    },
    states: async () => o.states || [],
    onlineWorker: async () => (o.worker ? { label: o.worker } : null),
    hasLiveJob: async () => false,
    enqueue: async () => "job",
    ...selfHostAllowance,
    saveCall: async () => {},
    saveRun: async () => {},
    policy: () => homePolicy(DEFAULT_ENGINES, false),
    table: () => HOME_TABLE,
    id: () => `r${++n}`,
  };
  return { h, asks };
}

// ── The voice profile per kind ──────────────────────────────────────────────────────────────────

const KIND_JSON = {
  kinds: [
    {
      kind: "clients",
      contacts: ["dana@acme.co", "stranger@else.example"],
      domains: ["acme.co", "gmail.com", "else.example"],
      tone: "warm, direct",
      median_words: 62.4,
      greeting: "Hi [first name], (most)",
      sign_off: "Thanks, (71%)",
      shape_notes: "bullets for 3+ items",
      yes: "confirms in the first line, then the next step",
      no: "thanks them, one-line reason, an alternative",
      not_now: "",
      ask: "",
      schedule: "proposes two times",
      follow_up: "",
      phrases: ["Happy to", "Quick one:"],
      never: ["Per my last email"],
      examples: [{ move: "decline", they: "Could Dana take the rebuild by Nov 30 for $4,000?", you: "Hi Dana, I can't before Dec 15. Call me on 415-555-0134 or see https://acme.co/plan." }],
    },
    { kind: "clients", contacts: [], domains: [], tone: "dup", median_words: 1, greeting: "", sign_off: "", shape_notes: "", yes: "", no: "", not_now: "", ask: "", schedule: "", follow_up: "", phrases: [], never: [], examples: [] },
    { kind: "astrology", contacts: [], domains: [], tone: "", median_words: 0, greeting: "", sign_off: "", shape_notes: "", yes: "", no: "", not_now: "", ask: "", schedule: "", follow_up: "", phrases: [], never: [], examples: [] },
    { kind: "personal", contacts: ["mum@gmail.com"], domains: ["gmail.com"], tone: "loose", median_words: 20, greeting: "", sign_off: "x", shape_notes: "emoji", yes: "", no: "", not_now: "", ask: "", schedule: "", follow_up: "", phrases: [], never: [], examples: [] },
  ],
  changes: "first version",
};
const KNOWN = new Set(["dana@acme.co", "mum@gmail.com", "pat@acme.co"]);

test("voice kinds: known kinds once each, contacts only from the mail, no free mail domains, examples redacted", () => {
  const { kinds, changes } = cleanKinds(KIND_JSON, KNOWN, NOW);
  assert.deepEqual(kinds.map((k) => k.kind), ["clients", "personal"]);
  assert.deepEqual(kinds[0].covers, { contacts: ["dana@acme.co"], domains: ["acme.co"] });
  assert.deepEqual(kinds[1].covers, { contacts: ["mum@gmail.com"], domains: [] });
  assert.equal(kinds[0].shape.medianWords, 62);
  assert.equal(kinds[0].examples[0].they, "Could [name] take the rebuild by [date] for [price]?");
  assert.equal(kinds[0].examples[0].you, "Hi [name], I can't before [date]. Call me on [phone] or see [link].");
  assert.equal(changes, "first version");
  assert.ok(FREE_MAIL.has("gmail.com"));
  // The schema offers exactly the kinds from INBOX-AGENTS-PLAN 2.2.
  assert.deepEqual(KIND_IDS, ["clients", "team", "vendors", "scheduling", "personal"]);
  assert.deepEqual(VOICE_KINDS_SCHEMA.properties.kinds.items.properties.kind.enum, KIND_IDS);
  assert.equal(redact("Meet Jen at 3pm on Friday, budget 12000.", NOW), "Meet [name] at [time] on [date], budget [number].");
});

test("voice skill: input check, the call it makes, its answer checked; nothing learned is a failure", async () => {
  const input: VoiceInput = { material: "The owner: Sam.\n\nreplies…", contacts: [...KNOWN], emailsRead: 3, edits: 1, now: NOW };
  assert.equal(checkVoiceInput(input), input);
  assert.throws(() => checkVoiceInput({ ...input, contacts: "dana" }), /contacts/);
  assert.throws(() => checkVoice({ kinds: [], changes: "" }, input), /no kinds/);
  const { h, asks } = host({ states: [conn("anthropic", "anthropic")], json: [KIND_JSON] });
  const r = await runSkill(voiceSkill, "me@x.com", input, { host: h, choice: "claude-sonnet-5-5" });
  assert.equal(r.kind, "answer");
  assert.equal(asks[0].ask.system, VOICE_KINDS_SYSTEM);
  assert.equal(asks[0].ask.user, input.material);
  if (r.kind === "answer") assert.deepEqual(r.value, cleanKinds(KIND_JSON, KNOWN, NOW));
  // "auto" (what it starts on) and "off" are the only non-model choices; no key means the run is refused before reading.
  assert.equal(cleanVoiceChoice("off"), VOICE_OFF);
  assert.equal(cleanVoiceChoice("auto"), VOICE_DEFAULT);
  assert.equal(cleanVoiceChoice("worker"), null);
  assert.equal(cleanVoiceChoice("openai:gpt-5.6-sol"), "openai:gpt-5.6-sol");
  let read = false;
  const none = await runSkill(voiceSkill, "me@x.com", async () => ((read = true), input), { host: host().h, choice: "claude-sonnet-5-5" });
  assert.equal(none.kind, "refused");
  assert.equal(read, false);
});

test("voice kinds: chosen by contact, then by company domain; the draft prompt gets that one kind", () => {
  const v: VoiceKinds = nextKinds(null, cleanKinds(KIND_JSON, KNOWN, NOW).kinds, { at: NOW, model: "Claude Sonnet 5.5", emailsRead: 3, edits: 0, changes: "" });
  assert.equal(kindFor(v, ["dana@acme.co"])?.kind, "clients");
  assert.equal(kindFor(v, ["pat@acme.co"])?.kind, "clients", "same company");
  assert.equal(kindFor(v, ["mum@gmail.com"])?.kind, "personal");
  assert.equal(kindFor(v, ["someone@gmail.com"]), null, "a free mail domain never picks a kind");
  assert.equal(kindFor(null, ["dana@acme.co"]), null);
  const sec = kindSection(kindFor(v, ["dana@acme.co"])!, "Sam");
  assert.match(sec, /"Business: clients" mail/);
  assert.match(sec, /- Saying no: thanks them/);
  assert.match(sec, /never take a fact or a promise from them/);
  const w: Writer = { name: "Sam", about: "", context: "", style: "Short.", facts: [], voice: "" };
  assert.ok(voiceSystem({ ...w, kind: sec }).includes(sec));
  // Without a kind the prompt is exactly what it was.
  assert.equal(voiceSystem({ ...w }), voiceSystem({ ...w, kind: "" }));
  assert.doesNotMatch(voiceSystem(w), /This email is to someone in/);
});

test("voice kinds: weekly, versioned with a changelog; learns from what the owner changed (review_diff)", () => {
  assert.equal(voiceDue(null, NOW), true);
  const v1 = nextKinds(null, [], { at: NOW, model: "m", emailsRead: 1, edits: 0, changes: "" });
  assert.equal(voiceDue(v1, NOW + 6 * D), false);
  assert.equal(voiceDue(v1, NOW + 7 * D), true);
  const v2 = nextKinds(v1, [], { at: NOW + 7 * D, model: "m", emailsRead: 1, edits: 2, changes: "Shorter openings for clients" });
  assert.equal(v2.version, 2);
  assert.deepEqual(v2.changelog.map((c) => c.note), ["first version", "Shorter openings for clients"]);
  const diff: ReviewDiff = {
    edited: true,
    subject: null,
    recipientsAdded: [],
    recipientsRemoved: [],
    paragraphs: [
      { op: "changed", before: "I hope this finds you well. Yes, Tuesday works.", after: "Yes, Tuesday works." },
      { op: "same", text: "Sam" },
      { op: "removed", text: "Let me know if you have questions!" },
    ],
    changedParagraphs: 2,
    summary: "",
  };
  const edits = editsFrom([{ to: "dana@acme.co", diff, at: NOW + 3 * D }, { to: "old@acme.co", diff, at: NOW - D }, { to: "x@acme.co", diff: { ...diff, edited: false }, at: NOW + D }], NOW);
  assert.deepEqual(edits, [
    { to: "dana@acme.co", before: "I hope this finds you well. Yes, Tuesday works.", after: "Yes, Tuesday works." },
    { to: "dana@acme.co", before: "Let me know if you have questions!", after: "" },
  ]);
  const sample: TextSample = { id: "m1", date: NOW, fromMe: true, from: "sam@ortiz.studio", fromName: "Sam", to: ["dana@acme.co"], subject: "Re: Plan", text: "Yes, Tuesday works." };
  const material = voiceKindsMaterial({ name: "Sam", sent: [sample], edits, previous: { ...v1, kinds: cleanKinds(KIND_JSON, KNOWN, NOW).kinds } });
  assert.match(material, /What the owner changed in drafts before sending \(2\)/);
  assert.match(material, /- sent: \(cut\)/);
  assert.match(material, /The earlier profile \(version 1\)/);
  assert.doesNotMatch(material, /"examples"/, "the earlier examples aren't sent back");
  assert.match(material, /To dana@acme\.co · Re: Plan\nYes, Tuesday works\./);
});

// ── Examples by similarity ──────────────────────────────────────────────────────────────────────

const sent = (id: string, text: string, o: Partial<TextSample> = {}): TextSample => ({ id, date: NOW - D, fromMe: true, from: "sam@ortiz.studio", fromName: "Sam", to: ["x@acme.co"], subject: `s ${id}`, text, ...o });

test("vectors: packed as float32, cosine, the nearest first, nothing below the floor", () => {
  const v = [0.25, -1, 0.5, 2];
  assert.deepEqual([...unpackVector(packVector(v))], v);
  assert.equal(Math.round(cosine([1, 0], [1, 0]) * 1000), 1000);
  assert.equal(cosine([1, 0], [0, 1]), 0);
  assert.equal(cosine([1, 0], [1, 0, 0]), 0, "different sizes never match");
  const rows = [
    { message_id: "far", vec: packVector([0, 1, 0]), sent_at: NOW },
    { message_id: "near", vec: packVector([0.9, 0.1, 0]), sent_at: NOW },
    { message_id: "same", vec: packVector([1, 0, 0]), sent_at: NOW },
    { message_id: "opposite", vec: packVector([-1, 0, 0]), sent_at: NOW },
  ];
  assert.deepEqual(topSimilar([1, 0, 0], rows).map((x) => x.id), ["same", "near"]);
  assert.equal(embedText(" Re: Plan ", " Yes. ".repeat(1000)).length, 2000);
});

test("similar examples: to this person first, then the most similar, 10 at most; too few falls back", () => {
  const similar = Array.from({ length: 14 }, (_, i) => sent(`s${i}`, `A similar reply number ${i}, long enough.`));
  const toPerson = [sent("p1", "To Dana, an older one here.", { date: NOW - 9 * D, to: ["dana@acme.co"] }), sent("p2", "To Dana, the newest one here.", { date: NOW - D, to: ["dana@acme.co"] }), sent("s0", "A similar reply number 0, long enough.")];
  const out = pickSimilarExamples(toPerson, similar)!;
  assert.equal(out.length, SIMILAR_MAX);
  assert.deepEqual(out.slice(0, 4).map((m) => m.id), ["p2", "p1", "s0", "s1"]);
  assert.equal(new Set(out.map((m) => m.id)).size, out.length, "no duplicates");
  assert.equal(pickSimilarExamples(toPerson, similar.slice(0, SIMILAR_MIN - 1)), null);
  assert.equal(pickSimilarExamples([], [sent("a", "ok"), ...similar.slice(0, SIMILAR_MIN - 1)]), null, "too short doesn't count");
});

test("the index keeps vectors and Gmail ids only, never mail text, and stays bounded", async () => {
  const pg = new PGlite();
  for (const m of MIGRATIONS) await pg.exec(m.sql);
  // The table's columns: nothing that could hold a subject, a body or someone's address.
  const cols = (await pg.query<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'sent_vectors' order by ordinal_position")).rows.map((r) => r.column_name);
  // account_id is F.4's tenancy column (lib/tenancy.ts), not mail.
  assert.deepEqual(cols, ["owner_email", "account_email", "message_id", "model", "dims", "vec", "sent_at", "created_at", "account_id"]);
  // Index some mail with a fake embedder, as indexSent does, then look at every stored value.
  const mails = Array.from({ length: 5 }, (_, i) => sent(`gm${i}`, `Secret plan number ${i}: the launch moves to Friday.`, { subject: `Launch ${i}`, to: [`client${i}@acme.co`] }));
  const fakeEmbed = (t: string) => Array.from({ length: 8 }, (_, k) => (t.charCodeAt(k % t.length) % 13) / 13);
  for (const m of mails) await pg.query(SAVE_VECTOR_SQL, ["me@x.com", "me@x.com", "openai:te3", m.id, 8, packVector(fakeEmbed(embedText(m.subject, m.text))), m.date]);
  const stored = JSON.stringify((await pg.query("select * from sent_vectors")).rows);
  for (const m of mails) {
    assert.ok(!stored.includes(m.text) && !stored.includes("Secret plan") && !stored.includes(m.subject) && !stored.includes(m.to[0]), "no mail text, subject or recipient stored");
    assert.ok(stored.includes(m.id!));
  }
  // Saving one twice is a no-op; known ids are found; listing gives what topSimilar reads.
  await pg.query(SAVE_VECTOR_SQL, ["me@x.com", "me@x.com", "openai:te3", "gm0", 8, packVector(fakeEmbed("other")), NOW]);
  assert.equal((await pg.query(KNOWN_IDS_SQL, ["me@x.com", "me@x.com", "openai:te3", ["gm0", "gm9"]])).rows.length, 1);
  const rows = (await pg.query<{ message_id: string; vec: string; sent_at: number }>(LIST_VECTORS_SQL, ["me@x.com", "me@x.com", "openai:te3"])).rows;
  assert.equal(rows.length, 5);
  const best = topSimilar(fakeEmbed(embedText(mails[2].subject, mails[2].text)), rows.map((r) => ({ ...r, sent_at: Number(r.sent_at) })));
  assert.equal(best[0].id, "gm2");
  // Bounded: only the newest MAX_VECTORS stay.
  for (let i = 0; i < MAX_VECTORS + 3; i++) await pg.query(SAVE_VECTOR_SQL, ["me@x.com", "me@x.com", "openai:te3", `x${i}`, 8, packVector([1]), NOW + i * 1000]);
  await pg.query(TRIM_VECTORS_SQL, ["me@x.com", "me@x.com", "openai:te3"]);
  assert.equal((await pg.query<{ n: number }>("select count(*)::integer as n from sent_vectors")).rows[0].n, MAX_VECTORS);
  assert.equal((await pg.query("select 1 from sent_vectors where message_id like 'gm%'")).rows.length, 0, "the oldest went first");
  await pg.close();
});

test("embeddings: off unless configured; the request and answer shapes per provider", () => {
  assert.equal(resolveConfig({}, {}).config.ai.embeddings, "");
  assert.equal(resolveConfig({ ai: { embeddings: "openai:text-embedding-3-small" } }, {}).config.ai.embeddings, "openai:text-embedding-3-small");
  const bad = resolveConfig({ ai: { embeddings: "claude-sonnet-5-5" } }, {});
  assert.equal(bad.config.ai.embeddings, "");
  assert.ok(bad.checks.some((c) => c.key === "ai.embeddings"));
  const o = embedRequest("openai", "text-embedding-3-small", ["a", "b"], "https://api.openai.com/v1", 256);
  assert.equal(o.url, "https://api.openai.com/v1/embeddings");
  assert.deepEqual(o.body, { model: "text-embedding-3-small", input: ["a", "b"], dimensions: 256 });
  assert.deepEqual(embedRequest("ollama", "nomic-embed-text", ["a"], "http://localhost:11434/v1", 256).body, { model: "nomic-embed-text", input: ["a"] });
  const g = embedRequest("google", "gemini-embedding-001", ["a"], "", 256);
  assert.match(g.url, /models\/gemini-embedding-001:batchEmbedContents$/);
  assert.deepEqual(g.body, { requests: [{ model: "models/gemini-embedding-001", content: { parts: [{ text: "a" }] }, outputDimensionality: 256 }] });
  assert.throws(() => embedRequest("anthropic", "x", ["a"]), /doesn't offer embeddings/);
  assert.deepEqual(readEmbeddings("openai", { data: [{ index: 1, embedding: [3] }, { index: 0, embedding: [1, 2] }], usage: { prompt_tokens: 4 } }, 2), { vectors: [[1, 2], [3]], input: 4 });
  assert.deepEqual(readEmbeddings("google", { embeddings: [{ values: [0.5] }] }, 1).vectors, [[0.5]]);
  assert.throws(() => readEmbeddings("openai", { data: [] }, 1), /didn't match/);
});

// ── The commitments pass and the draft skill's check ────────────────────────────────────────────

test("factcheck skill: one yes or no per promise; nothing configured means no call", async () => {
  const input = { notes: "yes", own: [], others: ["Could you send it Friday?"], promises: ["I'll send it Friday.", "We can do $5k."] };
  assert.equal(checkFactcheckInput(input), input);
  assert.throws(() => checkFactcheckInput({ ...input, promises: [] }), /promises/);
  assert.deepEqual(readVerdicts({ verdicts: [{ promise: 2, made: true }, { promise: 9, made: true }] }, input), [false, true]);
  assert.throws(() => readVerdicts({}, input), /no verdicts/);
  assert.equal(FACTCHECK_SCHEMA.properties.verdicts.items.required.length, 2);
  const { h, asks } = host({ states: [conn("anthropic", "anthropic")], json: [{ verdicts: [{ promise: 1, made: true }, { promise: 2, made: false }] }] });
  const r = await runSkill(factcheckSkill, "me@x.com", input, { host: h });
  assert.ok(r.kind === "answer" && r.value[0] === true && r.value[1] === false);
  assert.equal(asks[0].a.ref, "anthropic:claude-haiku-5-5");
  assert.match(asks[0].ask.user, /1\. I'll send it Friday\.\n2\. We can do \$5k\./);
  assert.equal((await runSkill(factcheckSkill, "me@x.com", input, { host: host().h })).kind, "refused");
});

test("draft skill: the API answer goes through the format and fact checks before it is shown", async () => {
  const input: DraftInput = {
    ask: { mode: "reply", to: [{ name: "Dana Lee", email: "dana@acme.co" }], subject: "Rebuild", notes: "", thread: [{ from: "Dana Lee <dana@acme.co>", fromMe: false, date: NOW, text: "What would the rebuild cost?" }] },
    examples: [sent("e1", "Our rebuild was $9,000 last time.")],
    person: "dana@acme.co",
    now: NOW,
    writer: { name: "Sam Ortiz", about: "", context: "", style: "", facts: [], voice: "" },
    usedVoice: false,
    account: "sam@ortiz.studio",
  };
  const { h } = host({ states: [conn("anthropic", "anthropic")], json: [{ body: "Hi Dana,\\n\\nThe rebuild would be $9,000. **Let me know.**\\n\\nBest,\\nSam", unsure: [] }] });
  const r = await runSkill(draftSkill, "me@x.com", input, { host: h });
  assert.equal(r.kind, "answer");
  if (r.kind !== "answer") return;
  // The price came from an example, not this conversation: a placeholder, listed.
  assert.equal(r.value.body, "Hi Dana,\n\nThe rebuild would be [price]. Let me know.\n\nBest,\nSam");
  assert.match(r.value.unsure[0], /“\$9,000” \(price\)/);
});

// ── On by itself (UI.22) ────────────────────────────────────────────────────────────────────────

test("voice by kind is on by itself; off only when the owner says so, and that is kept", async () => {
  // No row, and the column's old default "off" (nobody chose): on.
  for (const v of [undefined, null, "off", "", "nonsense"]) assert.equal(voiceFromRow(v), VOICE_DEFAULT, String(v));
  assert.equal(voiceFromRow("openai:gpt-5.6-sol"), "openai:gpt-5.6-sol");
  // Saved and read back.
  for (const c of [VOICE_OFF, VOICE_DEFAULT, "claude-sonnet-5-5"]) assert.equal(voiceFromRow(voiceToRow(c)), c);
  assert.notEqual(voiceToRow(VOICE_OFF), "off");
  // On Automatic with a worker online and a key: the key writes it (the voice skill has no worker job), and with
  // nothing to write it on nothing is read.
  const input: VoiceInput = { material: "m", contacts: [...KNOWN], emailsRead: 1, edits: 0, now: NOW };
  const keyed = await planSkill(voiceSkill, "me@x.com", { host: host({ states: [conn("anthropic", "anthropic")], worker: "Mac mini" }).h, choice: VOICE_DEFAULT });
  assert.ok(keyed.plan.ok && keyed.plan.attempts[0].engine === "api");
  let read = false;
  const bare = await runSkill(voiceSkill, "me@x.com", async () => ((read = true), input), { host: host().h, choice: VOICE_DEFAULT });
  assert.ok(bare.kind === "handoff" || bare.kind === "refused");
  assert.equal(read, false);
});

test("voice updates cost little: quiet weeks are skipped, and an update keeps what it didn't see", () => {
  const prev = nextKinds(null, cleanKinds(KIND_JSON, KNOWN, NOW).kinds, { at: NOW, model: "m", emailsRead: 3, edits: 0, changes: "" });
  const at = (d: number, o: { edits?: number; sent?: number } = {}) => voiceWorth(prev, { edits: o.edits ?? 0, sent: o.sent ?? 0, now: NOW + d * D });
  assert.equal(voiceWorth(null, { edits: 0, sent: 0, now: NOW }), true, "the first version always");
  assert.equal(at(7, { sent: 500 }), false, "a week without an edited draft");
  assert.equal(at(7, { edits: 1 }), true);
  assert.equal(at(28, { sent: 9 }), false);
  assert.equal(at(28, { sent: 10 }), true);
  // The update saw one client and moved pat to it; personal wasn't in the new mail at all.
  const next = cleanKinds({ kinds: [{ ...KIND_JSON.kinds[0], contacts: ["pat@acme.co"], domains: [], tone: "shorter now", examples: [{ move: "yes", they: "Ok?", you: "Yes, let's." }] }], changes: "shorter" }, KNOWN, NOW).kinds;
  const merged = mergeKinds(prev.kinds, next);
  assert.deepEqual(merged.map((k) => k.kind), ["clients", "personal"]);
  assert.equal(merged[0].tone, "shorter now");
  assert.deepEqual(merged[0].covers, { contacts: ["pat@acme.co", "dana@acme.co"], domains: ["acme.co"] });
  assert.equal(merged[0].examples.length, 2);
  assert.deepEqual(merged[1], prev.kinds[1]);
  // Someone moved to another kind is only in that one, so code picks the new kind.
  const moved = mergeKinds(prev.kinds, cleanKinds({ kinds: [{ ...KIND_JSON.kinds[0], kind: "team", contacts: ["dana@acme.co"], domains: ["acme.co"] }, { ...KIND_JSON.kinds[0], contacts: [], domains: [] }], changes: "" }, KNOWN, NOW).kinds);
  assert.equal(kindFor({ ...prev, kinds: moved }, ["dana@acme.co"])?.kind, "team");
  assert.deepEqual(moved.find((k) => k.kind === "clients")!.covers, { contacts: [], domains: [] });
});
