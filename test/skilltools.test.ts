import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../lib/migrations.ts";
import { keyringFrom } from "../lib/crypt.ts";
import { DEFAULT_REMINDER_SETTINGS } from "../lib/remind.ts";
import { factSources } from "../lib/factcheck.ts";
import { TRIAGE_SCHEMA, systemPrompt, type Candidate } from "../lib/autotriage.ts";
import { VOICE_KINDS_SCHEMA, VOICE_KINDS_SYSTEM } from "../lib/voicekinds.ts";
import { VOICE_DRAFT_SCHEMA } from "../lib/voice.ts";
import { triageSkill, type TriageInput } from "../lib/skills/triage.ts";
import { voiceSkill } from "../lib/skills/voice.ts";
import { draftSkill, type DraftInput } from "../lib/skills/draft.ts";
import { SkillCheckError } from "../lib/skillrun.ts";
import { RECORD_SKILL_RUN_SQL, SKILL_OF, SKILL_TOOLS, TICKET_MS, answerSkill, openTicket, parseAnswer, sealTicket, skillMaterial, type AgentRun, type AnswerParts, type Ticket } from "../lib/skillmcp.ts";

const ring = keyringFrom({ ENCRYPTION_KEY: `k1:${randomBytes(32).toString("base64")}` });
const NOW = Date.UTC(2026, 10, 2, 14);
const ME = "sam@example.com";

const cand = (id: string, o: Partial<Candidate> = {}): Candidate => ({ id, date: NOW - 3600_000, from: "Jane <jane@acme.com>", fromEmail: "jane@acme.com", subject: "Hi", snippet: "Can we meet?", unread: true, lastFromMe: false, unsubscribable: false, starred: false, messages: 1, ...o });
const TRIAGE_INPUT: TriageInput = { account: ME, candidates: [cand("t1"), cand("t2", { unsubscribable: true })], notes: ["jane@acme.com: Reply approved 2×"], past: [], persona: { name: "Sam", about: "" }, now: NOW, remind: DEFAULT_REMINDER_SETTINGS };
const DRAFT_INPUT: DraftInput = {
  ask: { mode: "reply", to: [{ name: "Jane", email: "jane@acme.com" }], subject: "Re: Hi", notes: "", thread: [{ from: "Jane <jane@acme.com>", fromMe: false, date: NOW - 3600_000, text: "Can we meet on Tuesday at the office?" }] },
  examples: [],
  person: "jane@acme.com",
  now: NOW,
  writer: { name: "Sam", about: "", context: "", style: "", facts: [], voice: "" },
  usedVoice: false,
  account: ME,
};
const KIND = { kind: "clients", contacts: ["jane@acme.com"], domains: ["acme.com"], tone: "warm", median_words: 60, greeting: "Hi Jane,", sign_off: "Best", shape_notes: "", yes: "", no: "", not_now: "", ask: "", schedule: "", follow_up: "", phrases: [], never: [], examples: [] };

const ticket = <T extends Ticket["tool"]>(tool: T, data: Ticket<T>["data"], o: Partial<Ticket> = {}): Ticket<T> => ({ tool, version: SKILL_OF[tool].version, account: ME, token: "tok1", at: NOW, data, ...o }) as Ticket<T>;

// What storing needs, faked, with a log of what was called. There is no send part to fake.
function parts(o: Partial<AnswerParts> = {}) {
  const log: string[] = [];
  const runs: AgentRun[] = [];
  const p: AnswerParts = {
    model: "Claude Code",
    remind: DEFAULT_REMINDER_SETTINGS,
    saveBatch: async (b) => (log.push(`batch:${b.items.map((i) => `${i.threadId}=${i.action}`).join(",")}`), { proposalId: "p1" }),
    saveVoice: async (v) => (log.push(`voice:${v.kinds.map((k) => k.kind).join(",")}`), { version: 2, kinds: v.kinds.length }),
    settleDraft: async (d) => (log.push("settle"), { text: d.body, unsure: d.unsure }),
    createDraft: async (body) => (log.push(`create_draft:${body}`), { status: "waiting", review_id: "rv1", review_url: "http://x/?review=rv1" }),
    record: async (r) => void runs.push(r),
    ...o,
  };
  return { p, log, runs };
}

test("skill tools: each returns its skill's own instructions, material, schema and prompt version", () => {
  assert.deepEqual([...SKILL_TOOLS], ["sort_conversations", "build_voice_profile", "draft_reply"]);
  const sort = skillMaterial("sort_conversations", TRIAGE_INPUT, "T", ME);
  assert.equal(sort.skill, "triage");
  assert.equal(sort.version, triageSkill.version);
  assert.equal(sort.instructions, systemPrompt(TRIAGE_INPUT.persona));
  assert.deepEqual(sort.schema, TRIAGE_SCHEMA);
  assert.match(String(sort.material), /"thread_id": "t1"/);
  assert.equal(sort.ticket, "T");
  const voice = skillMaterial("build_voice_profile", { material: "her mail", contacts: ["jane@acme.com"], emailsRead: 3, edits: 0, now: NOW }, "T", ME);
  assert.deepEqual([voice.skill, voice.version, voice.instructions, voice.material], ["voice", voiceSkill.version, VOICE_KINDS_SYSTEM, "her mail"]);
  assert.deepEqual(voice.schema, VOICE_KINDS_SCHEMA);
  const draft = skillMaterial("draft_reply", DRAFT_INPUT, "T", ME);
  assert.deepEqual([draft.skill, draft.version], ["draft", draftSkill.version]);
  assert.deepEqual(draft.schema, VOICE_DRAFT_SCHEMA);
  assert.equal(draft.instructions, draftSkill.prompt!(DRAFT_INPUT).system);
  assert.match(String(draft.next), /call draft_reply again/);
  // The skill's input check runs first: a caller bug, never sent to an agent.
  assert.throws(() => skillMaterial("sort_conversations", { ...TRIAGE_INPUT, candidates: "x" }, "T", ME), /candidates/);
});

test("skill tools: the ticket is sealed and bound to the tool, the token, the inbox, the version and two hours", () => {
  // A long id: a two-letter one turns up by chance in random ciphertext now and then.
  const t = ticket("sort_conversations", { candidates: [{ id: "thread-readable-marker", unsubscribable: false }], started: NOW });
  const sealed = sealTicket(t, ring);
  assert.ok(!sealed.includes("thread-readable-marker"), "nothing readable in it");
  const want = { tool: "sort_conversations" as const, token: "tok1", account: ME };
  assert.deepEqual(openTicket(sealed, want, NOW + 60_000, ring), t);
  assert.deepEqual(openTicket(sealed, { ...want, account: ME.toUpperCase() }, NOW, ring).data, t.data);
  assert.throws(() => openTicket(undefined, want, NOW, ring), /Pass the ticket/);
  assert.throws(() => openTicket("garbage", want, NOW, ring), /isn't one sort_conversations gave/);
  assert.throws(() => openTicket(sealed, { ...want, tool: "draft_reply" }, NOW, ring), /is for sort_conversations/);
  assert.throws(() => openTicket(sealed, { ...want, token: "other" }, NOW, ring), /another connection/);
  assert.throws(() => openTicket(sealed, { ...want, account: "work@example.com" }, NOW, ring), /for the inbox sam@example.com/);
  assert.throws(() => openTicket(sealed, want, NOW + TICKET_MS + 1, ring), /over 2 hours old/);
  assert.throws(() => openTicket(sealTicket({ ...t, version: "triage.0" }, ring), want, NOW, ring), /skill changed/);
  assert.deepEqual(parseAnswer('{"items":[]}'), { items: [] });
  assert.throws(() => parseAnswer("{nope"), /valid JSON/);
});

test("skill tools: the skills' own checks reject bad answers before anything is stored", async () => {
  const sortT = ticket("sort_conversations", { candidates: [{ id: "t1", unsubscribable: false }, { id: "t2", unsubscribable: true }], started: NOW });
  for (const bad of [null, "items", { items: "all" }, { summary: "x" }]) {
    const { p, log, runs } = parts();
    await assert.rejects(answerSkill("sort_conversations", bad, sortT, p), /object the schema describes/);
    assert.deepEqual([log, runs], [[], []]);
  }
  // Every item unusable: other threads, unsubscribe where not offered.
  const { p, log } = parts();
  await assert.rejects(answerSkill("sort_conversations", { items: [{ thread_id: "zz", action: "done", reason: "x" }, { thread_id: "t1", action: "unsubscribe", reason: "x" }], summary: "" }, sortT, p), /None of the items could be used/);
  assert.deepEqual(log, []);
  // The voice skill: no kinds learned is no profile.
  const voiceT = ticket("build_voice_profile", { contacts: ["jane@acme.com"], emailsRead: 3, edits: 0, now: NOW });
  const v = parts();
  await assert.rejects(answerSkill("build_voice_profile", { kinds: [{ ...KIND, kind: "aliens" }], changes: "" }, voiceT, v.p), /no kinds/);
  assert.deepEqual(v.log, []);
  // The draft skill: an empty reply is refused (502, as Draft for me says it).
  const draftT = ticket("draft_reply", { threadId: "t1", replyAll: false, sources: factSources(DRAFT_INPUT.ask, DRAFT_INPUT.writer, NOW, { account: ME }), name: "Sam" });
  const d = parts();
  await assert.rejects(answerSkill("draft_reply", { body: "   ", unsure: [] }, draftT, d.p), (e) => e instanceof SkillCheckError);
  assert.deepEqual(d.log, []);
});

test("skill tools: a checked answer is stored and recorded as an agent run with its prompt version", async () => {
  const sortT = ticket("sort_conversations", { candidates: [{ id: "t1", unsubscribable: false }, { id: "t2", unsubscribable: true }], started: NOW });
  const s = parts();
  const out = await answerSkill("sort_conversations", { items: [{ thread_id: "t1", action: "star", reason: "Keep in view" }, { thread_id: "t2", action: "unsubscribe", reason: "Never opened" }, { thread_id: "t9", action: "done", reason: "?" }], summary: "Two" }, sortT, s.p);
  assert.deepEqual(s.log, ["batch:t1=star,t2=unsubscribe"]);
  assert.deepEqual(out, { account: ME, saved: true, items: 2, proposal_id: "p1" });
  assert.deepEqual(s.runs, [{ skill: "triage", version: triageSkill.version, model: "Claude Code", resultId: "p1", items: 2, outcome: "proposed" }]);

  const voiceT = ticket("build_voice_profile", { contacts: ["jane@acme.com"], emailsRead: 3, edits: 0, now: NOW });
  const v = parts();
  const vo = await answerSkill("build_voice_profile", { kinds: [KIND, { ...KIND, kind: "team", contacts: ["stranger@else.com"], domains: [] }], changes: "first" }, voiceT, v.p);
  assert.deepEqual(v.log, ["voice:clients,team"]);
  assert.equal(vo.kinds, 2);
  assert.deepEqual(v.runs[0], { skill: "voice", version: voiceSkill.version, model: "Claude Code", resultId: null, items: 2, outcome: "saved" });

  // On the table: one skill_outcomes row, engine agent, with the version.
  const pg = new PGlite();
  await migrate(pg);
  const r = s.runs[0];
  await pg.query(RECORD_SKILL_RUN_SQL, ["o1", "me@x.com", ME, r.skill, r.model, r.version, r.resultId, r.items, r.outcome]);
  const row = (await pg.query<{ engine: string; skill: string; prompt_version: string; status: string; result_id: string; items: number; outcome: string; outcome_at: unknown }>("select * from skill_outcomes where id = 'o1'")).rows[0];
  assert.deepEqual([row.engine, row.skill, row.prompt_version, row.status, row.result_id, row.items, row.outcome], ["agent", "triage", triageSkill.version, "ok", "p1", 2, "proposed"]);
  assert.ok(row.outcome_at);
});

test("draft_reply: the reply goes through the draft checks, then into Agent drafts like create_draft; nothing sends", async () => {
  const draftT = ticket("draft_reply", { threadId: "t1", replyAll: false, sources: factSources(DRAFT_INPUT.ask, DRAFT_INPUT.writer, NOW, { account: ME }), name: "Sam" });
  const d = parts();
  const out = await answerSkill("draft_reply", { body: "Hi Jane,\\nTuesday works. It will be $4,500 in total.\\n\\nBest,\\nSam", unsure: [] }, draftT, d.p);
  assert.equal(d.log[0], "settle");
  assert.match(d.log[1], /^create_draft:/);
  const body = d.log[1].slice("create_draft:".length);
  // The format check put the line breaks back; the fact check bracketed the price nobody gave.
  assert.ok(!body.includes("\\n"));
  assert.match(body, /^Hi Jane,\n/);
  assert.ok(!body.includes("$4,500"));
  assert.match(body, /\[price\]/);
  assert.equal(d.log.length, 2);
  assert.equal(out.review_id, "rv1");
  assert.equal(out.status, "waiting");
  assert.ok(Array.isArray(out.unsure) && (out.unsure as string[]).length > 0);
  assert.deepEqual(d.runs, [{ skill: "draft", version: draftSkill.version, model: "Claude Code", resultId: "rv1", items: 1, outcome: "queued" }]);
  // What storing can do is exactly these parts: none of them sends.
  assert.deepEqual(Object.keys(d.p).sort(), ["createDraft", "model", "record", "remind", "saveBatch", "saveVoice", "settleDraft"]);
});
