// The `draft` skill (docs/ROADMAP.md 5.3): Draft for me, a reply or new email in the owner's voice
// (lib/voice.ts: voiceSystem, draftMaterial, VOICE_DRAFT_SCHEMA, cleanDraft, demoDraft). On a model
// the call Draft for me has always made (4000 tokens out); on a worker the same prompt as a `draft`
// job; in the demo the stand-in written without AI. The Mac app runs the prompt with Claude Code
// itself (action "prepare" / "finish" in app/api/voice/draft), as before. lib/voicedraft.ts runs it.
//
// The check (M2.5) is the same for every engine: cleanDraft, then the format check (lib/formatcheck.ts:
// line breaks, literal \n, markdown, a signature block) and the fact check (lib/factcheck.ts: facts
// and promises the conversation, the notes, the voice file and the profile don't support become
// placeholders). Here for the API; a worker's answer and the Mac app's go through the same checkDraft
// in lib/voicedraft.ts finishDraft, with the sources the job or the prepare step carried.

import type { TextSample } from "../identity.ts";
import { VOICE_DRAFT_SCHEMA, WORKER_MODEL, cleanDraft, demoDraft, draftMaterial, voiceSystem, type DraftAsk, type Writer } from "../voice.ts";
import { SkillCheckError, type SkillDef } from "../skillrun.ts";
import { formatCheck, notAnEmail } from "../formatcheck.ts";
import { factCheck, factSources, type FactSources, type OpenCommitment } from "../factcheck.ts";
import { S, bool, list, num, obj, str, text, type Obj } from "./shape.ts";
import { config } from "../config.ts";

export type DraftInput = {
  ask: DraftAsk;
  examples: TextSample[]; // real emails the owner sent, to this person first (pickExamples)
  person: string; // whose voice to match first: the person it goes to, else whoever wrote last
  now: number;
  writer: Writer; // who it is written as: persona, the profile's style and facts, the voice file
  usedVoice: boolean;
  account?: string; // the inbox it is written from: its address counts as known to the fact check
};
// `open`: promises code couldn't settle, for the factcheck skill (lib/skills/factcheck.ts).
export type Draft = { body: string; unsure: string[]; open: OpenCommitment[] };
export const MAX_UNSURE = 6;

const SAMPLE = S.obj({ date: S.num, fromMe: S.bool, from: S.str, fromName: S.str, to: S.strs, subject: S.str, text: S.str });
export const DRAFT_INPUT_SCHEMA = S.obj({
  ask: S.obj({
    mode: { type: "string", enum: ["new", "reply", "replyAll", "forward", "draft"] },
    to: S.list(S.obj({ name: S.str, email: S.str })),
    subject: S.str,
    notes: S.str,
    thread: S.list(S.obj({ from: S.str, fromMe: S.bool, date: S.num, text: S.str })),
  }),
  examples: S.list(SAMPLE),
  person: S.str,
  now: S.num,
  writer: S.obj({ name: S.str, about: S.str, context: S.str, style: S.str, facts: S.strs, voice: S.str, kind: S.str, unverified: { type: "boolean" } }, ["name", "about", "context", "style", "facts", "voice"]),
  usedVoice: S.bool,
  account: S.str,
}, ["ask", "examples", "person", "now", "writer", "usedVoice"]);

export function checkDraftInput(raw: unknown): DraftInput {
  const o = obj(raw, "input");
  const a = obj(o.ask, "input.ask");
  if (!["new", "reply", "replyAll", "forward", "draft"].includes(String(a.mode))) throw new Error("input.ask.mode: not a draft mode");
  list(a, "to", "input.ask", (p, at) => str(obj(p, at), "email", at));
  str(a, "subject", "input.ask");
  str(a, "notes", "input.ask");
  list(a, "thread", "input.ask", (m, at) => str(obj(m, at), "text", at));
  list(o, "examples", "input", (m, at) => str(obj(m, at), "text", at));
  str(o, "person", "input");
  num(o, "now", "input");
  const w = obj(o.writer, "input.writer");
  for (const k of ["name", "about", "context", "style", "voice"]) str(w, k, "input.writer");
  list(w, "facts", "input.writer", text);
  if (w.kind !== undefined) str(w, "kind", "input.writer");
  bool(o, "usedVoice", "input");
  if (o.account !== undefined) str(o, "account", "input");
  return o as unknown as DraftInput;
}

export const EMPTY_DRAFT = "Claude came back empty; try again.";
export const NOT_AN_EMAIL = "The model answered about itself instead of writing the email; try again.";
export const DEMO_UNSURE = "Demo mailbox: a stand-in written without AI.";

// What the fact check may count as support for this draft (never the examples); null when
// `ai.factCheck` is off in angel.config.ts, which leaves the format check only.
export const draftSources = (i: DraftInput): FactSources | null => (config().ai.factCheck ? factSources(i.ask, i.writer, i.now, { account: i.account }) : null);

// The answer, checked: subject line, quoted tail and signature block off, sizes capped; an empty
// body won't do (the next provider tries, else Draft for me answers 502 as before), nor an answer about
// the model itself instead of an email (lib/formatcheck.ts notAnEmail). Then the format
// check, and the fact check when the sources are known (an old Mac app's answer comes without them).
// The checks' notes go first in `unsure`, then the model's own, then what the format check flagged.
export function checkDraft(json: unknown, sources?: FactSources | null, name = ""): Draft {
  const out = cleanDraft(json);
  if (!out.body) throw new SkillCheckError(EMPTY_DRAFT, 502);
  if (notAnEmail(out.body)) throw new SkillCheckError(NOT_AN_EMAIL, 502);
  const f = formatCheck(out.body, { name });
  const facts = sources ? factCheck(f.body, sources) : { body: f.body, unsure: [], open: [] };
  const unsure = [...new Set([...facts.unsure, ...out.unsure, ...f.flags])].slice(0, MAX_UNSURE);
  return { body: facts.body, unsure, open: facts.open };
}

export const draftSkill: SkillDef<DraftInput, Draft> = {
  name: "draft",
  version: "draft.2",
  input: { schema: DRAFT_INPUT_SCHEMA, check: checkDraftInput },
  output: VOICE_DRAFT_SCHEMA as unknown as Obj,
  prompt: (i) => ({ system: voiceSystem(i.writer), user: draftMaterial(i.ask, i.examples, i.person, i.now), maxTokens: 4000 }),
  check: (json, i) => checkDraft(json, draftSources(i), i.writer.name),
  demo: (i) => ({ body: demoDraft(i.ask, i.writer.name), unsure: [DEMO_UNSURE], open: [] }),
  // The check's sources ride along in the job's meta (sealed, and cleared when the job settles).
  job: { skill: "draft", model: WORKER_MODEL, meta: (i) => ({ examples: i.examples.length, usedVoice: i.usedVoice, check: draftSources(i), name: i.writer.name }) },
  stopAfterFailure: true,
};
