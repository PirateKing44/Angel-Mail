// The `sort` skill (docs/ROADMAP.md 5.3): what each new conversation is (archive, unsubscribe, a
// question to answer, waiting on someone) and why, as one batch. Today it runs on the free rules only
// (lib/autotriage.ts rulesTriage, the auto-triage choice "Built-in rules"), with exactly their output;
// the model tier from the plan (the Sorter, docs/INBOX-AGENTS-PLAN.md Phase 3) comes with its own
// prompt later, so the runner never plans a model step for it yet. Same input as `triage`.

import { TRIAGE_SCHEMA, rulesTriage } from "../autotriage.ts";
import type { SkillDef } from "../skillrun.ts";
import { TRIAGE_INPUT_SCHEMA, checkBatch, checkTriageInput, type Batch, type TriageInput } from "./triage.ts";
import type { Obj } from "./shape.ts";

export const sortSkill: SkillDef<TriageInput, Batch> = {
  name: "sort",
  version: "sort.rules.1",
  input: { schema: TRIAGE_INPUT_SCHEMA, check: checkTriageInput },
  // The same batch shape as triage's answer.
  output: TRIAGE_SCHEMA as unknown as Obj,
  check: checkBatch,
  rules: (i) => rulesTriage(i.candidates, i.past),
  stopAfterFailure: true,
};
