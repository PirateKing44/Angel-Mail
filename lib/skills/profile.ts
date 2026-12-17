// The `profile` skill (docs/ROADMAP.md 5.3): who the owner is, from their own mail (lib/identity.ts:
// the material, IDENTITY_SYSTEM, IDENTITY_SCHEMA, cleanIdentity). One call at medium effort on a
// model, the same prompt as a `profile` job on a worker, or left for an agent over MCP
// (profile_material, save_profile). lib/learning.ts writeIdentity runs it.
//
// The order is today's, not ROADMAP 5.2's: on Automatic the owner's Anthropic key (Claude Sonnet 5.5)
// goes before a worker that is online, and a worker only when there is no key (an open question for
// the owner, PR #62); with neither, the plan's models where the host has them (the cloud), then an agent. `choose` turns the owner's pick into the router's inputs so the plan's first step is
// what profileWriter picked before (test/skills.test.ts runs both over every setup).

import { PROFILE_DEFAULT, resolveProfile, type ProviderState } from "../ai.ts";
import { IDENTITY_MODEL, IDENTITY_SCHEMA, IDENTITY_SYSTEM, cleanIdentity, type IdentityProfile } from "../identity.ts";
import type { SkillDef } from "../skillrun.ts";
import { S, list, num, obj, str, text, type Obj } from "./shape.ts";

export type ProfileInput = { material: string; known: string[]; emailsRead: number };

export const PROFILE_INPUT_SCHEMA = S.obj({ material: S.str, known: S.strs, emailsRead: S.num });

export function checkProfileInput(raw: unknown): ProfileInput {
  const o = obj(raw, "input");
  str(o, "material", "input");
  list(o, "known", "input", text);
  num(o, "emailsRead", "input");
  return o as unknown as ProfileInput;
}

// Today's order as router inputs: a model the pick resolves to runs alone (with no worker in view);
// otherwise a worker that is online, else, on Automatic, the router's own order with no worker: the
// plan's models where the host has them (the cloud's gateway; never on self-host, where the policy has
// no house keys, and with an own key only when the owner allows it, N5), then the agent. Any other pick
// with nothing to run it goes to an agent.
export function chooseProfile(choice: string, states: ProviderState[], worker: string | null): { choice: string; worker: string | null } {
  const r = resolveProfile(choice, states);
  if (r.kind === "call") return { choice, worker: null };
  if ((r.kind === "worker" || r.kind === "agent") && worker) return { choice: "worker", worker };
  if (choice === PROFILE_DEFAULT) return { choice, worker: null };
  return { choice: "agent", worker: null };
}

export const profileSkill: SkillDef<ProfileInput, IdentityProfile> = {
  name: "profile",
  version: "profile.1",
  input: { schema: PROFILE_INPUT_SCHEMA, check: checkProfileInput },
  output: IDENTITY_SCHEMA as unknown as Obj,
  prompt: (i) => ({ system: IDENTITY_SYSTEM, user: i.material, effort: "medium" }),
  // Sizes capped, people only from the material, secret-looking facts dropped (saveIdentity runs it
  // again; it gives the same profile twice).
  check: (json, i) => cleanIdentity(json, new Set(i.known)),
  job: { skill: "profile", model: IDENTITY_MODEL, meta: (i) => ({ emailsRead: i.emailsRead, known: i.known }) },
  stopAfterFailure: true,
  choose: chooseProfile,
};
