import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import type { TextSample } from "../lib/identity.ts";
import { VOICE_SCHEMA, EXAMPLES_TO_PERSON, MAX_THREAD, VOICE_DRAFT_SCHEMA, VOICE_MAX, cleanDraft, cleanVoice, demoDraft, draftMaterial, findPlaceholders, pickExamples, voiceSystem, type DraftAsk } from "../lib/voice.ts";

const NOW = Date.UTC(2026, 9, 30, 12);
const D = 86400_000;
const sample = (over: Partial<TextSample>): TextSample => ({ date: NOW - D, fromMe: true, from: "me@x.com", fromName: "Me", to: ["ann@client.com"], subject: "Re: Plan", text: "Sounds good, let's do Tuesday.", ...over });
const ask = (over: Partial<DraftAsk> = {}): DraftAsk => ({ mode: "reply", to: [{ name: "Ann Lee", email: "ann@client.com" }], subject: "Re: Plan", notes: "", thread: [], ...over });

test("voice file: trimmed, line breaks kept, capped", () => {
  assert.equal(cleanVoice("  Short.\r\n\n\n\n\nNo fluff.  "), "Short.\n\n\nNo fluff.");
  assert.equal(cleanVoice("x".repeat(VOICE_MAX + 50)).length, VOICE_MAX);
  assert.equal(cleanVoice(undefined), "");
});

test("system prompt: carries the voice file, style, facts, and the no-invention rule", () => {
  const s = voiceSystem({ name: "Alex", about: "runs a design studio", context: "Works with Ann.", style: "Short, signs off Alex.", facts: ["Calendar: cal.example/alex"], voice: "Never say 'per my last email'." });
  assert.match(s, /You write email as Alex, who runs a design studio/);
  assert.match(s, /<voice>\nNever say 'per my last email'.\n<\/voice>/);
  assert.match(s, /Short, signs off Alex\./);
  assert.match(s, /- Calendar: cal\.example\/alex/);
  assert.match(s, /Never make up facts/);
  assert.match(s, /no signature block/);
  // Without a voice file the section is left out rather than empty.
  assert.doesNotMatch(voiceSystem({ name: "Alex", about: "", context: "", style: "", facts: [], voice: "" }), /<voice>/);
});

test("examples: this person's first, newest first, no duplicates, nothing too short", () => {
  const toAnn = Array.from({ length: 9 }, (_, i) => sample({ date: NOW - i * D, text: `To Ann number ${i}, a real sentence.` }));
  const general = [sample({ to: ["bob@x.com"], text: "To Ann number 0, a real sentence." }), sample({ to: ["bob@x.com"], text: "ok" }), sample({ to: ["bob@x.com"], date: NOW, text: "Bob, all set for Friday." })];
  const out = pickExamples(toAnn, general);
  assert.equal(out.length, EXAMPLES_TO_PERSON + 1);
  assert.equal(out[0].text, "To Ann number 0, a real sentence.");
  assert.equal(out[EXAMPLES_TO_PERSON].text, "Bob, all set for Friday.");
});

test("material: marks examples to this person, keeps the newest of a long thread, carries notes", () => {
  const thread = Array.from({ length: 12 }, (_, i) => ({ from: "Ann Lee <ann@client.com>", fromMe: false, date: NOW - (12 - i) * D, text: `message ${i} ${"x".repeat(3000)}` }));
  const m = draftMaterial(ask({ thread, notes: "say yes, Tuesday 3pm" }), [sample({})], "ann@client.com", NOW);
  assert.match(m, /to ann@client\.com \(this person\)/);
  assert.match(m, /message 11 /);
  assert.doesNotMatch(m, /message 0 /);
  assert.ok(m.length < MAX_THREAD + 4000);
  assert.match(m, /Write the reply to the latest message/);
  assert.match(m, /<notes>\nsay yes, Tuesday 3pm\n<\/notes>/);
  const fresh = draftMaterial(ask({ mode: "new", subject: "", to: [] }), [], "", NOW);
  assert.match(fresh, /Write this new email\./);
  assert.match(fresh, /To: \(not filled in yet\)/);
  assert.match(fresh, /gave no notes/);
});

test("answer: subject line, quoted tail and signature block come off; unsure capped", () => {
  const r = cleanDraft({ body: "Subject: Re: Plan\n\nHey Ann,\n\nTuesday works.\n\nAlex\n-- \nAlex Morgan | 555-0100\n\nOn Mon, Ann wrote:\n> hi", unsure: ["a", "b", "c", "d", "e", " "] });
  assert.equal(r.body, "Hey Ann,\n\nTuesday works.\n\nAlex");
  assert.deepEqual(r.unsure, ["a", "b", "c", "d"]);
  assert.deepEqual(cleanDraft(null), { body: "", unsure: [] });
  assert.deepEqual(VOICE_DRAFT_SCHEMA.required, ["body", "unsure"]);
});

test("demo stand-in: greets by first name and uses the notes", () => {
  assert.equal(demoDraft(ask({ notes: "tuesday works for me" }), "Alex Morgan"), "Hi Ann,\n\nTuesday works for me.\n\nAlex");
  assert.match(demoDraft(ask({ to: [], mode: "new" }), ""), /^Hi,\n\nWanted to reach out/);
});

test("schema: the old Mac queue tables are dropped", async () => {
  const db = new PGlite();
  await db.exec("create table voice_draft_requests (id text); create table voice_drafters (owner_email text);");
  await db.exec(VOICE_SCHEMA);
  await db.exec(VOICE_SCHEMA); // runs on every start
  const left = await db.query("select table_name from information_schema.tables where table_name like 'voice_%'");
  assert.equal(left.rows.length, 0);
  await db.close();
});

test("findPlaceholders: catches unfilled draft brackets, skips numbers and URLs", () => {
  assert.deepEqual(
    findPlaceholders("Hi Ann,\n\nWe can do [price] by [confirm date]. See [1] and [https://example.com]. Repeat [PRICE]."),
    ["[price]", "[confirm date]"],
  );
  assert.deepEqual(findPlaceholders("Looks good, see you Tuesday!"), []);
});
