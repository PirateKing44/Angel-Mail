// The `triage` skill (docs/ROADMAP.md 5.3): one pass over an inbox's new mail that writes one proposal
// batch, with the reply text for the emails that need an answer. On a model it is the one call auto
// triage has always made (lib/autotriage.ts: systemPrompt, userPrompt, TRIAGE_SCHEMA, readModelItems,
// the same model and effort); on a worker it is the same prompt as a `triage` job. The free version
// is the `sort` skill (lib/skills/sort.ts), which shares this input. lib/autorun.ts runOne runs both.

import { TRIAGE_SCHEMA, readModelItems, rulesTriage, systemPrompt, userPrompt, type Candidate, type PastItem, type ProposedItem } from "../autotriage.ts";
import { parseWhen, type ReminderSettings } from "../remind.ts";
import type { Persona } from "../habits.ts";
import type { SkillDef } from "../skillrun.ts";
import { S, bool, list, num, obj, str, text, type Obj } from "./shape.ts";

export type TriageInput = {
  account: string;
  candidates: Candidate[];
  notes: string[]; // learningNotes: what the owner did with earlier proposals
  past: PastItem[]; // the same decisions, for the rules
  persona: Persona & { context?: string };
  now: number;
  remind: ReminderSettings; // reading "when" ("tomorrow 8am") in the owner's own time zone
};
export type Batch = { items: ProposedItem[]; summary: string };

const CANDIDATE = S.obj(
  {
    id: S.str,
    date: S.num,
    from: S.str,
    fromEmail: S.str,
    subject: S.str,
    snippet: S.str,
    unread: S.bool,
    lastFromMe: S.bool,
    unsubscribable: S.bool,
    label: S.str,
    starred: S.bool,
    messages: S.num,
    text: S.str,
  },
  ["id", "date", "from", "fromEmail", "subject", "snippet", "unread", "lastFromMe", "unsubscribable", "starred", "messages"],
);
export const TRIAGE_INPUT_SCHEMA = S.obj({
  account: S.str,
  candidates: S.list(CANDIDATE),
  notes: S.strs,
  past: S.list(S.obj({ action: S.str, proposedAction: { type: ["string", "null"] }, status: S.str, decidedBy: { type: ["string", "null"] }, fromEmail: S.str, from: S.str, subject: S.str })),
  persona: S.obj({ name: S.str, about: S.str, context: S.str }, ["name", "about"]),
  now: S.num,
  remind: { type: "object" },
});

function candidate(v: unknown, at: string): Candidate {
  const o = obj(v, at);
  for (const k of ["id", "from", "fromEmail", "subject", "snippet"]) str(o, k, at);
  for (const k of ["unread", "lastFromMe", "unsubscribable", "starred"]) bool(o, k, at);
  num(o, "date", at);
  num(o, "messages", at);
  if (o.text !== undefined) str(o, "text", at);
  if (o.label !== undefined) str(o, "label", at);
  return o as unknown as Candidate;
}

export function checkTriageInput(raw: unknown): TriageInput {
  const o = obj(raw, "input");
  str(o, "account", "input");
  list(o, "candidates", "input", candidate);
  list(o, "notes", "input", text);
  list(o, "past", "input", (v, at) => str(obj(v, at), "action", at));
  const p = obj(o.persona, "input.persona");
  str(p, "name", "input.persona");
  str(p, "about", "input.persona");
  num(o, "now", "input");
  obj(o.remind, "input.remind");
  return o as unknown as TriageInput;
}

// The model's answer, checked like any agent's batch: only the candidates' threads, one item per
// conversation, unsubscribe only where offered; bad items dropped. Times are read when the answer
// comes back, as before.
export const checkBatch = (json: unknown, input: TriageInput): Batch => {
  const r = readModelItems(json, input.candidates, (w) => {
    const o = parseWhen(w, Date.now(), input.remind);
    return o ? o.at : undefined;
  });
  return { items: r.items, summary: r.summary };
};

export const TRIAGE_WORKER_MODEL = "claude-sonnet-5-5";

export const triageSkill: SkillDef<TriageInput, Batch> = {
  name: "triage",
  version: "triage.1",
  input: { schema: TRIAGE_INPUT_SCHEMA, check: checkTriageInput },
  output: TRIAGE_SCHEMA as unknown as Obj,
  prompt: (i) => ({ system: systemPrompt(i.persona), user: userPrompt(i.account, i.candidates, i.notes, i.now, i.persona.name) }),
  check: checkBatch,
  job: { skill: "triage", model: TRIAGE_WORKER_MODEL, meta: (i) => ({ candidates: i.candidates, started: i.now }) },
  // On Automatic (the cloud's plan models), when no model can take the pass (the month's AI-handled
  // emails are used up), the built-in rules sort it, as the `sort` skill would. A model the owner
  // picked runs alone, so this never replaces it.
  rules: (i) => rulesTriage(i.candidates, i.past),
  // Each conversation in the pass is one AI-handled email (ROADMAP 3.2).
  units: (i) => i.candidates.length,
  stopAfterFailure: true,
};
