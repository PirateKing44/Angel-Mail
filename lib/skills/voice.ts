// The `voice` skill (docs/ROADMAP.md 5.3, M2.6): the voice profile per kind of contact, from the
// owner's own sent mail and what they changed in drafts (lib/voicekinds.ts: the prompt, the schema,
// cleanKinds). One call on a model the owner picked (Settings → AI connections → Voice by kind of
// contact, off by default); the worker and agent engines come with M2.8. lib/voicebible.ts runs it,
// weekly from the scheduled task.

import type { SkillDef } from "../skillrun.ts";
import { VOICE_KINDS_SCHEMA, VOICE_KINDS_SYSTEM, cleanKinds, type KindProfile } from "../voicekinds.ts";
import { S, list, num, obj, str, text, type Obj } from "./shape.ts";

export type VoiceInput = {
  material: string; // voiceKindsMaterial: the owner's sent replies, their edits, the earlier profile
  contacts: string[]; // every address in the replies' To lines: the only ones a kind may cover
  emailsRead: number;
  edits: number;
  now: number;
};
export type VoiceOutput = { kinds: KindProfile[]; changes: string };

export const VOICE_INPUT_SCHEMA = S.obj({ material: S.str, contacts: S.strs, emailsRead: S.num, edits: S.num, now: S.num });

export function checkVoiceInput(raw: unknown): VoiceInput {
  const o = obj(raw, "input");
  str(o, "material", "input");
  list(o, "contacts", "input", text);
  num(o, "emailsRead", "input");
  num(o, "edits", "input");
  num(o, "now", "input");
  return o as unknown as VoiceInput;
}

// A profile with no kinds learned nothing: the next provider tries, else the run fails and the
// earlier profile stays.
export function checkVoice(json: unknown, i: VoiceInput): VoiceOutput {
  const out = cleanKinds(json, new Set(i.contacts.map((c) => c.toLowerCase())), i.now);
  if (!out.kinds.length) throw new Error("The model's voice profile had no kinds");
  return out;
}

export const voiceSkill: SkillDef<VoiceInput, VoiceOutput> = {
  name: "voice",
  version: "voice.1",
  input: { schema: VOICE_INPUT_SCHEMA, check: checkVoiceInput },
  output: VOICE_KINDS_SCHEMA as unknown as Obj,
  prompt: (i) => ({ system: VOICE_KINDS_SYSTEM, user: i.material, effort: "medium", maxTokens: 8000 }),
  check: (json, i) => checkVoice(json, i),
  stopAfterFailure: true,
};
